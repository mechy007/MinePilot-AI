'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {BedrockGameplayAgent,BedrockAutomaticMode}=require('./bedrock-gameplay-agent.cjs');
const {MinePilotIntelligence}=require('./bedrock-intelligence-core.cjs');
const {BedrockGameplayBridge}=require('./bedrock-gameplay-bridge.cjs');
const {EventEmitter}=require('node:events');

function fixture() {
  let now=1000,enabled=true,active=false,unconfirmed=false,muted=false,manualOverrideActive=false,routeMetadata={};
  let ticks=0,stopCount=0,foodPlans=0;
  let callback;
  const sent=[];
  let life={state:'exploring_ready',health:20,hunger:20,air:20,
    localTerrain:{unknown:0,hazard:0,status:'observed'},nearbyEntities:[]};
  const clock=()=>now;
  const agent=new BedrockGameplayAgent({
    clock,setInterval(fn){callback=fn;return 1;},
    clearInterval(){callback=null;}
  });
  const intelligence=new MinePilotIntelligence({clock});
  const movement={
    capability(){return enabled?'ready':'unavailable';},
    snapshot(){return {active,unconfirmedMovement:unconfirmed,manualOverrideActive};},
    runVerifiedStep(world,point,ticks,options){
      assert.ok(Math.hypot(point.x-world.position.x,point.z-world.position.z)<=2.1);
      sent.push({point:{...point},ticks,options:{...options}});active=true;unconfirmed=true;
      return {status:'accepted',reason:'queued_not_verified'};
    },
    stop(reason){stopCount++;active=false;unconfirmed=false;},
  };
  const layerTwo={
    chosen:null,
    preview(){
      return this.chosen??{status:'idle',goal:null};
    },
    follow(name){
      if(name!=='friend')return {status:'rejected',reason:'player_not_visible'};
      this.chosen={status:'route_unverified',goal:'follow',
        nextPoint:{x:9.5,y:65.62,z:8.5}};
      return {status:'accepted'};
    },
    returnHome(){
      this.chosen={status:'route_unverified',goal:'return',
        nextPoint:{x:8.5,y:65.62,z:7.5}};
      return {status:'accepted'};
    }
  };
  const layerThree={
    preview(){return {status:'idle'};}
  };
  const world={
    closed:false,spawned:true,dimension:0,
    self:'123',position:{x:8.5,y:65.62,z:8.5},
    respawnRecovery:{state:'alive'},
    movementAuthority:1,serverTick:100n,
    lastServerPositionAt:now,corrections:0,receivedChunks:new Map([['a',true]]),
    terrain:{
      snapshot(){return {collisionClassificationReady:true,decodedSections:1};},
      tile(d,x,y,z){return muted?'unknown':'walkable';}
    },
    routePlanner(terrain,dim,start,target){
      if(muted)return {status:'unverified',reason:'unverified_terrain'};
      const x=target.x-start.x,z=target.z-start.z;
      const dist=Math.hypot(x,z);
      if(dist<0.01)return {status:'unverified',reason:'at_target'};
      const waypoint={x:start.x+x/dist*Math.min(0.95,dist),
        y:start.y,z:start.z+z/dist*Math.min(0.95,dist)};
      return {status:'route_found',waypoint,path:[{...start},waypoint],...routeMetadata};
    },
    movement,
    layerTwo,layerThree,
    layerFour:{planFood(){foodPlans++;return {status:'accepted'};}},
    blockBreaker:{snapshot(){return {active:false};}},
    autonomy:{snapshot(){return {active:false};}},
    lifeSenses:{snapshot(){return life;}},
    intelligence,
    positionUsable(){return !unconfirmed && now-world.lastServerPositionAt<=7000;},
    gameplayWorld(){return {spawned:true,position:this.position,dimension:0,
      chunks:1,safetyHold:false};}
  };
  world.intelligenceTick=()=>{
    const age=now-world.lastServerPositionAt;
    return intelligence.decide({
      life,position:world.position,dimension:world.dimension,spawned:world.spawned,
      respawnState:world.respawnRecovery.state,positionAgeMs:age,
      positionUsable:age>=0&&age<=7000,idlePositionAnchor:false,
      terrainReady:world.terrain.snapshot().decodedSections>0,
      safetyHold:world.gameplayWorld().safetyHold
    });
  };
  return {agent,world,sent,intelligence,layerTwo,layerThree,
    tick(){agent.pulse();ticks++;},
    changeLife(next){life={...life,...next};},
    setTerrainUnknown(value){muted=value;},
    setMovementEnabled(value){enabled=value;},
    setManualOverride(value){manualOverrideActive=value;active=value;},
    setRouteMetadata(value){routeMetadata={...value};},
    movementEnds(){active=false;},
    advance(ms){now+=ms;},
    updatePosition(point){
      world.position={...point};world.lastServerPositionAt=now;unconfirmed=false;
    },
    get callbacks(){return callback;},
    get stopCount(){return stopCount;},
    get foodPlans(){return foodPlans;}
  };
}

test('agent is opt-in and cannot run without ready physics movement, live world, and verified terrain',()=>{
  const f=fixture();
  assert.equal(f.agent.start(f.world,{goal:'explore'}).reason,'confirmation_required');
  assert.equal(f.agent.start(f.world,{confirmed:true,goal:'fight'}).reason,'unsupported_goal');
  f.setMovementEnabled(false);
  assert.equal(f.agent.start(f.world,{confirmed:true,goal:'explore'}).reason,
    'movement_unavailable');
  f.setMovementEnabled(true);
  f.world.autonomy.snapshot=()=>({active:true});
  assert.equal(f.agent.start(f.world,{confirmed:true,goal:'explore'}).reason,
    'follow_autonomy_busy');
  f.world.autonomy.snapshot=()=>({active:false});
  assert.equal(f.agent.start(f.world,{confirmed:true,goal:'explore'}).status,'accepted');
  assert.equal(f.agent.snapshot().active,true);
  assert.equal(f.intelligence.snapshot().goal,'explore');
  f.agent.stop();
  assert.equal(f.agent.snapshot().active,false);
  assert.equal(f.intelligence.snapshot().goal,'standby');
});
test('stopping the autonomous agent does not cancel movement owned by manual input',()=>{
  const f=fixture();
  f.agent.start(f.world,{confirmed:true,goal:'explore'});
  f.tick();
  assert.equal(f.stopCount,0);
  f.setManualOverride(true);
  f.agent.stop('nemotron_disabled_by_user');
  assert.equal(f.agent.snapshot().active,false);
  assert.equal(f.stopCount,0,'manual movement remains owned by the user');
  assert.equal(f.world.movement.snapshot().manualOverrideActive,true);
});

test('in-flight movement waits for server confirmation without stale-position self-abort',()=>{
  const f=fixture();
  f.agent.start(f.world,{confirmed:true,goal:'explore'});
  f.tick();
  assert.equal(f.sent.length,1);
  assert.equal(f.agent.snapshot().active,true);
  assert.equal(f.world.positionUsable(),false);
  f.movementEnds();
  f.advance(300);
  f.tick();
  assert.equal(f.agent.snapshot().active,true,
    'the agent must keep waiting for its own bounded movement acknowledgement');
  assert.equal(f.agent.snapshot().serverVerifiedSteps,0);
  assert.equal(f.agent.awaiting!==null,true);
  const from=f.agent.awaiting.from, target=f.agent.awaiting.target;
  f.updatePosition({x:from.x+(target.x-from.x)*0.6,y:from.y,
    z:from.z+(target.z-from.z)*0.6});
  f.tick();
  assert.equal(f.agent.snapshot().serverVerifiedSteps,1);
  assert.equal(f.agent.snapshot().active,true);
  f.agent.stop();
});

test('observe-plan-move-verify: queued movement is never claimed as server-confirmed',()=>{
  const f=fixture();
  f.agent.start(f.world,{confirmed:true,goal:'explore'});
  f.tick();
  assert.equal(f.sent.length,1);
  assert.equal(f.agent.snapshot().attemptedSteps,1);
  assert.equal(f.agent.snapshot().serverVerifiedSteps,0);
  f.tick();
  assert.equal(f.sent.length,1,'no overlapping movement actions');
  f.movementEnds();
  f.advance(200);
  f.tick();
  assert.equal(f.agent.snapshot().serverVerifiedSteps,0,
    'no new authoritative server position');
  const goal=f.agent.awaiting.target,from=f.agent.awaiting.from;
  f.advance(300);
  f.updatePosition({x:from.x+(goal.x-from.x)*0.5,y:from.y,
    z:from.z+(goal.z-from.z)*0.5});
  f.tick();
  assert.equal(f.agent.snapshot().serverVerifiedSteps,1);
  assert.equal(f.intelligence.snapshot().outcomes.verified,1);
  assert.equal(f.agent.snapshot().phase,'verified');
  assert.equal(f.sent.length,1);
});
test('gameplay movement publishes shared skill evidence and holds one lease until server verification',()=>{
  const f=fixture();
  f.agent.start(f.world,{confirmed:true,goal:'explore'});
  f.tick();
  const coordinator=f.world.skillCoordinator;
  assert.ok(coordinator,'the gameplay agent must expose its shared coordinator to other skills');
  const snapshot=coordinator.snapshot();
  assert.equal(snapshot.lease.owner,'gameplay_agent');
  assert.equal(coordinator.read('world.position',{dimension:0}).status,'ok');
  assert.equal(coordinator.read('navigation.verified_route',{dimension:0,
    generation:snapshot.generation}).artifact.value.routeVerified,true);
  assert.equal(snapshot.outcomes.pathfinding,undefined);
  f.movementEnds();
  f.advance(300);
  const from=f.agent.awaiting.from,target=f.agent.awaiting.target;
  f.updatePosition({x:from.x+(target.x-from.x)*0.6,y:from.y,
    z:from.z+(target.z-from.z)*0.6});
  f.tick();
  assert.equal(coordinator.snapshot().lease,null,
    'the exclusive action lease is released only after fresh server position confirms progress');
  assert.equal(coordinator.snapshot().outcomes.pathfinding.verified,1);
  assert.ok(coordinator.events.some(event=>event.type==='movement.verified'));
  f.agent.stop();
});

test('manual control preempts an autonomous skill lease without accepting manual progress as a waypoint ack',()=>{
  const f=fixture();
  f.agent.start(f.world,{confirmed:true,goal:'explore'});
  f.tick();
  const coordinator=f.world.skillCoordinator;
  const manual=coordinator.acquireActionLease('manual_control',{priority:'manual',actionId:'joystick'});
  assert.equal(manual.status,'acquired');
  f.setManualOverride(true);
  f.tick();
  assert.equal(f.agent.awaiting,null);
  assert.equal(f.agent.snapshot().reason,'manual_override_preempted');
  assert.equal(f.agent.snapshot().serverVerifiedSteps,0);
  assert.equal(coordinator.snapshot().lease.owner,'manual_control');
  assert.equal(coordinator.snapshot().outcomes.pathfinding.interrupted,1);
  coordinator.releaseActionLease('manual_control',manual.lease.token);
  f.agent.stop();
});

test('unconfirmed movement timeout stops without retrying from a stale server anchor',()=>{
  const f=fixture();
  f.agent.start(f.world,{confirmed:true,goal:'explore'});
  f.tick();f.movementEnds();
  f.advance(4600);f.tick();
  assert.equal(f.sent.length,1);
  assert.equal(f.agent.snapshot().active,false);
  assert.equal(f.agent.snapshot().reason,'server_movement_not_confirmed');
  assert.equal(f.agent.snapshot().failures,1);
});
test('unknown terrain, missing food interaction and stale state never emit movement',()=>{
  const f=fixture();
  f.agent.start(f.world,{confirmed:true,goal:'explore'});
  f.setTerrainUnknown(true);f.tick();
  assert.equal(f.agent.snapshot().phase,'paused');
  assert.equal(f.sent.length,0);
  f.setTerrainUnknown(false);
  f.changeLife({hunger:2});
  f.tick();
  assert.equal(f.sent.length,0);
  assert.equal(f.agent.snapshot().reason,'low_hunger_requires_verified_food_interaction');
  assert.equal(f.foodPlans,1);
  f.advance(8000);
  f.tick();
  assert.equal(f.agent.snapshot().active,false);
  assert.equal(f.agent.snapshot().reason,'server_position_stale');
});
test('recognized hostile chooses verified retreat, never attacks, unknown terrain blocks retreat',()=>{
  const f=fixture();
  f.agent.start(f.world,{confirmed:true,goal:'explore'});
  f.changeLife({nearbyEntities:[{hostile:true,distance:2,
    position:{x:10.5,y:65,z:8.5}}]});
  f.tick();
  assert.equal(f.sent.length,1);
  assert.ok(f.sent[0].point.x<8.5,'retreats away from hostile to west');
  assert.equal(f.agent.snapshot().lastPlan.kind,'retreat');
  const g=fixture();
  g.agent.start(g.world,{confirmed:true,goal:'explore'});
  g.setTerrainUnknown(true);
  g.changeLife({nearbyEntities:[{hostile:true,distance:2,
    position:{x:10.5,y:65,z:8.5}}]});
  g.tick();
  assert.equal(g.sent.length,0);
  assert.equal(g.agent.snapshot().reason,'no_verified_retreat_from_hostile');
});
test('follow/return/gather require explicit prior goal or identifiable player and verify path',()=>{
  const f=fixture();
  assert.equal(f.agent.start(f.world,{confirmed:true,goal:'follow'}).reason,
    'select_follow_player_first');
  assert.equal(f.agent.start(f.world,{confirmed:true,goal:'follow',playerName:'wrong'}).reason,
    'player_not_visible');
  assert.equal(f.agent.start(f.world,{confirmed:true,goal:'follow',playerName:'friend'}).status,
    'accepted');
  f.tick();
  assert.equal(f.sent.length,1);
  f.agent.stop();
  const g=fixture();
  assert.equal(g.agent.start(g.world,{confirmed:true,goal:'return_home'}).status,
    'accepted');
  g.tick();assert.equal(g.sent.length,1);
  const h=fixture();
  assert.equal(h.agent.start(h.world,{confirmed:true,goal:'gather'}).reason,
    'select_observed_item_goal_first');
  h.layerThree.preview=()=>({status:'waiting_for_item',itemName:'minecraft:apple',reason:'no_matching_drop_observed'});
  assert.equal(h.agent.start(h.world,{confirmed:true,goal:'gather'}).status,'accepted');
  h.tick();
  assert.equal(h.agent.snapshot().reason,'no_matching_drop_observed');
  assert.equal(h.sent.length,0);
  h.layerThree.preview=()=>({status:'observed_inventory_increase',
    itemName:'minecraft:apple'});
  h.tick();
  assert.equal(h.agent.snapshot().active,false);
  assert.equal(h.agent.snapshot().reason,'server_confirmed_item_pickup');
});
test('change of dimension, death and authority loss stop the agent and free interval',()=>{
  const f=fixture();
  f.agent.start(f.world,{confirmed:true,goal:'explore'});
  assert.ok(f.callbacks);
  f.world.dimension=1;
  f.tick();
  assert.equal(f.agent.snapshot().active,false);
  assert.equal(f.callbacks,null);
  const dead=fixture();
  dead.agent.start(dead.world,{confirmed:true,goal:'explore'});
  dead.world.respawnRecovery.state='dead_waiting_for_server';
  dead.tick();
  assert.equal(dead.agent.snapshot().reason,'world_or_respawn_not_ready');
});
test('session bridge command rejects unconfirmed start and stops independent agent on session close',()=>{
  const client=new EventEmitter();
  client.queue=()=>{};
  const f=fixture();
  const bridge=new BedrockGameplayBridge(client,{
    gameplayAgent:f.agent,intelligence:f.intelligence,clock:()=>1000
  }).start();
  assert.equal(bridge.execute({version:'minepilot.gameplay.v1',requestId:'one',
    action:'agent_start',goal:'explore'}).reason,'confirmation_required');
  const snap=bridge.snapshot();
  assert.equal(snap.gameplayAgent.active,false);
  assert.equal(snap.gameplayAgent.serverVerifiedSteps,0);
  bridge.stop();
});

test('new hostile preempts an unconfirmed move before selecting a verified retreat',()=>{
  const f=fixture();
  f.agent.start(f.world,{confirmed:true,goal:'explore'});
  f.tick();
  assert.equal(f.agent.snapshot().attemptedSteps,1);
  assert.equal(f.agent.snapshot().serverVerifiedSteps,0);
  f.changeLife({nearbyEntities:[{hostile:true,distance:2,
    position:{x:10.5,y:65,z:8.5}}]});
  f.tick();
  assert.equal(f.agent.snapshot().phase,'evading');
  assert.equal(f.agent.awaiting,null);
  assert.ok(f.stopCount>=1,'pending movement pulse was interrupted');
  assert.equal(f.agent.snapshot().serverVerifiedSteps,0,
    'preempted movement must not count as verified');
  f.advance(300);
  f.tick();
  assert.equal(f.sent.length,2);
  assert.equal(f.agent.snapshot().lastPlan.kind,'retreat');
  f.agent.stop();
});


test('goto accepts only a nearby target with a verified route and verifies server progress', () => {
  const f=fixture();
  const target={x:10,y:65.62,z:8.5};
  assert.equal(f.agent.start(f.world,{goal:'goto',targetPosition:target}).reason,'confirmation_required');
  assert.equal(f.agent.start(f.world,{confirmed:true,goal:'goto',targetPosition:{x:40,y:65.62,z:8.5}}).reason,
    'goto_target_must_be_within_16_blocks');
  assert.equal(f.agent.start(f.world,{confirmed:true,goal:'goto',targetPosition:target}).status,'accepted');
  assert.deepEqual(f.agent.snapshot().targetPosition,target);
  f.tick();
  assert.equal(f.sent.length,1);
  const pending=f.agent.awaiting, from=pending.from, waypoint=pending.target;
  f.movementEnds();f.advance(200);
  f.updatePosition({x:from.x+(waypoint.x-from.x)*0.8,y:from.y,
    z:from.z+(waypoint.z-from.z)*0.8});
  f.tick();
  assert.equal(f.agent.snapshot().serverVerifiedSteps,1);
  assert.equal(f.agent.snapshot().active,true);
  f.agent.stop();
  assert.equal(f.agent.snapshot().targetPosition,null);
});

test('gameplay agent follows intelligence intent and fails closed when the selected goal disagrees',()=>{
  const f=fixture();
  f.agent.start(f.world,{confirmed:true,goal:'explore'});
  f.intelligence.setGoal('goto');
  f.tick();
  assert.equal(f.sent.length,0);
  assert.equal(f.agent.snapshot().reason,'intelligence_goal_directive_mismatch');
  assert.equal(f.agent.snapshot().intelligenceDirective.action,'go_to_position');
});

test('critical air is surfaced by intelligence and blocks ordinary exploration',()=>{
  const f=fixture();
  f.agent.start(f.world,{confirmed:true,goal:'explore'});
  f.changeLife({air:3});
  f.tick();
  assert.equal(f.sent.length,0);
  assert.equal(f.intelligence.snapshot().action,'seek_safety');
  assert.equal(f.intelligence.snapshot().reason,'critical_air_supply');
  assert.equal(f.agent.snapshot().reason,'critical_vitals_wait_for_safe_recovery');
});

test('automatic AI mode chooses safe exploration and keeps intelligence aligned with its survival policy',()=>{
  const f=fixture();
  const started=f.agent.start(f.world,{confirmed:true,goal:'auto'});
  assert.equal(started.status,'accepted');
  assert.equal(f.agent.snapshot().goal,'auto');
  assert.equal(f.intelligence.snapshot().goal,'survive');
  f.tick();
  assert.equal(f.sent.length,1,'automatic mode should produce a real physics movement step');
  assert.equal(f.agent.snapshot().phase,'moving');
  assert.equal(f.agent.snapshot().serverVerifiedSteps,0,
    'queued movement is not server-confirmed movement');
  f.agent.stop('test_complete');
  assert.equal(f.agent.snapshot().active,false);
  assert.equal(f.agent.snapshot().reason,'test_complete');
});

test('automatic AI mode prioritizes a verified retreat when a recognized hostile is nearby',()=>{
  const f=fixture();
  f.agent.start(f.world,{confirmed:true,goal:'auto'});
  f.changeLife({nearbyEntities:[{hostile:true,distance:2,
    position:{x:10.5,y:65,z:8.5}}]});
  f.tick();
  assert.equal(f.sent.length,1);
  assert.ok(f.sent[0].point.x<8.5,'automatic mode must move away from the observed hostile');
  assert.equal(f.agent.snapshot().lastPlan.kind,'retreat');
  f.agent.stop();
});


test('server-corrected failed waypoint is temporarily excluded from the next route plan',()=>{
 const f=fixture();f.agent.world=f.world;f.agent.active=true;f.agent.dimension=0;
 f.agent.awaiting={target:{x:9.5,y:65.62,z:8.5}};
 f.agent.noteFailure('server_correction_not_verified_progress');
 assert.deepEqual(f.agent.snapshot().movementRecovery.blockedWaypoints.map(item=>item.key),['0:9,64,8']);
 f.agent.stop('test_cleanup');
});


test('gameplay agent sends jump only when both planned intent and final route verify a step-up',()=>{
  const f=fixture();
  f.setRouteMetadata({jump:true,waypointMode:'jump'});
  f.agent.start(f.world,{confirmed:true,goal:'explore'});
  f.tick();
  assert.equal(f.sent.length,1);
  assert.equal(f.sent[0].options.jump,true);
  assert.equal(f.sent[0].options.routeVerified,true);
  f.agent.stop('test_cleanup');
});

test('gameplay agent preserves sprint only when both planned intent and final route verify sprint',()=>{
  const f=fixture();
  f.setRouteMetadata({sprint:true,waypointMode:'walk'});
  f.agent.start(f.world,{confirmed:true,goal:'explore'});
  f.tick();
  assert.equal(f.sent.length,1);
  assert.equal(f.sent[0].options.sprint,true);
  assert.equal(f.sent[0].options.jump,false);
  f.agent.stop('test_cleanup');
});

test('gameplay agent preserves sprint-jump only when final route confirms both flags',()=>{
  const f=fixture();
  f.setRouteMetadata({jump:true,sprintJump:true,waypointMode:'jump'});
  f.agent.start(f.world,{confirmed:true,goal:'explore'});
  f.tick();
  assert.equal(f.sent.length,1);
  assert.equal(f.sent[0].options.jump,true);
  assert.equal(f.sent[0].options.sprint,true);
  assert.equal(f.sent[0].options.sprintJump,true);
  f.agent.stop('test_cleanup');
});


function automaticModeWorld(options = {}) {
  let active = false, reason = 'not_enabled', verified = 0, attempted = 0;
  const calls = [];
  const agent = {
    readiness: () => options.readinessReason ?? null,
    start(_world, request) {
      calls.push({ ...request });
      if (options.startResult) return options.startResult;
      active = true; reason = 'running'; verified = 0; attempted = 0;
      return { status: 'accepted' };
    },
    stop(stopReason) { active = false; reason = stopReason; return { status: 'ok' }; },
    snapshot() { return { active, phase: active ? 'moving' : 'idle', reason,
      serverVerifiedSteps: verified, attemptedSteps: attempted }; },
    finish(nextReason, nextVerified, nextAttempted = 40) {
      active = false; reason = nextReason; verified = nextVerified; attempted = nextAttempted;
    }
  };
  let safetyHold = options.safetyHold === true;
  let manualOverride = options.manualOverride === true;
  const world = {
    closed: false, spawned: true, dimension: 0,
    respawnRecovery: { state: 'alive' },
    gameplayWorld: () => ({ safetyHold }),
    movement: { snapshot: () => ({ manualOverrideActive: manualOverride }) },
    gameplayAgent: agent,
    autonomy: { snapshot: () => ({ active: false }) }
  };
  return { world, agent, calls, setSafetyHold: value => { safetyHold = value; },
    setManualOverride: value => { manualOverride = value; } };
}

test('automatic mode requires one explicit enable and then starts the autonomous goal itself', () => {
  let now = 1000;
  const fixture = automaticModeWorld();
  const mode = new BedrockAutomaticMode({ clock: () => now });
  assert.equal(mode.start(fixture.world, { confirmed: false }).reason, 'confirmation_required');
  assert.equal(fixture.calls.length, 0);
  const started = mode.start(fixture.world, { confirmed: true });
  assert.equal(started.status, 'accepted');
  assert.equal(started.reason, 'automatic_survival_mode_started');
  assert.deepEqual(fixture.calls, [{ confirmed: true, goal: 'auto' }]);
  assert.equal(mode.snapshot().enabled, true);
  mode.tick();
  assert.equal(fixture.calls.length, 1, 'normal ticks must not require another player command');
  mode.stop();
  assert.equal(fixture.agent.snapshot().active, false);
});

test('automatic mode restarts only after a bounded cycle has enough verified progress', () => {
  let now = 1000;
  const fixture = automaticModeWorld();
  const mode = new BedrockAutomaticMode({ clock: () => now });
  assert.equal(mode.start(fixture.world, { confirmed: true }).status, 'accepted');
  fixture.agent.finish('gameplay_run_budget_exhausted', 4);
  mode.tick();
  assert.equal(mode.snapshot().enabled, true);
  assert.equal(mode.snapshot().phase, 'cooldown');
  assert.equal(mode.snapshot().cyclesCompleted, 1);
  assert.equal(mode.snapshot().totalVerifiedSteps, 4);
  now += 1499; mode.tick();
  assert.equal(fixture.calls.length, 1);
  now += 1; mode.tick();
  assert.equal(fixture.calls.length, 2, 'the next cycle starts without another command');
  assert.equal(mode.snapshot().cyclesStarted, 2);
});

test('automatic mode stops after an unverified or unexpected terminal cycle', () => {
  const fixture = automaticModeWorld();
  const mode = new BedrockAutomaticMode({ clock: () => 1000 });
  assert.equal(mode.start(fixture.world, { confirmed: true }).status, 'accepted');
  fixture.agent.finish('server_movement_not_confirmed', 0, 1);
  mode.tick();
  assert.equal(mode.snapshot().enabled, false);
  assert.equal(mode.snapshot().reason, 'automatic_cycle_stopped_server_movement_not_confirmed');
  assert.equal(fixture.calls.length, 1, 'unverified cycles must not be retried');
});

test('automatic mode waits for manual control and safety gates, then resumes on its own', () => {
  let now = 1000;
  const fixture = automaticModeWorld({ manualOverride: true });
  const mode = new BedrockAutomaticMode({ clock: () => now });
  assert.equal(mode.start(fixture.world, { confirmed: true }).status, 'accepted');
  assert.equal(mode.snapshot().phase, 'waiting');
  assert.equal(fixture.calls.length, 0);
  fixture.setManualOverride(false);
  now += 1000; mode.tick();
  assert.equal(fixture.calls.length, 1);
  mode.stop();

  const unsafe = automaticModeWorld({ safetyHold: true });
  const second = new BedrockAutomaticMode({ clock: () => now });
  assert.equal(second.start(unsafe.world, { confirmed: true }).status, 'accepted');
  assert.equal(second.snapshot().phase, 'waiting');
  assert.equal(unsafe.calls.length, 0);
  unsafe.setSafetyHold(false);
  now += 1000; second.tick();
  assert.equal(unsafe.calls.length, 1);
  second.stop();
});
