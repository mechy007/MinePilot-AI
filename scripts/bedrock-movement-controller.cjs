'use strict';

const path = require('node:path');
const vendorRoot = path.basename(__dirname) === 'scripts'
  ? path.resolve(__dirname, '..', 'vendor')
  : path.join(__dirname, 'vendor');
const { Vec3 } = require(path.join(vendorRoot, 'bedboo-physics/lib/vec3'));
const { Physics, PlayerState } = require(path.join(vendorRoot, 'bedboo-physics/lib/physics'));
const { buildFlags } = require(path.join(vendorRoot, 'bedboo-physics/lib/physics/input'));
const { createInputQueue } = require(path.join(vendorRoot, 'bedboo-physics/lib/bedrock/input_queue'));
const { EYE_HEIGHT } = require(path.join(vendorRoot, 'bedboo-physics/lib/bedrock/constants'));
const { loadBedrockCollisionData } = require('./bedrock-collision-data.cjs');
const { getBedrockSkillCoordinator } = require('./bedrock-skill-coordinator.cjs');

const TICK_MS = 50;
const HISTORY_LIMIT = 60;
const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
const finite3 = p => p && ['x', 'y', 'z'].every(k => Number.isFinite(p[k]));
const validTick = value => typeof value === 'bigint' && value >= 0n;
const wireYaw = yaw => ((180 - yaw * 180 / Math.PI) % 360 + 360) % 360;
const wirePitch = pitch => clamp(-pitch * 180 / Math.PI, -90, 90);
const fromWireYaw = yaw => Math.PI - Number(yaw) * Math.PI / 180;
const fromWirePitch = pitch => -Number(pitch) * Math.PI / 180;
const viewDirection = (yaw, pitch) => {
  const cp = Math.cos(pitch);
  return { x: -Math.sin(yaw) * cp, y: Math.sin(pitch), z: -Math.cos(yaw) * cp };
};
const feetFromWire = p => new Vec3(p.x, p.y - EYE_HEIGHT, p.z);
const feetToWire = p => ({ x: p.x, y: p.y + EYE_HEIGHT, z: p.z });

function cloneState(state) {
  const out = { ...state };
  out.pos = state.pos.clone();
  out.vel = state.vel.clone();
  out.control = { ...(state.control ?? {}) };
  out.moveVector = state.moveVector ? { ...state.moveVector } : undefined;
  out.attributes = state.attributes ? { ...state.attributes } : {};
  return out;
}

function restoreState(target, snapshot) {
  const copy = cloneState(snapshot);
  for (const key of Object.keys(target)) delete target[key];
  Object.assign(target, copy);
  return target;
}

class BedrockPhysicsWorld {
  constructor(terrain, collisionData, dimension) {
    this.terrain = terrain;
    this.collisionData = collisionData;
    this.dimension = dimension;
    this.unknown = false;
    this.queries = 0;
    this.unknownCells = [];
    this.hashedIds = false;
    this.blockCache = new Map();
  }
  beginTick() {
    this.unknown = false;
    this.queries = 0;
    this.unknownCells = [];
    this.blockCache.clear();
  }
  getBlock(pos) {
    const x = Math.floor(pos.x);
    const y = Math.floor(pos.y);
    const z = Math.floor(pos.z);
    const cacheKey = x + ',' + y + ',' + z;
    if (this.blockCache.has(cacheKey)) return this.blockCache.get(cacheKey);
    const runtimeId = this.terrain?.blockId(this.dimension, x, y, z);
    this.queries++;
    if (runtimeId === null || runtimeId === undefined) {
      this.unknown = true;
      if (this.unknownCells.length < 8)
        this.unknownCells.push({ x, y, z, reason: 'block_not_observed' });
      this.blockCache.set(cacheKey, null);
      return null;
    }
    const key = this.hashedIds ? (Number(runtimeId) >>> 0) : Number(runtimeId);
    const profile = this.hashedIds
      ? this.collisionData.profilesByHash.get(key)
      : this.collisionData.profilesByStateId.get(key);
    const registered = this.terrain?.registry?.get(key);
    const profileName = profile?.name?.replace(/^minecraft:/, '');
    const expectedName = profile?.name?.startsWith('minecraft:')
      ? profile.name : 'minecraft:' + (profile?.name ?? '');
    if (!profile || profileName === 'unknown' || !registered || registered.name !== expectedName) {
      this.unknown = true;
      if (this.unknownCells.length < 8)
        this.unknownCells.push({ x, y, z, reason: 'collision_mapping_unavailable',
          runtimeId: Number(runtimeId) });
      this.blockCache.set(cacheKey, null);
      return null;
    }
    const block = {
      name: profile.name.replace(/^minecraft:/, ''),
      type: profile.id,
      boundingBox: profile.boundingBox,
      friction: profile.friction,
      metadata: profile.metadata,
      isWaterlogged: profile.isWaterlogged,
      _properties: profile.properties,
      position: new Vec3(x, y, z),
      shapes: profile.shapes,
      getProperties: () => profile.properties
    };
    this.blockCache.set(cacheKey, block);
    return block;
  }
}

class BedrockMovementController {
  constructor(client, options = {}) {
    if (!client || typeof client.queue !== 'function') throw new TypeError('Bedrock client is required');
    this.client = client;
    this.clock = options.clock ?? Date.now;
    this.blockExecutor = options.blockExecutor ?? null;
    this.terrain = options.terrain ?? null;
    this.collisionData = options.collisionData ?? null;
    this.physics = null;
    this.physicsWorld = null;
    this.queueBot = { _client: client, emit: () => {} };
    this.inputQueue = createInputQueue(this.queueBot, {
      now: this.clock,
      maxCatchupTicks: 4,
      timers: options.timers
    });
    this.world = null;
    this.state = null;
    this.previousInput = null;
    this.history = [];
    this.controls = { x: 0, z: 0, jump: false, sprint: false, sneak: false };
    this.manualHoldDeadline = 0;
    this.jumpPulseDeadline = null;
    this.manualHoldActive = false;
    this.manualOverrideActive = false;
    this.manualLeaseToken = null;
    this.lastServerPosition = null;
    this.lastServerPositionAt = null;
    this.lastServerTick = null;
    this.unconfirmedMovement = false;
    this.nonNeutralFrames = 0;
    this.lastNonNeutralAt = null;
    this.lastPredictedAt = null;
    this.lastServerAckAt = null;
    this.started = false;
    this.stopAfterBlockAbort = false;
    this.stopAfterBlockAbortReason = null;
    this.framesSent = 0;
    this.corrections = 0;
    this.lastCorrection = null;
    this.lastError = null;
    this.lastMovementResult = { status: 'idle', reason: 'not_started' };
    this.lastInput = null;
    this.inputQueue.setProvider((tick) => this.tick(tick));
    this.inputQueue.onSent((packet, tick) => {
      this.framesSent++;
      const inputFlags = Array.isArray(packet.input_data) ? packet.input_data : [];
      const blockActions = Array.isArray(packet.block_action) ? packet.block_action : [];
      this.lastInput = { tick: String(tick), position: packet.position, delta: packet.delta,
        input: inputFlags, blockActions: blockActions.map(action => ({
          action: action?.action ?? null, position: action?.position ?? null, face: action?.face ?? null
        })) };
      const moveVector = packet.move_vector ?? {};
      const activeMove = Math.hypot(Number(moveVector.x) || 0, Number(moveVector.z) || 0) > 0.01;
      const activeAction = inputFlags.some(flag => ['jump', 'sprint', 'sneak'].includes(flag));
      if (this.manualHoldActive || activeMove || activeAction)
        this.lastPredictedAt = this.clock();
      this.blockExecutor?.pulseTimeout?.();
      const position = packet.position;
      const predictedDisplacement = finite3(position) && finite3(this.lastServerPosition)
        ? Math.hypot(position.x - this.lastServerPosition.x,
            position.y - this.lastServerPosition.y, position.z - this.lastServerPosition.z)
        : 0;
      if (predictedDisplacement > 0.02) {
        if (!this.unconfirmedMovement) this.lastNonNeutralAt = this.clock();
        this.unconfirmedMovement = true;
        this.nonNeutralFrames++;
        this.lastMovementResult = { status: 'awaiting_server_correction',
        reason: 'server_correction_only_if_prediction_differs' };
      }
      if (this.stopAfterBlockAbort && blockActions.some(action => action?.action === 'abort_break')) {
        const reason = this.stopAfterBlockAbortReason ?? 'stopped';
        this.stopAfterBlockAbort = false;
        this.stopAfterBlockAbortReason = null;
        this.inputQueue.stop();
        this.started = false;
        this.lastMovementResult = { status: 'idle', reason,
          blockBreakAbort: 'sent_in_player_auth_input', abortTick: String(tick) };
      }
    });
  }

  setBlockExecutor(executor) {
    this.blockExecutor = executor ?? null;
    return true;
  }

  loadPhysics() {
    if (this.physics) return true;
    try {
      this.collisionData ??= loadBedrockCollisionData();
      this.physicsWorld = new BedrockPhysicsWorld(this.terrain, this.collisionData, this.world?.dimension);
      this.physics = Physics(this.collisionData.registry, this.physicsWorld);
      return true;
    } catch (error) {
      this.lastError = error?.message ?? 'physics_data_unavailable';
      this.lastMovementResult = { status: 'unavailable', reason: 'physics_data_unavailable' };
      return false;
    }
  }

  capability(world = this.world) {
    if (!this.started || !this.inputQueue.isRunning()) return 'unavailable';
    if (!world || world.closed || !world.spawned || !finite3(world.position) ||
        !world.self || ![1, 2].includes(world.movementAuthority) ||
        !validTick(world.serverTick) || !world.terrain ||
        world.terrain.dimension !== world.dimension || world.receivedChunks?.size === 0) return 'unavailable';
    if (!this.collisionData || !this.physics || !this.physicsWorld) return 'unavailable';
    // A previous physics tick may have encountered a chunk that was not
    // decoded yet. Re-sample the current collision envelope before reporting
    // capability; otherwise UI and bridge can deadlock on a stale unknown flag.
    return this.preflightTerrain(world) ? 'ready' : 'unavailable';
  }

  startPresence(world) {
    if (!world || !world.spawned || !finite3(world.position) || !world.self ||
        ![1, 2].includes(world.movementAuthority) || !validTick(world.serverTick) ||
        world.closed || world.dimension == null || !world.terrain) return false;
    this.world = world;
    this.terrain = world.terrain;
    if (!this.loadPhysics()) return false;
    this.physicsWorld.dimension = world.dimension;
    const hashedAirId = (-604749536) >>> 0;
    this.physicsWorld.hashedIds = world.blockNetworkIdsAreHashes === true ||
      (world.blockNetworkIdsAreHashes !== false && this.terrain.registry?.has(hashedAirId) === true);
    this.lastServerPosition = { ...world.position };
    this.lastServerPositionAt = world.lastServerPositionAt ?? this.clock();
    this.lastServerTick = world.serverTick;
    this.unconfirmedMovement = false;
    this.nonNeutralFrames = 0;
    this.lastNonNeutralAt = null;
    this.lastPredictedAt = null;
    this.lastServerAckAt = this.clock();
    if (!this.started || !this.state) this.resetFromServer(world.position, world.yaw, world.pitch, false);
    this.preflightTerrain(world);
    this.inputQueue.anchor(world.serverTick, world.serverTickObservedAt ?? this.clock());
    this.inputQueue.start();
    this.started = true;
    this.lastMovementResult = { status: 'ready', reason: 'server_tick_stream_started' };
    return true;
  }

  resetFromServer(position, yaw, pitch, onGround = false, delta = { x: 0, y: 0, z: 0 }) {
    if (!finite3(position)) return false;
    const entity = {
      position: feetFromWire(position),
      velocity: new Vec3(Number(delta.x) || 0, Number(delta.y) || 0, Number(delta.z) || 0),
      onGround: !!onGround,
      isInWater: false,
      isInLava: false,
      isInWeb: false,
      isCollidedHorizontally: false,
      isCollidedVertically: !!onGround,
      elytraFlying: false,
      attributes: {},
      effects: {},
      yaw: Number.isFinite(yaw) ? fromWireYaw(yaw) : 0,
      pitch: Number.isFinite(pitch) ? fromWirePitch(pitch) : 0
    };
    const shim = {
      registry: this.collisionData?.registry ?? { blocksByName: {}, blocksArray: [], effectsByName: {} },
      entity,
      jumpTicks: 0,
      jumpQueued: false,
      fireworkRocketDuration: 0,
      inventory: { slots: [] },
      abilities: {},
      _bedrock: { physics: { isFlying: () => false } }
    };
    this.state = new PlayerState(shim, { forward: false, back: false, left: false, right: false,
      jump: false, sprint: false, sneak: false });
    this.state.moveVector = { x: 0, z: 0 };
    this.previousInput = null;
    this.history = [];
    this.lastServerPosition = { ...position };
    this.lastServerPositionAt = this.clock();
    this.unconfirmedMovement = false;
    this.nonNeutralFrames = 0;
    this.lastNonNeutralAt = null;
    this.lastPredictedAt = null;
    this.lastServerAckAt = this.clock();
    return true;
  }

  setControls(vector = {}, options = {}) {
    const x = clamp(Number(vector.x) || 0, -1, 1);
    const z = clamp(Number(vector.z) || 0, -1, 1);
    const length = Math.hypot(x, z);
    const scale = length > 1 ? 1 / length : 1;
    this.controls = {
      x: x * scale,
      z: z * scale,
      jump: options.jump === true,
      sprint: options.sprint === true,
      sneak: options.sneak === true
    };
  }

  preflightTerrain(world = this.world) {
    if (!world || !finite3(world.position) || !this.physicsWorld) return false;
    // The bridge's last server position can lag behind the local prediction.
    // Sample around the current simulated feet position, not the spawn anchor.
    const feet = this.state?.pos ?? feetFromWire(world.position);
    this.physicsWorld.beginTick();
    for (let y = Math.floor(feet.y) - 1; y <= Math.floor(feet.y + 2); y++) {
      for (let z = Math.floor(feet.z) - 1; z <= Math.floor(feet.z + 1); z++) {
        for (let x = Math.floor(feet.x) - 1; x <= Math.floor(feet.x + 1); x++) {
          this.physicsWorld.getBlock(new Vec3(x, y, z));
        }
      }
    }
    return !this.physicsWorld.unknown;
  }

  runManualHold(world, options = {}) {
    if (options.vector && (!Number.isFinite(options.vector.x) || !Number.isFinite(options.vector.y) ||
        Math.abs(options.vector.x) > 1 || Math.abs(options.vector.y) > 1))
      return { status: 'rejected', reason: 'invalid_analog_vector' };
    if (options.ticks != null && (!Number.isInteger(options.ticks) || options.ticks < 1 || options.ticks > 20))
      return { status: 'rejected', reason: 'invalid_manual_duration' };
    // capability() now refreshes the local collision envelope.
    if (this.capability(world) !== 'ready')
      return { status: 'rejected', reason: this.lastError
        ? 'physics_data_unavailable'
        : this.physicsWorld?.unknown ? 'terrain_not_fully_observed' : 'movement_unavailable' };
    const modes = {
      forward: { x: 0, z: 1 }, backward: { x: 0, z: -1 },
      strafe_left: { x: -1, z: 0 }, strafe_right: { x: 1, z: 0 },
      turn_left: { x: 0, z: 0 }, turn_right: { x: 0, z: 0 },
      look_up: { x: 0, z: 0 }, look_down: { x: 0, z: 0 },
      jump: { x: 0, z: 0 }, sprint: { x: 0, z: 0 }, sneak: { x: 0, z: 0 }
    };
    const vector = options.vector && Number.isFinite(options.vector.x) && Number.isFinite(options.vector.y)
      ? { x: options.vector.x, z: options.vector.y } : modes[options.mode];
    if (!vector) return { status: 'rejected', reason: 'unsupported_manual_input' };
    const hasManualAction = Math.hypot(vector.x, vector.z) > 0 ||
      options.jump === true || options.sprint === true || options.sneak === true;
    const coordinator = getBedrockSkillCoordinator(world, { clock: this.clock });
    if (hasManualAction) {
      const lease = coordinator.acquireActionLease('manual_control', {
        priority: 'manual', actionId: 'manual:' + this.clock(), ttlMs: 1500
      });
      if (lease.status !== 'acquired')
        return { status: 'rejected', reason: 'manual_action_lease_unavailable' };
      this.manualLeaseToken = lease.lease.token;
      coordinator.emit('manual.input',{mode:options.mode??'analog',vector:{x:vector.x,z:vector.z},
        jump:options.jump===true,sprint:options.sprint===true,sneak:options.sneak===true});
    } else if (this.manualLeaseToken) {
      coordinator.releaseActionLease('manual_control',this.manualLeaseToken,'manual_look_only');
      this.manualLeaseToken = null;
    }
    this.jumpPulseDeadline = null;
    this.setControls(vector, options);
    if (options.mode === 'turn_left' || options.mode === 'turn_right') {
      const direction = options.mode === 'turn_left' ? -1 : 1;
      if (this.state) this.state.yaw += direction * (5 * Math.PI / 180);
    } else if (options.mode === 'look_up' || options.mode === 'look_down') {
      const direction = options.mode === 'look_up' ? 1 : -1;
      if (this.state) this.state.pitch = clamp(this.state.pitch +
        direction * (5 * Math.PI / 180), -Math.PI / 2, Math.PI / 2);
    }
    this.manualHoldActive = Math.hypot(vector.x, vector.z) > 0 || options.jump === true ||
      options.sprint === true || options.sneak === true;
    this.manualOverrideActive = this.manualHoldActive;
    this.manualHoldDeadline = this.clock() + 1100;
    this.lastMovementResult = { status: 'accepted', reason: 'movement_controls_applied' };
    return this.lastMovementResult;
  }

  refreshManualHold(world = this.world, options = {}) {
    if (!this.manualHoldActive)
      return options.requireActive === true
        ? { status: 'expired', reason: 'manual_hold_not_active' }
        : { status: 'ok', reason: 'manual_hold_not_active' };
    if (!world || world.closed || !world.spawned || world !== this.world) {
      this.releaseManual();
      return { status: 'rejected', reason: 'manual_world_unavailable' };
    }
    const now = this.clock();
    if (!Number.isFinite(this.manualHoldDeadline) || now > this.manualHoldDeadline) {
      this.releaseManual();
      return { status: 'expired', reason: 'manual_hold_expired' };
    }
    if (this.manualLeaseToken) {
      const coordinator = getBedrockSkillCoordinator(world, { clock: this.clock });
      const renewed = coordinator.heartbeatActionLease('manual_control', this.manualLeaseToken, 1500);
      if (renewed.status !== 'renewed') {
        this.releaseManual();
        return { status: 'rejected', reason: renewed.reason ?? 'manual_action_lease_lost' };
      }
    }
    // A heartbeat renews the existing held intent; it does not enqueue a
    // second movement action or reset the physics/input history.
    this.manualHoldDeadline = now + 1100;
    return { status: 'accepted', reason: 'manual_hold_refreshed' };
  }

  runVerifiedStep(world, target, ticks = 8, options = {}) {
    if (this.capability(world) !== 'ready')
      return { status: 'rejected', reason: 'movement_unavailable' };
    if (!this.preflightTerrain(world) || !finite3(target) ||
        !Number.isInteger(ticks) || ticks < 1 || ticks > 20)
      return { status: 'rejected', reason: 'movement_unavailable' };
    const dx = target.x - world.position.x;
    const dy = target.y - world.position.y;
    const dz = target.z - world.position.z;
    const horizontalDistance = Math.hypot(dx, dz);
    if (horizontalDistance > 2.1 || Math.abs(dy) > 1.1) return { status:'rejected',reason:'waypoint_outside_single_step_bounds' };
    const climb = options?.climb === true, swim = options?.swim === true;
    if (options?.jump === true && dy < 0.5 && !swim && !climb) return {status:'rejected',reason:'jump_requires_verified_step_up'};
    if (options?.sprint === true && options?.jump === true && options?.sprintJump !== true)
      return {status:'rejected',reason:'sprint_jump_requires_verified_landing'};
    if (options?.sprint === true && (options?.routeVerified !== true || horizontalDistance > 1.5 || (Math.abs(dy) > 0.15 && !options?.jump)))
      return {status:'rejected',reason:'sprint_requires_verified_flat_route_segment'};
    const sourceCell={x:Math.floor(world.position.x),y:Math.floor(world.position.y-EYE_HEIGHT+0.01),z:Math.floor(world.position.z)};
    const targetCell={x:Math.floor(target.x),y:Math.floor(target.y-EYE_HEIGHT+0.01),z:Math.floor(target.z)};
    const movementCell=(x,y,z)=>typeof world.terrain?.movementCell==='function'?world.terrain.movementCell(world.dimension,x,y,z):null;
    const bodyKinds=cell=>[movementCell(cell.x,cell.y,cell.z),movementCell(cell.x,cell.y+1,cell.z)];
    if(climb||swim){
      if(options?.routeVerified!==true||typeof world.terrain?.movementCell!=='function')return {status:'rejected',reason:'verified_special_terrain_route_required'};
      const sourceKinds=bodyKinds(sourceCell),targetKinds=bodyKinds(targetCell),all=[...sourceKinds,...targetKinds];
      if(!all.every(kind=>typeof kind==='string')||all.includes('hazard'))return {status:'rejected',reason:'special_terrain_body_not_fully_observed'};
      const sourceClimb=sourceKinds.includes('climbable'),targetClimb=targetKinds.includes('climbable');
      const sourceWater=sourceKinds.includes('water'),targetWater=targetKinds.includes('water');
      if(climb&&(!sourceClimb&&!targetClimb||!all.every(kind=>['air','climbable'].includes(kind))))return {status:'rejected',reason:'climbable_route_not_verified'};
      if(swim&&(!sourceWater&&!targetWater||!all.every(kind=>['air','water'].includes(kind))))return {status:'rejected',reason:'water_route_not_verified'};
      for(const [ox,oz] of [[-1,-1],[-1,0],[-1,1],[0,-1],[0,1],[1,-1],[1,0],[1,1]])
       if(movementCell(targetCell.x+ox,targetCell.y,targetCell.z+oz)==='hazard')return {status:'rejected',reason:'special_route_adjacent_to_hazard'};
    }else if(typeof world.terrain?.tile==='function'){
      if(world.terrain.tile(world.dimension,targetCell.x,targetCell.y,targetCell.z)!=='walkable')return {status:'rejected',reason:'waypoint_not_verified_walkable'};
      for(const [ox,oz] of [[-1,-1],[-1,0],[-1,1],[0,-1],[0,1],[1,-1],[1,0],[1,1]])
       if(world.terrain.tile(world.dimension,targetCell.x+ox,targetCell.y,targetCell.z+oz)==='hazard')return {status:'rejected',reason:'waypoint_adjacent_to_hazard'};
    }
    const verticalOnly=(climb||swim)&&horizontalDistance<0.15;
    if(horizontalDistance<0.15&&Math.abs(dy)<0.15){this.releaseManual();return {status:'ok',reason:'target_reached'};}
    if(!verticalOnly&&horizontalDistance<0.15){this.releaseManual();return {status:'rejected',reason:'vertical_movement_mode_required'};}
    if(!verticalOnly){const yawDegrees=Math.atan2(-dx,dz)*180/Math.PI;if(this.state)this.state.yaw=fromWireYaw(yawDegrees);}
    const jump=options?.jump===true||(verticalOnly&&dy>0.15&&(swim||climb)),sprint=options?.sprint===true;
    const durationTicks=climb||swim?Math.min(ticks,8):sprint?Math.min(ticks,3):ticks;
    const vector=verticalOnly?{x:0,z:0}:{x:0,z:1},sneak=swim&&dy< -0.15;
    this.manualOverrideActive=false;this.setControls(vector,{jump,sprint,sneak});
    this.jumpPulseDeadline=(climb||swim)?null:jump?this.clock()+Math.max(50,Math.min(250,Number.isFinite(options.jumpPulseMs)?options.jumpPulseMs:150)):null;
    this.manualHoldActive=true;this.manualHoldDeadline=this.clock()+durationTicks*TICK_MS;
    this.lastMovementResult={status:'accepted',reason:climb?'verified_climb_step':swim?'verified_swim_step':
      jump&&sprint?'verified_sprint_jump_pulse':jump?'verified_navigation_jump_pulse':sprint?'verified_navigation_sprint_pulse':'verified_navigation_step'};
    return this.lastMovementResult;
  }

  observeRotation(yaw, pitch) {
    if (!this.state) return;
    if (Number.isFinite(yaw)) this.state.yaw = fromWireYaw(yaw);
    if (Number.isFinite(pitch)) this.state.pitch = fromWirePitch(pitch);
  }

  releaseManual() {
    if (this.manualLeaseToken && this.world?.skillCoordinator)
      this.world.skillCoordinator.releaseActionLease('manual_control',this.manualLeaseToken,'manual_control_released');
    this.manualLeaseToken = null;
    this.setControls();
    this.jumpPulseDeadline = null;
    this.manualHoldActive = false;
    this.manualOverrideActive = false;
    this.manualHoldDeadline = 0;
    this.lastMovementResult = { status: 'idle', reason: 'manual_control_released' };
  }

  stopPresence(reason = 'stopped') {
    this.releaseManual();
    const activeBlockBreak = this.blockExecutor?.snapshot?.()?.active === true;
    const sessionUsable = !!this.world && !this.world.closed && this.world.spawned === true;
    if (activeBlockBreak && sessionUsable && this.inputQueue.isRunning()) {
      this.blockExecutor?.abort?.(reason, { flush: true });
      this.stopAfterBlockAbort = true;
      this.stopAfterBlockAbortReason = reason;
      this.lastMovementResult = { status: 'stopping', reason,
        blockBreakAbort: 'awaiting_player_auth_input_tick' };
      return;
    }
    this.blockExecutor?.abort?.(reason, { flush: false });
    this.inputQueue.stop();
    this.started = false;
    this.stopAfterBlockAbort = false;
    this.stopAfterBlockAbortReason = null;
    this.lastMovementResult = { status: 'idle', reason };
  }

  queueBlockAction(world) {
    const action = this.blockExecutor?.next?.(world);
    if (action) this.inputQueue.queueBlockAction(action);
    return action;
  }

  tick(tick) {
    const world = this.world;
    if (!world || world.closed || !world.spawned || !finite3(world.position) ||
        ![1, 2].includes(world.movementAuthority) || !this.state || !this.physicsWorld) {
      const sessionUsable = !!world && !world.closed && world.spawned === true;
      if (this.blockExecutor?.snapshot?.()?.active) {
        this.blockExecutor.abort?.(sessionUsable ? 'movement_authority_unavailable' : 'world_unavailable',
          { flush: sessionUsable });
      }
      this.queueBlockAction(world);
      return this.idleFrame(world, tick);
    }
    const now = this.clock();
    // A missing correction is not a timeout: Bedrock normally sends
    // CorrectPlayerMovePrediction only when it disagrees with our prediction.
    // Keep manual input active and continue collision-checked simulation.
    // A verified step-up uses a short jump pulse; forward motion continues afterward.
    if (this.jumpPulseDeadline !== null && now >= this.jumpPulseDeadline) {
      this.controls = { ...this.controls, jump: false };
      this.jumpPulseDeadline = null;
    }
    if (this.manualHoldActive && now > this.manualHoldDeadline) this.releaseManual();
    const control = {
      forward: this.controls.z > 0.08,
      back: this.controls.z < -0.08,
      left: this.controls.x < -0.08,
      right: this.controls.x > 0.08,
      jump: this.controls.jump,
      sprint: this.controls.sprint && this.controls.z > 0.08 && !this.controls.sneak,
      sneak: this.controls.sneak
    };
    const raw = {
      x: this.controls.x === 0 ? 0 : -this.controls.x,
      z: this.controls.z === 0 ? 0 : this.controls.z
    };
    const magnitude = Math.hypot(raw.x, raw.z);
    const processed = magnitude > 1 ? { x: raw.x / magnitude, z: raw.z / magnitude } : { ...raw };
    if (control.sneak && !this.state.flying) {
      processed.x *= 0.3;
      processed.z *= 0.3;
    }
    const input = {
      control,
      rawMoveVector: raw,
      moveVector: processed,
      yaw: this.state.yaw,
      pitch: this.state.pitch,
      flying: !!this.state.flying,
      gliding: !!this.state.elytraFlying,
      sprinting: control.sprint,
      sneaking: control.sneak && !this.state.flying
    };
    const before = cloneState(this.state);
    this.physicsWorld.beginTick();
    this.applyInput(this.state, input);
    this.physics.simulatePlayer(this.state, this.physicsWorld);
    if (this.physicsWorld.unknown) {
      restoreState(this.state, before);
      this.lastMovementResult = { status: 'unavailable', reason: 'terrain_not_fully_observed' };
      this.blockExecutor?.abort?.('terrain_not_fully_observed');
      this.queueBlockAction(world);
      return this.idleFrame(world, tick);
    }
    const current = {
      control,
      sprinting: input.sprinting,
      sneaking: input.sneaking,
      swimming: !!this.state.isInWater,
      gliding: !!this.state.elytraFlying,
      flying: !!this.state.flying,
      jumped: !!this.state.jumped,
      onGround: !!this.state.onGround,
      collidedHorizontally: !!this.state.isCollidedHorizontally,
      collidedVertically: !!this.state.isCollidedVertically
    };
    const flags = buildFlags(this.previousInput, current);
    const yaw = wireYaw(this.state.yaw);
    const pitch = wirePitch(this.state.pitch);
    const velocity = this.state.vel;
    const position = feetToWire(this.state.pos);
    const frame = {
      position,
      yaw,
      pitch,
      head_yaw: yaw,
      delta: { x: velocity.x, y: velocity.y, z: velocity.z },
      move_vector: processed,
      raw_move_vector: raw,
      analogue_move_vector: raw,
      camera_orientation: viewDirection(this.state.yaw, this.state.pitch),
      interact_rotation: { x: pitch, z: yaw },
      input_data: flags,
      input_mode: 'touch',
      play_mode: 'normal',
      interaction_model: 'crosshair'
    };
    this.queueBlockAction(world);
    this.previousInput = current;
    this.history.push({ tick, input: this.captureInput(input), state: cloneState(this.state) });
    if (this.history.length > HISTORY_LIMIT) this.history.splice(0, this.history.length - HISTORY_LIMIT);
    this.lastMovementResult = this.unconfirmedMovement
      ? { status: 'awaiting_server_correction',
          reason: 'server_correction_only_if_prediction_differs' }
      : { status: 'simulating', reason: 'physics_tick' };
    return frame;
  }

  applyInput(state, input) {
    state.control = { ...input.control };
    state.yaw = input.yaw;
    state.pitch = input.pitch;
    state.flying = input.flying;
    state.moveVector = { ...input.moveVector };
    state.jumpQueued = false;
    state.elytraFlying = input.gliding;
  }

  captureInput(input) {
    return {
      control: { ...input.control },
      moveVector: { ...input.moveVector },
      rawMoveVector: { ...input.rawMoveVector },
      yaw: input.yaw,
      pitch: input.pitch,
      flying: input.flying,
      gliding: input.gliding,
      sprinting: input.sprinting,
      sneaking: input.sneaking
    };
  }

  idleFrame(world, tick) {
    const position = finite3(world?.position) ? { ...world.position } :
      this.lastServerPosition ?? { x: 0, y: 0, z: 0 };
    const yaw = Number.isFinite(world?.yaw) ? world.yaw : 0;
    const pitch = Number.isFinite(world?.pitch) ? world.pitch : 0;
    const yawRad = fromWireYaw(yaw);
    const pitchRad = fromWirePitch(pitch);
    return {
      position, yaw, pitch, head_yaw: yaw,
      delta: this.state?.vel ? { x: this.state.vel.x, y: this.state.vel.y, z: this.state.vel.z } : { x: 0, y: 0, z: 0 },
      move_vector: { x: 0, z: 0 }, raw_move_vector: { x: 0, z: 0 },
      analogue_move_vector: { x: 0, z: 0 },
      camera_orientation: viewDirection(yawRad, pitchRad),
      interact_rotation: { x: pitch, z: yaw },
      input_data: [], input_mode: 'touch', play_mode: 'normal', interaction_model: 'crosshair'
    };
  }

  observeServerPosition(position, observedAt = this.clock()) {
    if (!finite3(position)) return;
    const previous = this.lastServerPosition;
    const changed = finite3(previous) && Math.hypot(
      position.x - previous.x, position.y - previous.y, position.z - previous.z
    ) > 0.02;
    this.lastServerPosition = { ...position };
    this.lastServerPositionAt = observedAt;
    // An unchanged position echo is not evidence that a movement input
    // reached or moved the server-side player.
    if (changed) {
      this.unconfirmedMovement = false;
      this.nonNeutralFrames = 0;
      this.lastNonNeutralAt = null;
      this.lastPredictedAt = null;
      this.lastServerAckAt = observedAt;
      this.lastMovementResult = { status: 'server_position_observed',
        reason: 'authoritative_position_changed' };
    }
  }

  teleport(position, packet = {}) {
    if (!finite3(position)) return;
    this.releaseManual();
    const delta = { x: 0, y: 0, z: 0 };
    this.resetFromServer(position, Number.isFinite(packet.yaw) ? packet.yaw : this.world?.yaw,
      Number.isFinite(packet.pitch) ? packet.pitch : this.world?.pitch,
      packet.on_ground === true, delta);
    this.inputQueue.markTeleportHandled();
    this.unconfirmedMovement = false;
    this.nonNeutralFrames = 0;
    this.lastNonNeutralAt = null;
    this.lastPredictedAt = null;
    this.lastServerAckAt = this.clock();
    this.lastMovementResult = { status: 'reconciled', reason: 'server_teleport' };
  }

  correct(position, tick, packet = {}) {
    if (!finite3(position)) return;
    const tickValue = tick == null ? null : (typeof tick === 'bigint' ? tick :
      (Number.isInteger(Number(tick)) ? BigInt(tick) : null));
    const corrected = {
      pos: feetFromWire(position),
      vel: new Vec3(Number(packet.delta?.x) || 0, Number(packet.delta?.y) || 0, Number(packet.delta?.z) || 0),
      onGround: packet.on_ground === true
    };
    if (!this.state) this.resetFromServer(position, this.world?.yaw, this.world?.pitch,
      corrected.onGround, corrected.vel);
    let replayFailed = false;
    const index = tickValue == null ? -1 : this.history.findIndex(entry => entry.tick === tickValue);
    if (index >= 0) {
      Object.assign(this.history[index].state, {
        pos: corrected.pos.clone(), vel: corrected.vel.clone(), onGround: corrected.onGround
      });
      let state = cloneState(this.history[index].state);
      for (let i = index + 1; i < this.history.length; i++) {
        const entry = this.history[i];
        this.applyInput(state, entry.input);
        if (entry.input.knockback) state.vel = entry.input.knockback.clone();
        this.physicsWorld.beginTick();
        this.physics.simulatePlayer(state, this.physicsWorld);
        if (this.physicsWorld.unknown) {
          this.state = cloneState(this.history[index].state);
          this.history.splice(index + 1);
          this.lastMovementResult = { status: 'unavailable', reason: 'terrain_not_fully_observed' };
          replayFailed = true;
          break;
        }
        entry.state = cloneState(state);
      }
      if (!replayFailed) this.state = state;
    } else {
      this.state.pos = corrected.pos;
      this.state.vel = corrected.vel;
      this.state.onGround = corrected.onGround;
      this.history = [];
    }
    this.lastServerPosition = { ...position };
    this.lastServerPositionAt = this.clock();
    this.unconfirmedMovement = false;
    this.nonNeutralFrames = 0;
    this.lastNonNeutralAt = null;
    this.lastPredictedAt = null;
    this.lastServerAckAt = this.clock();
    this.corrections++;
    this.lastCorrection = { tick: tickValue == null ? null : String(tickValue), position: { ...position },
      velocity: { x: corrected.vel.x, y: corrected.vel.y, z: corrected.vel.z },
      onGround: corrected.onGround, replayed: index >= 0 ? this.history.length - index - 1 : 0 };
    if (!replayFailed) this.lastMovementResult = { status: 'reconciled', reason: 'server_prediction_correction' };
  }

  knockback(packet) {
    if (!packet?.velocity || !this.state) return;
    const velocity = packet.velocity;
    const targetTick = packet.tick != null ? BigInt(packet.tick) + 1n : null;
    const index = targetTick == null ? -1 : this.history.findIndex(entry => entry.tick === targetTick);
    const motion = new Vec3(velocity.x, velocity.y, velocity.z);
    if (index >= 0) {
      this.history[index].input.knockback = motion.clone();
      let state = cloneState(index > 0 ? this.history[index - 1].state : this.history[index].state);
      const start = index > 0 ? index : index + 1;
      if (index === 0) {
        state.vel = motion.clone();
        this.history[0].state.vel = motion.clone();
      }
      for (let i = start; i < this.history.length; i++) {
        const entry = this.history[i];
        this.applyInput(state, entry.input);
        if (entry.input.knockback) state.vel = entry.input.knockback.clone();
        this.physicsWorld.beginTick();
        this.physics.simulatePlayer(state, this.physicsWorld);
        if (this.physicsWorld.unknown) {
          this.state.vel = motion;
          this.lastMovementResult = { status: 'unavailable', reason: 'terrain_not_fully_observed' };
          return;
        }
        entry.state = cloneState(state);
      }
      this.state = state;
    } else {
      this.state.vel = motion;
    }
  }

  resetSession() {
    this.releaseManual();
    this.blockExecutor?.abort?.('session_reset', { flush: false });
    this.inputQueue.stop();
    this.stopAfterBlockAbort = false;
    this.stopAfterBlockAbortReason = null;
    this.started = false;
    this.world = null;
    this.state = null;
    this.history = [];
    this.previousInput = null;
    this.lastServerPosition = null;
    this.lastServerPositionAt = null;
    this.lastServerTick = null;
    this.unconfirmedMovement = false;
    this.nonNeutralFrames = 0;
    this.lastNonNeutralAt = null;
    this.lastPredictedAt = null;
    this.lastServerAckAt = null;
    this.physics = null;
    this.physicsWorld = null;
    this.collisionData = null;
  }

  stop(reason = 'stopped') {
    this.releaseManual();
    if (['session_closed', 'player_died', 'movement_authority_changed',
         'dimension_changed', 'world_closed'].includes(reason)) {
      this.blockExecutor?.abort?.(reason, { flush: false });
      this.inputQueue.stop();
      this.stopAfterBlockAbort = false;
      this.stopAfterBlockAbortReason = null;
      this.started = false;
    }
    this.lastMovementResult = { status: 'idle', reason };
  }

  snapshot() {
    const capability = this.capability();
    return {
      available: capability === 'ready',
      capability,
      presenceActive: this.started && this.inputQueue.isRunning(),
      presenceFrames: this.framesSent,
      unconfirmedMovement: this.unconfirmedMovement,
      nonNeutralFrames: this.nonNeutralFrames,
      lastNonNeutralAt: this.lastNonNeutralAt,
      lastPredictedAt: this.lastPredictedAt,
      predictionAgeMs: this.lastPredictedAt == null
        ? null : Math.max(0, this.clock() - this.lastPredictedAt),
      predictedPosition: this.state ? feetToWire(this.state.pos) : null,
      lastServerAckAt: this.lastServerAckAt,
      state: this.started ? 'running' : 'stopped',
      stopAfterBlockAbort: this.stopAfterBlockAbort,
      active: this.manualHoldActive,
      manualOverrideActive: this.manualOverrideActive,
      jumpPulseActive: this.jumpPulseDeadline !== null,
      framesSent: this.framesSent,
      corrections: this.corrections,
      lastCorrection: this.lastCorrection,
      lastInput: this.lastInput,
      lastMovementResult: this.lastMovementResult,
      lastError: this.lastError,
      physics: this.collisionData ? { blocks: this.collisionData.blockCount, states: this.collisionData.stateCount } : null,
      terrain: this.physicsWorld ? {
        unknown: this.physicsWorld.unknown,
        queries: this.physicsWorld.queries,
        unknownCells: this.physicsWorld.unknownCells.slice(0, 8)
      } : null
    };
  }
}

module.exports = { BedrockMovementController };
