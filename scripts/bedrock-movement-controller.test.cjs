'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = path.basename(__dirname) === 'scripts' ? path.resolve(__dirname, '..') : __dirname;
const { Vec3 } = require(path.join(root, 'vendor/bedboo-physics/lib/vec3'));
const { Physics, PlayerState } = require(path.join(root, 'vendor/bedboo-physics/lib/physics'));
const { buildBedrockCollisionData } = require('./bedrock-collision-data.cjs');
const { BedrockMovementController } = require('./bedrock-movement-controller.cjs');

function fixture() {
  const blocks = [
    { id: 0, name: 'air', minStateId: 0, maxStateId: 0, friction: 0.6, boundingBox: 'empty' },
    { id: 1, name: 'stone', minStateId: 1, maxStateId: 1, friction: 0.6, boundingBox: 'block' }
  ];
  const states = [
    { name: 'air', hash: 100, states: {} },
    { name: 'stone', hash: 101, states: {} }
  ];
  const collision = {
    blocks: { air: 0, stone: 1 },
    shapes: { '0': [], '1': [[0, 0, 0, 1, 1, 1]] }
  };
  return buildBedrockCollisionData({ blocks, states, collision }, 2);
}

function blockAt(profile, x, y, z) {
  return {
    name: profile.name, type: profile.id, friction: profile.friction,
    boundingBox: profile.boundingBox, shapes: profile.shapes, metadata: 0,
    isWaterlogged: false, _properties: {}, getProperties: () => ({}),
    position: new Vec3(x, y, z)
  };
}

test('movement snapshot exposes the recorded physics initialization error', () => {
  const controller = new BedrockMovementController({ queue() {} });
  controller.lastError = 'collision data fixture failed';
  assert.equal(controller.snapshot().lastError, 'collision data fixture failed');
  controller.stop();
});

test('collision registry maps hashed Bedrock states to exact collision boxes', () => {
  const data = fixture();
  assert.equal(data.stateCount, 2);
  assert.equal(data.blockCount, 2);
  assert.equal(data.profilesByHash.get(100).name, 'air');
  assert.deepEqual(data.profilesByHash.get(100).shapes, []);
  assert.deepEqual(data.profilesByHash.get(101).shapes, [[0, 0, 0, 1, 1, 1]]);
  assert.equal(data.registry.blocksByName.stone.id, 1);
  assert.equal(data.profilesByStateId.get(0).name, 'air');
  assert.equal(data.profilesByStateId.get(1).name, 'stone');
});

test('Bedrock physics engine applies directional movement and gravity against loaded terrain', () => {
  const data = fixture();
  const world = {
    getBlock(pos) {
      const x = Math.floor(pos.x), y = Math.floor(pos.y), z = Math.floor(pos.z);
      return y < 0 ? blockAt(data.profilesByHash.get(101), x, y, z)
        : blockAt(data.profilesByHash.get(100), x, y, z);
    }
  };
  const entity = {
    position: new Vec3(0, 0, 0), velocity: new Vec3(0, 0, 0), onGround: true,
    isInWater: false, isInLava: false, isInWeb: false,
    isCollidedHorizontally: false, isCollidedVertically: false, elytraFlying: false,
    attributes: {}, effects: {}, yaw: 0, pitch: 0
  };
  const bot = { registry: data.registry, entity, jumpTicks: 0, jumpQueued: false,
    fireworkRocketDuration: 0, inventory: { slots: [] }, abilities: {},
    _bedrock: { physics: { isFlying: () => false } } };
  const state = new PlayerState(bot, { forward: true, back: false, left: false, right: false,
    jump: false, sprint: false, sneak: false });
  state.moveVector = { x: 0, z: 1 };
  const physics = Physics(data.registry, world);
  physics.simulatePlayer(state, world);
  assert.ok(state.pos.z < 0, 'forward input should move in the player facing direction');
  assert.ok(Number.isFinite(state.vel.y));
});

function movementWorld() {
  const data = fixture();
  const terrain = {
    dimension: 0,
    registry: new Map([[100, { name: 'minecraft:air' }], [101, { name: 'minecraft:stone' }]]),
    unknown: false,
    blockId(dimension, x, y, z) {
      if (this.unknown) return null;
      return y < 0 ? 101 : 100;
    }
  };
  const client = { packets: [], queue(name, packet) { this.packets.push({ name, packet }); } };
  const timers = { setInterval(fn) { this.fn = fn; return { unref() {} }; }, clearInterval() {} };
  const controller = new BedrockMovementController(client, { terrain, collisionData: data, timers });
  const world = {
    closed: false, spawned: true, position: { x: 0, y: 1.62, z: 0 }, yaw: 0, pitch: 0,
    self: { runtimeId: 1 }, movementAuthority: 1, serverTick: 100n,
    serverTickObservedAt: Date.now(), dimension: 0, blockNetworkIdsAreHashes: true, terrain,
    receivedChunks: new Map([['0:0', true]])
  };
  return { data, terrain, client, controller, world };
}

test('manual hold heartbeat renews the controller deadline and shared action lease', () => {
  const { controller, world } = movementWorld();
  let now = 1000;
  controller.clock = () => now;
  assert.equal(controller.startPresence(world), true);
  assert.equal(controller.runManualHold(world, { mode: 'forward', ticks: 8 }).status, 'accepted');
  const originalDeadline = controller.manualHoldDeadline;
  const leaseBefore = world.skillCoordinator.snapshot().lease.expiresAt;
  now = 2050;
  const refreshed = controller.refreshManualHold(world);
  assert.equal(refreshed.status, 'accepted');
  assert.ok(controller.manualHoldDeadline > originalDeadline);
  assert.ok(world.skillCoordinator.snapshot().lease.expiresAt > leaseBefore);
  now = 2101;
  const frame = controller.tick(101n);
  assert.ok(frame.input_data.includes('up'), 'held input survives beyond its original 1.1-second deadline');
  assert.equal(controller.manualHoldActive, true);
  controller.stop('session_closed');
});

test('manual movement survives a 60-second held session with repeated direction changes', () => {
  const { controller, world } = movementWorld();
  let now = 1000;
  controller.clock = () => now;
  assert.equal(controller.startPresence(world), true);
  const directions = [
    { x: 0, y: 1 }, { x: 1, y: 0 }, { x: 0, y: -1 }, { x: -1, y: 0 }
  ];
  let directionChanges = 0;
  let lastDirection = -1;
  let lastFrame = null;
  for (let step = 0; step < 1200; step++) {
    if (step % 50 === 0) {
      const directionIndex = (step / 50) % directions.length;
      assert.equal(controller.runManualHold(world, {
        mode: 'vector', vector: directions[directionIndex], ticks: 8
      }).status, 'accepted');
      if (lastDirection !== -1 && directionIndex !== lastDirection) directionChanges++;
      lastDirection = directionIndex;
    }
    if (step % 8 === 0 && step !== 0) {
      assert.equal(controller.refreshManualHold(world).status, 'accepted');
    }
    lastFrame = controller.tick(BigInt(101 + step));
    assert.equal(controller.manualHoldActive, true, 'manual hold must remain active during the session');
    now += 50;
  }
  assert.equal(directionChanges, 23, 'the test must exercise more than 20 direction changes');
  assert.ok(lastFrame && Math.hypot(lastFrame.raw_move_vector.x, lastFrame.raw_move_vector.z) > 0.9);
  controller.releaseManual();
  const stopped = controller.tick(2000n);
  assert.equal(controller.manualHoldActive, false);
  assert.deepEqual(stopped.move_vector, { x: 0, z: 0 });
  controller.stop('session_closed');
});

test('movement controller sends physics-backed forward input on the server tick stream', () => {
  const { controller, world } = movementWorld();
  assert.equal(controller.startPresence(world), true);
  assert.equal(controller.capability(world), 'ready');
  assert.equal(controller.runManualHold(world, { mode: 'forward', ticks: 8 }).status, 'accepted');
  const frame = controller.tick(101n);
  assert.ok(frame.input_data.includes('up'));
  assert.ok(frame.position.z > world.position.z);
  assert.ok(Number.isFinite(frame.delta.z));
  controller.releaseManual();
  const stopped = controller.tick(102n);
  assert.equal(stopped.input_data.includes('up'), false);
  assert.deepEqual(stopped.move_vector, { x: 0, z: 0 });
  controller.stop('session_closed');
});

test('analog diagonal movement combines jump and sprint flags and supports sneak', () => {
  const { controller, world } = movementWorld();
  controller.startPresence(world);
  assert.equal(controller.runManualHold(world, {
    mode: 'vector', vector: { x: 0.6, y: 0.8 }, jump: true, sprint: true, ticks: 8
  }).status, 'accepted');
  const moving = controller.tick(101n);
  assert.ok(moving.input_data.includes('up'));
  assert.ok(moving.input_data.includes('right'));
  assert.ok(moving.input_data.includes('jumping'));
  assert.ok(moving.input_data.includes('sprinting'));
  assert.ok(Math.hypot(moving.move_vector.x, moving.move_vector.z) <= 1.001);
  assert.equal(controller.runManualHold(world, {
    mode: 'sneak', vector: { x: 0, y: 0 }, sneak: true, ticks: 8
  }).status, 'accepted');
  const sneaking = controller.tick(102n);
  assert.ok(sneaking.input_data.includes('sneaking'));
  controller.stop('session_closed');
});

test('verified step-up sends a short jump pulse while forward movement continues',()=>{
 const {controller,world}=movementWorld();let now=1000;controller.clock=()=>now;
 assert.equal(controller.startPresence(world),true);
 assert.equal(controller.runVerifiedStep(world,{x:1.5,y:2.62,z:0.5},8,{jump:true,jumpPulseMs:100}).status,'accepted');
 const jumping=controller.tick(101n);assert.ok(jumping.input_data.includes('up'));assert.ok(jumping.input_data.includes('jumping'));
 now+=120;const continuing=controller.tick(102n);assert.ok(continuing.input_data.includes('up'));
 assert.equal(continuing.input_data.includes('jumping'),false);assert.equal(controller.snapshot().jumpPulseActive,false);
 controller.stop('test_cleanup');
});

test('movement controller applies horizontal and vertical camera look controls', () => {
  const { controller, world } = movementWorld();
  controller.startPresence(world);
  assert.equal(controller.runManualHold(world, { mode: 'turn_left', ticks: 8 }).status, 'accepted');
  const turned = controller.tick(101n);
  assert.ok(turned.yaw > 0);
  assert.equal(controller.runManualHold(world, { mode: 'look_up', ticks: 8 }).status, 'accepted');
  const looked = controller.tick(102n);
  assert.ok(looked.pitch < 0);
  controller.stop('session_closed');
});

test('movement controller refuses to predict through an unknown terrain cell', () => {
  const { controller, world, terrain } = movementWorld();
  assert.equal(controller.startPresence(world), true);
  assert.equal(controller.runManualHold(world, { mode: 'forward', ticks: 8 }).status, 'accepted');
  terrain.unknown = true;
  const frame = controller.tick(101n);
  assert.equal(controller.snapshot().terrain.unknown, true);
  assert.deepEqual(frame.move_vector, { x: 0, z: 0 });
  assert.equal(controller.lastMovementResult.reason, 'terrain_not_fully_observed');
  const missing = controller.snapshot().terrain.unknownCells[0];
  assert.equal(missing.reason, 'block_not_observed');
  assert.ok(Number.isInteger(missing.x) && Number.isInteger(missing.y) && Number.isInteger(missing.z));
  terrain.unknown = false;
  assert.equal(controller.runManualHold(world, { mode: 'forward', ticks: 8 }).status, 'accepted');
  controller.stop('session_closed');
});


test('movement controller supports numeric runtime-state palettes as well as hashed IDs', () => {
  const data = fixture();
  const terrain = {
    dimension: 0,
    registry: new Map([[0, { name: 'minecraft:air' }], [1, { name: 'minecraft:stone' }]]),
    blockId(dimension, x, y) { return y < 0 ? 1 : 0; }
  };
  const client = { packets: [], queue(name, packet) { this.packets.push({ name, packet }); } };
  const timers = { setInterval() { return { unref() {} }; }, clearInterval() {} };
  const controller = new BedrockMovementController(client, { terrain, collisionData: data, timers });
  const world = {
    closed: false, spawned: true, position: { x: 0, y: 1.62, z: 0 }, yaw: 0, pitch: 0,
    self: { runtimeId: 1 }, movementAuthority: 1, serverTick: 100n,
    serverTickObservedAt: Date.now(), dimension: 0, blockNetworkIdsAreHashes: false,
    terrain, receivedChunks: new Map([['0:0', true]])
  };
  assert.equal(controller.startPresence(world), true);
  assert.equal(controller.physicsWorld.hashedIds, false);
  assert.equal(controller.runManualHold(world, { mode: 'forward', ticks: 8 }).status, 'accepted');
  const frame = controller.tick(101n);
  assert.ok(frame.position.z > world.position.z);
  controller.stop('session_closed');
});


test('manual prediction continues past seven seconds without a positive correction packet', () => {
  const { controller, world } = movementWorld();
  assert.equal(controller.startPresence(world), true);
  controller.unconfirmedMovement = true;
  controller.nonNeutralFrames = 20;
  controller.lastNonNeutralAt = Date.now() - 8001;
  assert.equal(controller.capability(world), 'ready');
  assert.equal(controller.runManualHold(world, { mode: 'forward', ticks: 8 }).status, 'accepted');
  const frame = controller.tick(101n);
  assert.ok(frame.input_data.includes('up'));
  assert.equal(controller.manualHoldActive, true);
  assert.equal(controller.lastMovementResult.status, 'awaiting_server_correction');
  controller.stop('session_closed');
});

test('terrain preflight follows the predicted position instead of a stale server spawn position', () => {
  const { controller, world, terrain } = movementWorld();
  const queried = [];
  const original = terrain.blockId.bind(terrain);
  terrain.blockId = (dimension, x, y, z) => {
    queried.push({ x, y, z });
    return original(dimension, x, y, z);
  };
  assert.equal(controller.startPresence(world), true);
  queried.length = 0;
  controller.state.pos.x = 48.25;
  assert.equal(controller.preflightTerrain(world), true);
  assert.ok(queried.length > 0);
  assert.ok(queried.every(cell => cell.x >= 47 && cell.x <= 49));
  controller.stop('session_closed');
});

test('server correction replaces the predicted state and records reconciliation', () => {
  const { controller, world } = movementWorld();
  controller.startPresence(world);
  controller.runManualHold(world, { mode: 'forward', ticks: 8 });
  controller.tick(101n);
  controller.correct({ x: 0, y: 1.62, z: -0.2 }, 101n,
    { delta: { x: 0, y: 0, z: -0.1 }, on_ground: true });
  assert.equal(controller.corrections, 1);
  assert.equal(controller.lastCorrection.tick, '101');
  assert.ok(Math.abs(controller.state.pos.z - (-0.2)) < 1e-6);
  controller.stop('session_closed');
});


test('movement readiness refreshes stale unknown terrain after the missing block arrives', () => {
  const { controller, world, terrain } = movementWorld();
  assert.equal(controller.startPresence(world), true);
  terrain.unknown = true;
  const blocked = controller.tick(101n);
  assert.deepEqual(blocked.move_vector, { x: 0, z: 0 });
  assert.equal(controller.capability(world), 'unavailable');
  terrain.unknown = false;
  assert.equal(controller.capability(world), 'ready');
  assert.equal(controller.runManualHold(world, { mode: 'forward', ticks: 8 }).status, 'accepted');
  const resumed = controller.tick(102n);
  assert.ok(resumed.input_data.includes('up'));
  assert.ok(resumed.position.z > world.position.z);
  controller.stop('session_closed');
});


test('manual input is emitted by the live tick queue and release emits a neutral frame', () => {
  const { controller, world, client } = movementWorld();
  assert.equal(controller.startPresence(world), true);
  assert.equal(controller.runManualHold(world, { mode: 'forward', ticks: 8 }).status, 'accepted');

  const anchor = world.serverTickObservedAt;
  assert.equal(controller.inputQueue.pump(anchor + 50), 1);
  const moving = client.packets.at(-1);
  assert.equal(moving.name, 'player_auth_input');
  assert.ok(moving.packet.input_data.includes('up'));
  assert.ok(Math.hypot(moving.packet.move_vector.x, moving.packet.move_vector.z) > 0.01);

  controller.releaseManual();
  assert.equal(controller.inputQueue.pump(anchor + 100), 1);
  const stopped = client.packets.at(-1);
  assert.equal(stopped.name, 'player_auth_input');
  assert.deepEqual(stopped.packet.move_vector, { x: 0, z: 0 });
  assert.equal(stopped.packet.input_data.includes('up'), false);
  controller.stop('session_closed');
});


test('verified automated sprint emits a short sprint input pulse then returns to neutral movement', () => {
  const { controller, world } = movementWorld();
  let now = 1000;
  controller.clock = () => now;
  assert.equal(controller.startPresence(world), true);
  assert.equal(controller.runVerifiedStep(world,
    { x: 1.0, y: 1.62, z: 0.5 }, 8, { sprint: true, routeVerified: true }).status, 'accepted');
  const sprinting = controller.tick(101n);
  assert.ok(sprinting.input_data.includes('up'));
  assert.ok(sprinting.input_data.includes('sprinting'));
  now += 200;
  const released = controller.tick(102n);
  assert.equal(released.input_data.includes('sprinting'), false);
  assert.equal(released.input_data.includes('up'), false);
  assert.deepEqual(released.move_vector, { x: 0, z: 0 });
  controller.stop('session_closed');
});


test('Level 2 movement rejects distant waypoints and unverified sprint authorization', () => {
  const { controller, world } = movementWorld();
  assert.equal(controller.startPresence(world), true);
  assert.equal(controller.runVerifiedStep(world,{x:4.5,y:1.62,z:0.5},8).reason,'waypoint_outside_single_step_bounds');
  assert.equal(controller.runVerifiedStep(world,{x:1.5,y:1.62,z:0.5},8,{sprint:true}).reason,'sprint_requires_verified_flat_route_segment');
  assert.equal(controller.runVerifiedStep(world,{x:1.5,y:2.62,z:0.5},8,{jump:true,sprint:true,routeVerified:true}).reason,'sprint_jump_requires_verified_landing');
  controller.stop('test_cleanup');
});

test('manual movement ownership is reported and cleared on release', () => {
  const { controller, world } = movementWorld();
  assert.equal(controller.startPresence(world), true);
  assert.equal(controller.runManualHold(world,{mode:'forward',ticks:8}).status,'accepted');
  assert.equal(controller.snapshot().manualOverrideActive,true);
  controller.releaseManual();
  assert.equal(controller.snapshot().manualOverrideActive,false);
  controller.stop('test_cleanup');
});


test('manual movement acquires and releases the highest-priority shared skill lease', () => {
  const { controller, world } = movementWorld();
  assert.equal(controller.startPresence(world), true);
  assert.equal(controller.runManualHold(world,{mode:'forward',ticks:8}).status,'accepted');
  const coordinator=world.skillCoordinator;
  assert.ok(coordinator);
  assert.equal(coordinator.snapshot().lease.owner,'manual_control');
  assert.ok(coordinator.readEvents({types:['manual.input']}).length>0);
  controller.releaseManual();
  assert.equal(coordinator.snapshot().lease,null);
  assert.ok(coordinator.readEvents({types:['action.released']}).length>0);
  controller.stop('test_cleanup');
});

test('look-only manual controls do not retain a gameplay movement lease', () => {
  const { controller, world } = movementWorld();
  assert.equal(controller.startPresence(world), true);
  assert.equal(controller.runManualHold(world,{mode:'turn_left'}).status,'accepted');
  assert.equal(world.skillCoordinator.snapshot().lease,null);
  controller.stop('test_cleanup');
});

test('verified sprint-jump is accepted and emits both Bedrock input flags',()=>{
 const {controller,world}=movementWorld();
 assert.equal(controller.startPresence(world),true);
 const result=controller.runVerifiedStep(world,{x:1,y:2.62,z:0.5},8,{jump:true,sprint:true,sprintJump:true,routeVerified:true});
 assert.equal(result.status,'accepted');assert.equal(result.reason,'verified_sprint_jump_pulse');
 assert.equal(controller.controls.jump,true);assert.equal(controller.controls.sprint,true);
 const frame=controller.tick(101n);
 assert.ok(frame.input_data.includes('jumping'));assert.ok(frame.input_data.includes('sprinting'));
 controller.stop('test_cleanup');
});

test('Bedrock liquid physics predicts swim-up and swim-down from their input controls',()=>{
 const blocks=[
  {id:0,name:'air',minStateId:0,maxStateId:0,friction:0.6,boundingBox:'empty'},
  {id:1,name:'stone',minStateId:1,maxStateId:1,friction:0.6,boundingBox:'block'},
  {id:2,name:'water',minStateId:2,maxStateId:2,friction:0.8,boundingBox:'empty'}
 ];
 const states=[
  {name:'air',hash:100,states:{}},
  {name:'stone',hash:101,states:{}},
  {name:'water',hash:102,states:{liquid_depth:0}}
 ];
 const collision={blocks:{air:0,stone:1,water:2},shapes:{
  '0':[],'1':[[0,0,0,1,1,1]],'2':[]
 }};
 const data=buildBedrockCollisionData({blocks,states,collision},3);
 const water=blockAt(data.profilesByHash.get(102),0,0,0);
 const air=blockAt(data.profilesByHash.get(100),0,0,0);
 const world={getBlock(pos){
  const x=Math.floor(pos.x),y=Math.floor(pos.y),z=Math.floor(pos.z);
  return y>=-2&&y<=3?{...water,position:new Vec3(x,y,z)}:
   {...air,position:new Vec3(x,y,z)};
 }};
 const simulate=(control)=>{
  const entity={position:new Vec3(0,0.5,0),velocity:new Vec3(0,0,0),onGround:false,
   isInWater:true,isInLava:false,isInWeb:false,isCollidedHorizontally:false,
   isCollidedVertically:false,elytraFlying:false,attributes:{},effects:{},yaw:0,pitch:0};
  const bot={registry:data.registry,entity,jumpTicks:0,jumpQueued:false,
   fireworkRocketDuration:0,inventory:{slots:[]},abilities:{},
   _bedrock:{physics:{isFlying:()=>false}}};
  const state=new PlayerState(bot,{forward:false,back:false,left:false,right:false,
   jump:control.jump===true,sprint:false,sneak:control.sneak===true});
  state.moveVector={x:0,z:0};
  const physics=Physics(data.registry,world);
  for(let i=0;i<8;i++)physics.simulatePlayer(state,world);
  return state.pos.y;
 };
 const start=0.5,up=simulate({jump:true}),neutral=simulate({}),down=simulate({sneak:true});
 assert.ok(up>start,'jump input should raise a submerged player');
 assert.ok(neutral<=start,'neutral submerged motion should not be mistaken for an active swim-down command');
 assert.ok(down<neutral,'sneak/swim-down input should sink faster than neutral submerged motion');
});

test('verified vertical ladder movement holds jump without forward input',()=>{
 const {controller,world,terrain}=movementWorld();
 terrain.movementCell=(_d,x,y,z)=>x===0&&z===0&&(y===0||y===1)?'climbable':y<0?'solid':'air';
 assert.equal(controller.startPresence(world),true);
 const result=controller.runVerifiedStep(world,{x:0,y:2.62,z:0},6,{climb:true,routeVerified:true});
 assert.equal(result.status,'accepted');assert.equal(result.reason,'verified_climb_step');
 assert.deepEqual(controller.controls,{x:0,z:0,jump:true,sprint:false,sneak:false});
 controller.stop('test_cleanup');
});

test('verified ladder descent emits neutral controls while remaining on observed climbables',()=>{
 const {controller,world,terrain}=movementWorld();
 terrain.movementCell=(_d,x,y,z)=>x===0&&z===0&&(y===-1||y===0||y===1)?'climbable':y<0?'solid':'air';
 assert.equal(controller.startPresence(world),true);
 const result=controller.runVerifiedStep(world,{x:0,y:0.62,z:0},6,{climb:true,routeVerified:true});
 assert.equal(result.status,'accepted');assert.equal(result.reason,'verified_climb_step');
 assert.deepEqual(controller.controls,{x:0,z:0,jump:false,sprint:false,sneak:false});
 controller.stop('test_cleanup');
});

test('verified swimming descent emits swim-down input only for observed water',()=>{
 const {controller,world,terrain}=movementWorld();
 terrain.movementCell=(_d,x,y,z)=>x===0&&z===0&&(y===-1||y===0||y===1)?'water':y<0?'solid':'air';
 assert.equal(controller.startPresence(world),true);
 const result=controller.runVerifiedStep(world,{x:0,y:0.62,z:0},6,{swim:true,routeVerified:true});
 assert.equal(result.status,'accepted');assert.equal(result.reason,'verified_swim_step');
 assert.deepEqual(controller.controls,{x:0,z:0,jump:false,sprint:false,sneak:true});
 const frame=controller.tick(101n);
 assert.ok(frame.input_data.includes('sneaking'));
 assert.equal(frame.input_data.includes('jumping'),false);
 controller.stop('test_cleanup');
});

test('verified swimming step requires observed water and retains the shared movement stream',()=>{
 const {controller,world,terrain}=movementWorld();
 terrain.movementCell=(_d,x,y,z)=>y===0&&(x===0||x===1)?'water':y===1&&(x===0||x===1)?'air':y<0?'solid':'air';
 assert.equal(controller.startPresence(world),true);
 const result=controller.runVerifiedStep(world,{x:1,y:1.62,z:0},6,{swim:true,routeVerified:true});
 assert.equal(result.status,'accepted');assert.equal(result.reason,'verified_swim_step');
 assert.deepEqual(controller.controls,{x:0,z:1,jump:false,sprint:false,sneak:false});
 controller.stop('test_cleanup');
});


