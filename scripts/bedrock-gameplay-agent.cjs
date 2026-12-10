'use strict';

/**
 * Bedrock Gameplay Agent V1
 * The only automated locomotion path is the shared physics-based Bedrock
 * movement controller. Every step requires explicitly classified collision-safe
 * voxels and a later, fresh SERVER position update showing progress.
 *
 * Goals: explore verified terrain, follow named player, return home, approach
 * observed dropped items. Survival: retreat from recognized hostiles when a
 * verified safe route exists; otherwise stop and report why. No automatic
 * combat, hunger packets, crafting, mining, building or teleportation.
 *
 * There is no implicit enable: users confirm each session in the Android UI.
 * The loop has strict budgets and can be cancelled synchronously.
 */
// Route safety is enforced by the shared verified voxel planner.
const INTERVAL_MS=250;
const MAX_RUN_MS=120000;
const MAX_STEPS=40;
const MAX_FAILURES=2;
const ACK_MS=4500;
const POSITION_TTL_MS=7000;
const MIN_PROGRESS=0.08;
const {BedrockMovementRecovery}=require('./bedrock-movement-recovery.cjs');
const {BedrockSkillCoordinator}=require('./bedrock-skill-coordinator.cjs');
const GOALS=new Set(['auto','survive','explore','follow','return_home','gather','goto']);
const GOAL_DIRECTIVES=Object.freeze({
  // Auto uses the survival policy as its safe default: explore verified ground,
  // collect only observed drops, retreat from recognized hostiles, and pause
  // when food, health, terrain or server evidence is insufficient.
  auto:'survive_world', survive:'survive_world', explore:'explore', follow:'follow_player',
  return_home:'return_home', gather:'gather_resources', goto:'go_to_position'
});
const FOOD_ITEMS=new Set(['minecraft:apple','minecraft:bread','minecraft:carrot',
  'minecraft:potato','minecraft:baked_potato','minecraft:cooked_beef',
  'minecraft:cooked_porkchop','minecraft:cooked_chicken','minecraft:cooked_mutton',
  'minecraft:golden_carrot','minecraft:melon_slice','minecraft:cooked_salmon']);
const CARDINAL=[[1,0],[0,1],[-1,0],[0,-1]];
const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
const finite=p=>p&&['x','y','z'].every(k=>Number.isFinite(p[k])&&Math.abs(p[k])<=30000000);
const copy=p=>({x:p.x,y:p.y,z:p.z});

class BedrockGameplayAgent {
  constructor(options={}) {
    this.clock=options.clock??Date.now;
    this.setInterval=options.setInterval??setInterval;
    this.clearInterval=options.clearInterval??clearInterval;
    this.interval=null;
    this.active=false;
    this.world=null;
    this.goal='none';
    this.phase='idle';
    this.reason='not_enabled';
    this.startedAt=null;
    this.dimension=null;
    this.attempted=0;
    this.verified=0;
    this.failures=0;
    this.awaiting=null;
    this.lastVerifiedAt=null;
    this.lastPlan=null;
    this.recentCells=new Map();
    this.nextActionAt=0;
    this.subgoal=null;
    this.targetPosition=null;
    this.collected=0;
    this.ignoredDrops=new Map();
    this.lastIntelligenceDirective=null;
    this.movementRecovery=new BedrockMovementRecovery({clock:this.clock});
    this.skillCoordinator=options.coordinator??new BedrockSkillCoordinator({clock:this.clock});
    this.actionLeaseToken=null;
  }
  planRoute(world,start,target,options={}) {
    return world.routePlanner(world.terrain,world.dimension,start,target,
      {...options,blockedCells:this.movementRecovery.blockedCells()});
  }
  readiness(world) {
    if(!world||world.closed||!world.spawned||!finite(world.position) ||
       ![0,1,2].includes(world.dimension)||world.respawnRecovery?.state!=='alive')
      return 'world_or_respawn_not_ready';
    if(![1,2].includes(world.movementAuthority) ||
       typeof world.serverTick!=='bigint')
      return 'authoritative_movement_unavailable';
    const positionUsable = typeof world.positionUsable === 'function'
      ? world.positionUsable()
      : world.lastServerPositionAt!=null &&
        this.clock()-world.lastServerPositionAt>=0 &&
        this.clock()-world.lastServerPositionAt<=POSITION_TTL_MS;
    const pendingOwnAck=this.active && this.world===world && this.awaiting &&
      world.movement?.snapshot?.()?.unconfirmedMovement===true &&
      this.clock()-this.awaiting.startedAt>=0 &&
      this.clock()-this.awaiting.startedAt<=ACK_MS+1800;
    const manualOverride=world.movement?.snapshot?.()?.manualOverrideActive===true;
    if(!positionUsable&&!pendingOwnAck&&!manualOverride)return 'server_position_stale';
    if(!world.terrain?.snapshot?.().collisionClassificationReady ||
       typeof world.terrain.tile!=='function' ||
       typeof world.routePlanner!=='function')
      return 'verified_terrain_unavailable';
    if(world.movement?.capability?.(world)!=='ready')
      return 'movement_unavailable';
    if(world.blockBreaker?.snapshot?.()?.active)
      return 'block_break_busy';
    return null;
  }
  start(world,opts={}) {
    if(this.active)return {status:'rejected',reason:'gameplay_agent_already_active'};
    if(opts.confirmed!==true)return {status:'rejected',reason:'confirmation_required'};
    if(!GOALS.has(opts.goal))return {status:'rejected',reason:'unsupported_goal'};
    if(world?.autonomy?.snapshot?.()?.active)return {status:'rejected',reason:'follow_autonomy_busy'};
    const blocker=this.readiness(world);
    if(blocker)return {status:'rejected',reason:blocker};
    if(!world.lifeSenses||!world.intelligence)
      return {status:'rejected',reason:'perception_or_intelligence_unavailable'};
    let select;
    if(opts.goal==='follow') {
      if(opts.playerName) {
        select=world.layerTwo?.follow(opts.playerName,world.gameplayWorld());
        if(select?.status!=='accepted')
          return select??{status:'rejected',reason:'follow_plan_unavailable'};
      }
      const preview=world.layerTwo?.preview(world.gameplayWorld());
      if(preview?.goal!=='follow')return {status:'rejected',reason:'select_follow_player_first'};
    } else if(opts.goal==='return_home') {
      select=world.layerTwo?.returnHome(world.gameplayWorld());
      if(select?.status!=='accepted')
        return select??{status:'rejected',reason:'home_not_marked'};
    } else if(opts.goal==='goto') {
      if(!finite(opts.targetPosition) ||
         distance(world.position,opts.targetPosition)>16)
        return {status:'rejected',reason:'goto_target_must_be_within_16_blocks'};
      const route=this.planRoute(world,world.position,opts.targetPosition,{radius:16});
      if(route?.status!=='route_found'||!finite(route.waypoint)||
         !Array.isArray(route.path)||route.path.length<2)
        return {status:'rejected',reason:route?.reason??'goto_route_not_verified'};
    } else if(opts.goal==='gather') {
      const preview=world.layerThree?.preview(world.gameplayWorld());
      if(!preview||preview.status==='idle'||!preview.itemName)
        return {status:'rejected',reason:'select_observed_item_goal_first'};
    }
    if(world.skillCoordinator&&typeof world.skillCoordinator.acquireActionLease==='function')
      this.skillCoordinator=world.skillCoordinator;
    else {
      try { world.skillCoordinator=this.skillCoordinator; } catch {}
    }
    this.skillCoordinator.emit('skill.started',{skillId:'gameplay_agent',goal:opts.goal,
      dimension:world.dimension});
    this.world=world;
    this.active=true;
    this.goal=opts.goal;
    this.phase='observing';
    this.reason='goal_accepted_awaiting_verified_terrain';
    this.startedAt=this.clock();
    this.dimension=world.dimension;
    this.attempted=0;this.verified=0;this.failures=0;
    this.awaiting=null;this.lastVerifiedAt=null;this.lastPlan=null;
    this.nextActionAt=0;this.recentCells.clear();
    this.subgoal=null;this.targetPosition=opts.goal==='goto'?copy(opts.targetPosition):null;this.collected=0;this.ignoredDrops.clear();
    this.lastIntelligenceDirective=null;
    world.intelligence.setGoal(opts.goal==='auto'?'survive':opts.goal);
    this.interval=this.setInterval(()=>this.pulse(),INTERVAL_MS);
    return {status:'accepted',reason:'gameplay_agent_enabled_not_yet_moving'};
  }
  stop(reason='user_stopped') {
    if(this.interval!==null)this.clearInterval(this.interval);
    this.interval=null;
    const world=this.world;
    const wasActive=this.active;
    if(this.actionLeaseToken) this.skillCoordinator.releaseActionLease('gameplay_agent',this.actionLeaseToken,reason);
    this.actionLeaseToken=null;
    this.active=false;this.world=null;this.awaiting=null;
    this.phase='idle';this.reason=reason;this.nextActionAt=0;
    if(wasActive&&this.subgoal&&world?.layerThree?.cancel)
      world.layerThree.cancel();
    this.subgoal=null;this.targetPosition=null;
    const movementSnapshot=world?.movement?.snapshot?.()??{};
    const manualOwnsMovement=world?.manualInputState?.active===true ||
      movementSnapshot.manualOverrideActive===true;
    if(wasActive&&movementSnapshot.active&&!manualOwnsMovement)
      world.movement.stop('gameplay_agent_stopped');
    if(wasActive&&world?.intelligence)world.intelligence.setGoal('standby');
    return {status:'ok',reason};
  }
  pause(reason) {
    this.phase='paused';
    this.reason=reason;
    this.lastPlan=null;
  }
  pauseForIntelligence(reason) {
    if(this.actionLeaseToken) this.skillCoordinator.releaseActionLease('gameplay_agent',this.actionLeaseToken,reason);
    this.actionLeaseToken=null;
    const world=this.world;
    if(world?.movement?.snapshot?.()?.active)
      world.movement.stop?.('intelligence_'+reason);
    // A planner veto invalidates an outstanding movement attempt; it is not a
    // failed server acknowledgement and must never be counted as progress.
    this.awaiting=null;
    this.pause(reason);
  }
  noteFailure(reason) {
    this.failures++;
    const failedSkills=this.awaiting?.skills??['pathfinding'];
    for(const skillId of failedSkills) this.skillCoordinator.recordOutcome(skillId,'failed',{reason});
    this.skillCoordinator.emit('movement.failed',{reason,goal:this.goal,dimension:this.dimension});
    if(this.actionLeaseToken) this.skillCoordinator.releaseActionLease('gameplay_agent',this.actionLeaseToken,reason);
    this.actionLeaseToken=null;
    const failedTarget=this.awaiting?.target;
    if(failedTarget)this.movementRecovery.blockWaypoint(this.dimension,failedTarget,reason);
    this.world?.intelligence?.noteOutcome('failed');
    this.reason=reason;
    this.awaiting=null;
    this.nextActionAt=this.clock()+1000;
    // Once non-neutral input has been sent, a missing server update leaves
    // the prior position unusable. Never retry movement from that stale anchor.
    if(this.world?.movement?.snapshot?.()?.unconfirmedMovement===true ||
       this.failures>=MAX_FAILURES) {
      this.stop(reason);return;
    }
    this.phase='recovering';
  }
  recordCell(position) {
    const key=[Math.floor(position.x),Math.floor(position.z)].join(',');
    this.recentCells.set(key,(this.recentCells.get(key)??0)+1);
    if(this.recentCells.size>96)
      this.recentCells.delete(this.recentCells.keys().next().value);
  }
  localTarget(world,threat=null) {
    const position=world.position,dim=world.dimension,y=Math.floor(position.y-1.62+0.01);
    const px=Math.floor(position.x),pz=Math.floor(position.z),targets=[];
    for(const heightOffset of [0,1,-1]) {
      for(let radius=1;radius<=3;radius++)for(const [dx,dz] of CARDINAL) {
        const x=px+dx*radius,z=pz+dz*radius,target={x:x+0.5,y:y+heightOffset+1.62,z:z+0.5};
        const plan=this.planRoute(world,position,target,{radius:Math.max(3,radius+1),verticalRadius:4});
        if(plan?.status!=='route_found'||!finite(plan.waypoint)||plan.path?.length<2)continue;
        if(threat) {
          const distNow=Math.hypot(position.x-threat.position.x,position.z-threat.position.z);
          const distAfter=Math.hypot(target.x-threat.position.x,target.z-threat.position.z);
          if(distAfter-distNow<0.7)continue;
          targets.push({plan,score:distAfter*10-radius-Math.abs(heightOffset)*1.5});
        } else {
          const visits=this.recentCells.get([x,z].join(','))??0;
          targets.push({plan,score:radius*3-visits*25-Math.abs(heightOffset)*2});
        }
      }
      if(targets.length)break;
    }
    targets.sort((a,b)=>b.score-a.score);const selected=targets[0];
    return selected?{waypoint:selected.plan.waypoint,jump:selected.plan.jump===true,swim:selected.plan.swim===true,
      climb:selected.plan.climb===true,sprint:selected.plan.sprint===true,sprintJump:selected.plan.sprintJump===true,waypointMode:selected.plan.waypointMode??'walk'}:null;
  }
  ignoreDrop(name) {
    this.ignoredDrops.delete(name);
    this.ignoredDrops.set(name,this.clock()+30000);
    while(this.ignoredDrops.size>32)
      this.ignoredDrops.delete(this.ignoredDrops.keys().next().value);
  }
  opportunisticDrop(world,foodOnly=false) {
    if(!world.layerThree?.snapshot || !world.layerThree?.planCollect)return false;
    const data=world.layerThree.snapshot(world.gameplayWorld());
    if(!data?.inventoryKnown||!Array.isArray(data.nearbyItemNames))return false;
    const now=this.clock();
    for(const name of data.nearbyItemNames.slice(0,12)) {
      if(typeof name!=='string'||!/^minecraft:[a-z0-9_./-]{1,80}$/.test(name))
        continue;
      if(foodOnly&&!FOOD_ITEMS.has(name))continue;
      if((this.ignoredDrops.get(name)??0)>now)continue;
      const result=world.layerThree.planCollect(name,1,world.gameplayWorld());
      if(result?.status!=='accepted')continue;
      this.subgoal={kind:'pickup',item:name,startedAt:now};
      return true;
    }
    return false;
  }
  survivalGoal(world) {
    const now=this.clock();
    const hunger=world.lifeSenses?.snapshot?.({
      position:world.position,dimension:world.dimension,spawned:world.spawned,
      closed:world.closed,respawnState:world.respawnRecovery.state,
      terrain:world.terrain
    })?.hunger;
    const needsFood=hunger!==null&&hunger!==undefined&&hunger<=6;
    if(this.subgoal) {
      const progress=world.layerThree?.preview?.(world.gameplayWorld());
      if(progress?.status==='observed_inventory_increase') {
        this.collected++;
        world.layerThree?.cancel?.();
        this.ignoreDrop(this.subgoal.item);
        this.subgoal=null;
        this.nextActionAt=now+500;
      }else if(now-this.subgoal.startedAt>10000) {
        // A disappearing drop without an inventory delta is not a confirmed
        // pickup. Don't loop forever attempting to collect it.
        this.ignoreDrop(this.subgoal.item);
        world.layerThree?.cancel?.();
        this.subgoal=null;
      }else if(progress?.status==='route_unverified' && finite(progress.nextPoint)) {
        const nav=this.planRoute(world,world.position,progress.nextPoint);
        if(nav?.status==='route_found'&&finite(nav.waypoint))
          return {status:'ready',waypoint:nav.waypoint,jump:nav.jump===true,swim:nav.swim===true,climb:nav.climb===true,sprint:nav.sprint===true,sprintJump:nav.sprintJump===true,waypointMode:nav.waypointMode,reason:'observed_drop_path_verified'};
        return {status:'paused',reason:nav?.reason??'drop_route_unverified'};
      }else{
        return {status:'paused',reason:progress?.status==='within_range'?
          'await_server_pickup_and_inventory_delta':
          'await_updated_drop_or_inventory'};
      }
    }
    if(!this.subgoal) {
      const picked=this.opportunisticDrop(world,needsFood);
      if(picked)return this.survivalGoal(world);
    }
    if(needsFood){
      world.layerFour?.planFood?.();
      return {status:'paused',reason:'food_needed_no_verified_item_use'};
    }
    const choice=this.localTarget(world);
    return choice?{status:'ready',waypoint:choice.waypoint,jump:choice.jump,swim:choice.swim,climb:choice.climb,sprint:choice.sprint,sprintJump:choice.sprintJump,waypointMode:choice.waypointMode,reason:'survival_explore_safe_ground'}:
      {status:'paused',reason:'survival_no_verified_path'};
  }

  targetFromGoal(world) {
    if(this.goal==='survive'||this.goal==='auto')return this.survivalGoal(world);
    const state=world.gameplayWorld();
    if(this.goal==='goto') {
      if(!finite(this.targetPosition))
        return {status:'paused',reason:'goto_target_missing'};
      if(distance(world.position,this.targetPosition)<=0.8)
        return {status:'complete',reason:'server_position_reached_goto_target'};
      const route=this.planRoute(world,world.position,this.targetPosition,{radius:16});
      return route?.status==='route_found'&&finite(route.waypoint)&&
        Array.isArray(route.path)&&route.path.length>=2
        ? {status:'ready',waypoint:route.waypoint,jump:route.jump===true,swim:route.swim===true,climb:route.climb===true,sprint:route.sprint===true,sprintJump:route.sprintJump===true,waypointMode:route.waypointMode,reason:'bounded_goto_route_verified'}
        : {status:'paused',reason:route?.reason??'goto_route_not_verified'};
    }
    if(this.goal==='explore') {
      const choice=this.localTarget(world);
      return choice?{status:'ready',waypoint:choice.waypoint,jump:choice.jump,swim:choice.swim,climb:choice.climb,sprint:choice.sprint,sprintJump:choice.sprintJump,waypointMode:choice.waypointMode,reason:'known_walkable_exploration'}:
        {status:'paused',reason:'no_safe_exploration_route'};
    }
    if(this.goal==='follow'||this.goal==='return_home') {
      const plan=world.layerTwo?.preview(state);
      if(!plan || plan.goal!==(this.goal==='follow'?'follow':'return'))
        return {status:'paused',reason:'navigation_goal_unavailable'};
      if(plan.status==='at_target')
        return {status:'complete',reason:'target_reached'};
      if(plan.status!=='route_unverified'||!finite(plan.nextPoint))
        return {status:'paused',reason:plan.reason??'target_not_visible'};
      const path=this.planRoute(world,world.position,plan.nextPoint);
      return path?.status==='route_found'&&finite(path.waypoint)?
        {status:'ready',waypoint:path.waypoint,jump:path.jump===true,swim:path.swim===true,climb:path.climb===true,sprint:path.sprint===true,sprintJump:path.sprintJump===true,waypointMode:path.waypointMode,reason:'verified_follow_or_return_route'}:
        {status:'paused',reason:path?.reason??'path_not_verified'};
    }
    if(this.goal==='gather') {
      const drop=world.layerThree?.preview(state);
      if(drop?.status==='observed_inventory_increase')
        return {status:'complete',reason:'server_confirmed_item_pickup'};
      if(drop?.status==='within_range')
        return {status:'paused',reason:'awaiting_server_item_pickup'};
      if(drop?.status!=='route_unverified'||!finite(drop.nextPoint))
        return {status:'paused',reason:drop?.reason??'item_drop_unavailable'};
      const path=this.planRoute(world,world.position,drop.nextPoint);
      return path?.status==='route_found'&&finite(path.waypoint)?
        {status:'ready',waypoint:path.waypoint,jump:path.jump===true,swim:path.swim===true,climb:path.climb===true,sprint:path.sprint===true,sprintJump:path.sprintJump===true,waypointMode:path.waypointMode,reason:'observed_drop_route_verified'}:
        {status:'paused',reason:path?.reason??'drop_route_not_verified'};
    }
    return {status:'paused',reason:'unsupported_goal'};
  }
  pulse() {
    if(!this.active)return;
    const world=this.world,now=this.clock();
    if(now-this.startedAt>MAX_RUN_MS||this.attempted>=MAX_STEPS) {
      this.stop('gameplay_run_budget_exhausted');return;
    }
    if(!world||world.dimension!==this.dimension) {
      this.stop('dimension_or_session_changed');return;
    }
    const blocker=this.readiness(world);
    if(blocker) {
      this.stop(blocker);return;
    }
    const generation=this.skillCoordinator.beginObservation({dimension:world.dimension,observedAt:now});
    if(typeof generation!=='number') { this.pause('shared_observation_generation_unavailable'); return; }
    const terrainSnapshot=world.terrain.snapshot();
    this.skillCoordinator.publish('world.position',{position:copy(world.position),dimension:world.dimension,
      observedAt:world.lastServerPositionAt},{dimension:world.dimension,observedAt:world.lastServerPositionAt,ttlMs:POSITION_TTL_MS,source:'bedrock_server'});
    this.skillCoordinator.publish('world.terrain',{collisionClassificationReady:terrainSnapshot.collisionClassificationReady===true,
      decodedSections:terrainSnapshot.decodedSections??0,registryEntries:terrainSnapshot.registryEntries??0},
      {dimension:world.dimension,observedAt:now,ttlMs:5000,source:'bedrock_terrain'});
    if(world.autonomy?.snapshot?.()?.active) {
      this.stop('follow_autonomy_started');return;
    }
    const life=world.lifeSenses.snapshot({
      position:world.position,dimension:world.dimension,spawned:world.spawned,
      closed:world.closed,respawnState:world.respawnRecovery.state,
      terrain:world.terrain
    });
    const activeLease=this.skillCoordinator.snapshot().lease;
    if(world.movement?.snapshot?.()?.manualOverrideActive===true ||
       activeLease?.owner==='manual_control') {
      if(this.awaiting) {
        for(const skillId of this.awaiting.skills??['pathfinding'])
          this.skillCoordinator.recordOutcome(skillId,'interrupted',{reason:'manual_override_preempted'});
        this.awaiting=null;
      }
      if(this.actionLeaseToken)
        this.skillCoordinator.releaseActionLease('gameplay_agent',this.actionLeaseToken,'manual_override_preempted');
      this.actionLeaseToken=null;
      this.pause('manual_override_preempted');
      return;
    }
    // The intelligence core is the high-level intent arbiter. The gameplay
    // agent remains the bounded executor and independently verifies every
    // route, movement pulse and server acknowledgement.
    const brain=world.intelligenceTick?.() ?? world.intelligence.snapshot?.();
    const pendingOwnAck=Boolean(this.awaiting &&
      world.movement?.snapshot?.()?.unconfirmedMovement===true &&
      now-this.awaiting.startedAt>=0 && now-this.awaiting.startedAt<=ACK_MS+1800);
    if(!brain || typeof brain.action!=='string') {
      this.pauseForIntelligence('intelligence_decision_unavailable');return;
    }
    this.skillCoordinator.publish('world.survival',{state:life.state,health:life.health,hunger:life.hunger,air:life.air},
      {dimension:world.dimension,observedAt:now,ttlMs:3000,source:'bedrock_life_senses'});
    this.skillCoordinator.publish('intelligence.directive',{action:brain.action,reason:brain.reason??'unknown',
      confidence:Number.isFinite(brain.confidence)?brain.confidence:0},
      {dimension:world.dimension,observedAt:now,ttlMs:3000,source:'minepilot_intelligence'});
    this.lastIntelligenceDirective={
      action:brain.action,reason:typeof brain.reason==='string'?brain.reason:'unknown',
      confidence:Number.isFinite(brain.confidence)?brain.confidence:0
    };
    if(brain.action==='await_respawn') {
      this.stop('intelligence_awaiting_respawn');return;
    }
    const awaitingPositionOnly= pendingOwnAck && brain.action==='observe' &&
      brain.reason==='world_state_stale';
    if((brain.action==='observe' || brain.positionUsable===false || brain.positionMode==='stale') &&
       !awaitingPositionOnly) {
      this.pauseForIntelligence(brain.reason==='world_state_stale'
        ?'intelligence_world_state_stale':'intelligence_observation_only');return;
    }
    if(life.state==='dead'||life.health===0) {
      this.stop('player_died');return;
    }
    if(life.health===null||life.health===undefined) {
      this.pauseForIntelligence('intelligence_health_unobserved');return;
    }
    const enemy=life.nearbyEntities?.find(e=>e.hostile===true &&
      Number.isFinite(e.distance)&&e.distance<=8 &&
      finite(e.position));
    const critical=life.health<=6 || (life.air!==null&&life.air<=4);
    const hunger=life.hunger!==null&&life.hunger<=6;
    const movement=world.movement;
    if(brain.action==='seek_safety') {
      if(!critical) {
        this.pauseForIntelligence('intelligence_safety_evidence_mismatch');return;
      }
      this.pauseForIntelligence('critical_vitals_wait_for_safe_recovery');return;
    }
    if(critical) {
      this.pauseForIntelligence('intelligence_safety_directive_missing');return;
    }
    if(brain.action==='avoid_threat') {
      if(!enemy) {
        this.pauseForIntelligence('intelligence_threat_evidence_mismatch');return;
      }
    } else if(enemy) {
      this.pauseForIntelligence('intelligence_threat_directive_missing');return;
    }
    if(brain.action==='find_food') {
      if(!hunger) {
        this.pauseForIntelligence('intelligence_food_evidence_mismatch');return;
      }
    } else if(hunger && !enemy) {
      this.pauseForIntelligence('intelligence_food_directive_missing');return;
    }
    if(!awaitingPositionOnly && brain.action!=='avoid_threat' && brain.action!=='find_food' &&
       brain.action!==GOAL_DIRECTIVES[this.goal]) {
      this.pauseForIntelligence('intelligence_goal_directive_mismatch');return;
    }
    // Inventory delta plus server pickup receipt is stronger evidence of
    // collecting an item than any movement acknowledgement. Treat it as an
    // independent completion, even if walking was still in progress.
    if(this.goal==='survive'&&this.subgoal &&
       world.layerThree?.preview?.(world.gameplayWorld())?.status===
         'observed_inventory_increase') {
      if(movement.snapshot?.()?.active)
        movement.stop?.('inventory_pickup_confirmed');
      for(const skillId of this.awaiting?.skills??[])
        this.skillCoordinator.recordOutcome(skillId,'interrupted',{reason:'inventory_pickup_confirmed'});
      if(this.actionLeaseToken) this.skillCoordinator.releaseActionLease('gameplay_agent',this.actionLeaseToken,'inventory_pickup_confirmed');
      this.actionLeaseToken=null;
      this.skillCoordinator.emit('movement.preempted',{reason:'inventory_pickup_confirmed',goal:this.goal});
      this.collected++;
      this.ignoreDrop(this.subgoal.item);
      world.layerThree?.cancel?.();
      this.subgoal=null;
      this.awaiting=null;
      this.phase='verified';
      this.reason='server_confirmed_drop_pickup';
      this.nextActionAt=now+500;
      return;
    }
    // Manual movement has the highest shared action priority. Never let a
    // manual position update accidentally verify an autonomous waypoint.
    const sharedLease=this.skillCoordinator.snapshot().lease;
    const preemptingOwner=sharedLease?.owner && sharedLease.owner!=='gameplay_agent'
      ?sharedLease.owner:null;
    if(this.awaiting && (preemptingOwner || movement.snapshot?.()?.manualOverrideActive===true)) {
      const preemptionReason=preemptingOwner==='manual_control' ||
        movement.snapshot?.()?.manualOverrideActive===true
        ?'manual_override_preempted':'skill_action_preempted';
      for(const skillId of this.awaiting.skills??['pathfinding'])
        this.skillCoordinator.recordOutcome(skillId,'interrupted',{reason:preemptionReason,owner:preemptingOwner??'manual_control'});
      this.skillCoordinator.emit('movement.preempted',{reason:preemptionReason,owner:preemptingOwner??'manual_control',goal:this.goal});
      if(this.actionLeaseToken) this.skillCoordinator.releaseActionLease('gameplay_agent',this.actionLeaseToken,preemptionReason);
      this.actionLeaseToken=null;
      this.awaiting=null;
      this.pause(preemptionReason);
      return;
    }
    // A newly recognized hostile takes priority over a pending walking
    // request. Stop that request; do NOT count it as confirmed or failed.
    // The next pulse may select a collision-checked retreat instead.
    if(enemy && this.awaiting && this.awaiting.kind!=='retreat') {
      movement.stop?.('threat_preempted_movement');
      for(const skillId of this.awaiting.skills??['pathfinding'])
        this.skillCoordinator.recordOutcome(skillId,'interrupted',{reason:'threat_preempted_movement'});
      if(this.actionLeaseToken) this.skillCoordinator.releaseActionLease('gameplay_agent',this.actionLeaseToken,'threat_preempted_movement');
      this.actionLeaseToken=null;
      this.skillCoordinator.emit('movement.preempted',{reason:'threat_preempted_movement',goal:this.goal});
      this.awaiting=null;
      this.phase='evading';
      this.reason='hostile_preempted_navigation';
      this.nextActionAt=now+250;
      return;
    }
    if(this.awaiting) {
      const a=this.awaiting;
      if(movement.snapshot?.()?.active) {
        if(now-a.startedAt>ACK_MS+1800) {
          movement.stop?.('server_progress_timeout');
          this.noteFailure('server_movement_not_confirmed');
        }
        return;
      }
      const updated=world.lastServerPositionAt!=null &&
        world.lastServerPositionAt>a.observedAt;
      const moved=distance(world.position,a.from)>=MIN_PROGRESS;
      const toward=distance(a.from,a.target)-
        distance(world.position,a.target)>=0.05;
      if(updated&&moved&&toward&&world.corrections<=a.corrections) {
        this.verified++;
        for(const skillId of a.skills??['pathfinding'])
          this.skillCoordinator.recordOutcome(skillId,'verified',{goal:this.goal,waypoint:copy(a.target)});
        this.skillCoordinator.emit('movement.verified',{goal:this.goal,waypoint:copy(a.target),
          serverPosition:copy(world.position),skills:a.skills??['pathfinding']});
        if(this.actionLeaseToken) this.skillCoordinator.releaseActionLease('gameplay_agent',this.actionLeaseToken,'server_position_verified');
        this.actionLeaseToken=null;
        this.failures=0;
        world.intelligence.noteOutcome('verified');
        this.recordCell(world.position);
        this.movementRecovery.clearWaypoint(this.dimension,a.target);
        this.awaiting=null;
        this.phase='verified';
        this.reason='server_confirmed_waypoint_progress';
        this.lastVerifiedAt=now;
        this.nextActionAt=now+400;
      } else if(world.corrections>a.corrections) {
        this.noteFailure('server_correction_not_verified_progress');
      } else if(now-a.startedAt>ACK_MS) {
        this.noteFailure('server_movement_not_confirmed');
      } else {
        this.phase='awaiting_server_confirmation';
        this.reason='movement_sent_not_yet_verified';
      }
      return;
    }
    if(movement.snapshot?.()?.active) {
      this.pause('other_movement_active');return;
    }
    if(now<this.nextActionAt)return;
    let target=null,planReason='',movementIntent={};
    if(enemy) {
      const retreat=this.localTarget(world,enemy);target=retreat?.waypoint??null;movementIntent=retreat??{};
      if(!target) {this.pause('no_verified_retreat_from_hostile');return;}
      planReason='verified_retreat_from_hostile';
    }else if(critical) {
      // Standing still while critically injured is safer than selecting an
      // arbitrary direction. Only move on *observed* retreat routes.
      this.pause('critical_vitals_wait_for_safe_recovery');return;
    }else if(hunger && this.goal!=='survive') {
      world.layerFour?.planFood?.();
      this.pause('low_hunger_requires_verified_food_interaction');return;
    }else{
      const goal=this.targetFromGoal(world);
      if(goal.status==='complete') {
        this.stop(goal.reason);return;
      }
      if(goal.status!=='ready') {
        this.pause(goal.reason);return;
      }
      target=goal.waypoint;planReason=goal.reason;movementIntent=goal;
    }
    if(!finite(target)) {this.pause('no_verified_next_waypoint');return;}
    // A final path check immediately before sending input: no stale terrain,
    // large drops, jumping or speculative collision assumptions.
    const path=this.planRoute(world,world.position,target,{radius:3});
    if(path?.status!=='route_found'||!finite(path.waypoint)||
       path.path?.length<2) {
      this.pause('waypoint_no_longer_verified');return;
    }
    const from=copy(world.position);
    const samePlannedMode=!movementIntent.waypointMode||movementIntent.waypointMode===path.waypointMode;
    // Revalidate every traversal flag against the fresh final route. Intent
    // from the earlier goal planner is not sufficient on its own: terrain or
    // route geometry may have changed before this packet is emitted.
    const verifiedJump=movementIntent.jump===true&&path.jump===true;
    const verifiedSprintJump=movementIntent.sprintJump===true&&path.sprintJump===true&&
      verifiedJump&&samePlannedMode;
    const verifiedSprint=movementIntent.sprint===true&&path.sprint===true&&
      samePlannedMode&&!verifiedJump;
    const movementSkills=['pathfinding'];
    if(verifiedJump) movementSkills.push('automated_jump');
    if(verifiedSprint||verifiedSprintJump) movementSkills.push('automated_sprint');
    if(movementIntent.swim===true&&path.swim===true) movementSkills.push('swimming_navigation');
    if(movementIntent.climb===true&&path.climb===true) movementSkills.push('climb_navigation');
    this.skillCoordinator.publish('navigation.intent',{goal:this.goal,reason:planReason,waypoint:copy(target),
      jump:movementIntent.jump===true,sprint:movementIntent.sprint===true,sprintJump:movementIntent.sprintJump===true},
      {dimension:world.dimension,observedAt:now,ttlMs:2500,source:'gameplay_agent'});
    this.skillCoordinator.publish('navigation.verified_route',{waypoint:copy(path.waypoint),
      waypointMode:path.waypointMode??'walk',pathLength:path.path.length,jump:verifiedJump,
      sprint:verifiedSprint||verifiedSprintJump,sprintJump:verifiedSprintJump,routeVerified:true},
      {dimension:world.dimension,observedAt:now,ttlMs:2500,source:'bedrock_route_planner'});
    const lease=this.skillCoordinator.acquireActionLease('gameplay_agent',{
      priority:enemy?'safety':'navigation',actionId:this.goal+':'+(this.attempted+1),ttlMs:ACK_MS+1800+500
    });
    if(lease.status!=='acquired') { this.pause('shared_action_lease_unavailable'); return; }
    this.actionLeaseToken=lease.lease.token;
    this.skillCoordinator.emit('movement.dispatched',{goal:this.goal,waypoint:copy(path.waypoint),
      skills:movementSkills,leaseToken:this.actionLeaseToken});
    const result=movement.runVerifiedStep?.(world,path.waypoint,8,{
      jump:verifiedJump,swim:movementIntent.swim===true&&path.swim===true,
      climb:movementIntent.climb===true&&path.climb===true,
      sprint:verifiedSprint||verifiedSprintJump,sprintJump:verifiedSprintJump,
      routeVerified:true
    });
    if(result?.status!=='accepted') {
      this.skillCoordinator.releaseActionLease('gameplay_agent',this.actionLeaseToken,'movement_input_rejected');
      this.actionLeaseToken=null;
      this.noteFailure(result?.reason??'movement_input_rejected');return;
    }
    this.attempted++;
    this.phase='moving';
    this.reason=planReason+'_awaiting_server';
    this.lastPlan={target:copy(path.waypoint),kind:enemy?'retreat':this.goal};
    this.awaiting={from,target:copy(path.waypoint),observedAt:world.lastServerPositionAt,
      corrections:world.corrections??0,startedAt:now,
      kind:enemy?'retreat':this.goal,skills:movementSkills};
  }
  snapshot() {
    return {active:this.active,goal:this.goal,phase:this.phase,reason:this.reason,
      attemptedSteps:this.attempted,serverVerifiedSteps:this.verified,
      failures:this.failures,maxSteps:MAX_STEPS,runBudgetMs:MAX_RUN_MS,
      target:this.awaiting?{...this.awaiting.target}:null,
      lastPlan:this.lastPlan?{target:{...this.lastPlan.target},kind:this.lastPlan.kind}:null,
      execution:this.active?'physics_verified_movement':'inactive',
      movementRecovery:this.movementRecovery.snapshot(),
      coordination:this.skillCoordinator.snapshot(),
      collectedDrops:this.collected,
      currentSubgoal:this.subgoal?{kind:this.subgoal.kind,item:this.subgoal.item}:null,
      targetPosition:this.targetPosition?{...this.targetPosition}:null,
      intelligenceDirective:this.lastIntelligenceDirective
        ?{...this.lastIntelligenceDirective}:null,
      autonomousCombat:false,autonomousMining:false,autonomousEating:false,
      serverVerified:this.verified>0};
  }
}
const AUTO_MODE_RESTART_DELAY_MS = 1500;
const AUTO_MODE_RETRY_DELAY_MS = 1000;
const AUTO_MODE_MIN_VERIFIED_STEPS = 3;
const AUTO_MODE_WAIT_REASONS = new Set([
  'world_not_ready', 'world_or_respawn_not_ready', 'respawn_not_ready',
  'survival_safety_override', 'manual_control_active', 'server_position_stale',
  'authoritative_movement_unavailable', 'verified_terrain_unavailable',
  'movement_unavailable', 'block_break_busy'
]);

/**
 * Session-scoped automatic survival controller. One explicit user enable
 * authorizes bounded "auto" gameplay cycles. The existing gameplay agent
 * remains the sole movement owner. A new cycle starts only after the previous
 * cycle ended on its normal budget with enough verified server progress.
 */
class BedrockAutomaticMode {
  constructor(options = {}) {
    this.clock = options.clock ?? Date.now;
    this.enabled = false;
    this.phase = 'idle';
    this.reason = 'disabled';
    this.world = null;
    this.dimension = null;
    this.startedAt = null;
    this.nextStartAt = 0;
    this.ownsAgent = false;
    this.cyclesStarted = 0;
    this.cyclesCompleted = 0;
    this.totalVerifiedSteps = 0;
    this.lastCycle = null;
  }

  preflight(world) {
    if (!world || world.closed) return 'session_closed';
    if (!world.spawned || world.dimension == null) return 'world_not_ready';
    if (world.respawnRecovery?.state && world.respawnRecovery.state !== 'alive')
      return 'respawn_not_ready';
    if (world.gameplayWorld?.().safetyHold) return 'survival_safety_override';
    const movement = world.movement?.snapshot?.() ?? {};
    const lease = world.skillCoordinator?.snapshot?.()?.lease;
    if (movement.manualOverrideActive === true || lease?.owner === 'manual_control')
      return 'manual_control_active';
    if (world.autonomy?.snapshot?.()?.active) return 'follow_autonomy_busy';
    if (typeof world.gameplayAgent?.start !== 'function')
      return 'gameplay_agent_unavailable';
    return world.gameplayAgent.readiness?.(world) ?? null;
  }

  start(world, options = {}) {
    if (options.confirmed !== true)
      return { status: 'rejected', reason: 'confirmation_required' };
    if (this.enabled) return { status: 'rejected', reason: 'automatic_mode_already_enabled' };
    if (!world || typeof world !== 'object' || !world.gameplayAgent)
      return { status: 'rejected', reason: 'gameplay_agent_unavailable' };
    if (world.gameplayAgent.snapshot?.()?.active)
      return { status: 'rejected', reason: 'gameplay_agent_busy' };
    if (world.autonomy?.snapshot?.()?.active)
      return { status: 'rejected', reason: 'follow_autonomy_busy' };

    this.enabled = true;
    this.phase = 'preflight';
    this.reason = 'automatic_mode_arming';
    this.world = world;
    this.dimension = world.dimension;
    this.startedAt = this.clock();
    this.nextStartAt = this.startedAt;
    this.ownsAgent = false;
    this.cyclesStarted = 0;
    this.cyclesCompleted = 0;
    this.totalVerifiedSteps = 0;
    this.lastCycle = null;
    this.tick();
    if (!this.enabled) return { status: 'rejected', reason: this.reason };
    return {
      status: 'accepted',
      reason: this.ownsAgent ? 'automatic_survival_mode_started'
        : 'automatic_mode_armed_waiting_for_readiness',
      automaticMode: this.snapshot()
    };
  }

  tick() {
    if (!this.enabled) return this.snapshot();
    const world = this.world;
    if (!world || world.closed) {
      this.stop('session_closed');
      return this.snapshot();
    }
    if (world.dimension !== this.dimension) {
      this.stop('dimension_changed');
      return this.snapshot();
    }

    const agent = world.gameplayAgent;
    const current = agent?.snapshot?.() ?? {};
    if (current.active === true) {
      if (!this.ownsAgent) {
        this.stop('external_gameplay_agent_started');
        return this.snapshot();
      }
      this.phase = current.phase === 'paused' ? 'paused' : 'running';
      this.reason = current.reason ?? 'automatic_survival_cycle_running';
      return this.snapshot();
    }

    if (this.ownsAgent) {
      this.ownsAgent = false;
      const verified = Number.isInteger(current.serverVerifiedSteps)
        ? Math.max(0, current.serverVerifiedSteps) : 0;
      const attempted = Number.isInteger(current.attemptedSteps)
        ? Math.max(0, current.attemptedSteps) : 0;
      const terminalReason = typeof current.reason === 'string' ? current.reason : 'unknown_agent_terminal';
      this.cyclesCompleted++;
      this.totalVerifiedSteps += verified;
      this.lastCycle = {
        reason: terminalReason, verifiedSteps: verified,
        attemptedSteps: attempted, completedAt: this.clock(),
        outcome: terminalReason === 'gameplay_run_budget_exhausted' &&
          verified >= AUTO_MODE_MIN_VERIFIED_STEPS ? 'verified' : 'stopped'
      };
      if (this.lastCycle.outcome === 'verified') {
        this.phase = 'cooldown';
        this.reason = 'verified_cycle_complete_restart_scheduled';
        this.nextStartAt = this.clock() + AUTO_MODE_RESTART_DELAY_MS;
      } else {
        this.stop('automatic_cycle_stopped_' + terminalReason);
      }
      return this.snapshot();
    }

    if (this.clock() < this.nextStartAt) return this.snapshot();
    const blocker = this.preflight(world);
    if (blocker) {
      if (AUTO_MODE_WAIT_REASONS.has(blocker)) {
        this.phase = 'waiting';
        this.reason = blocker;
        this.nextStartAt = this.clock() + AUTO_MODE_RETRY_DELAY_MS;
      } else {
        this.stop(blocker);
      }
      return this.snapshot();
    }

    const started = agent.start(world, { confirmed: true, goal: 'auto' });
    if (started?.status === 'accepted') {
      this.ownsAgent = true;
      this.cyclesStarted++;
      this.phase = 'running';
      this.reason = 'automatic_survival_cycle_started';
      return this.snapshot();
    }
    const failure = started?.reason ?? 'automatic_agent_start_failed';
    if (AUTO_MODE_WAIT_REASONS.has(failure)) {
      this.phase = 'waiting';
      this.reason = failure;
      this.nextStartAt = this.clock() + AUTO_MODE_RETRY_DELAY_MS;
    } else {
      this.stop(failure);
    }
    return this.snapshot();
  }

  stop(reason = 'user_disabled_automatic_mode') {
    const world = this.world;
    const shouldStopAgent = this.ownsAgent &&
      world?.gameplayAgent?.snapshot?.()?.active === true;
    this.enabled = false;
    this.phase = 'idle';
    this.reason = reason;
    this.world = null;
    this.dimension = null;
    this.ownsAgent = false;
    this.nextStartAt = 0;
    if (shouldStopAgent) world.gameplayAgent.stop(reason);
    return { status: 'ok', reason: 'automatic_mode_stopped', stopReason: reason };
  }

  snapshot() {
    return {
      enabled: this.enabled, mode: 'autonomous_survival',
      phase: this.phase, reason: this.reason,
      cyclesStarted: this.cyclesStarted, cyclesCompleted: this.cyclesCompleted,
      totalVerifiedSteps: this.totalVerifiedSteps, startedAt: this.startedAt,
      nextStartAt: this.enabled ? this.nextStartAt : null,
      lastCycle: this.lastCycle ? { ...this.lastCycle } : null,
      autonomousMining: false, autonomousCombat: false,
      autonomousCrafting: false, autonomousBuilding: false
    };
  }
}

module.exports={BedrockGameplayAgent,BedrockAutomaticMode};
