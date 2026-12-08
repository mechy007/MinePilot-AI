'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  BedrockMissionCoordinator,
  BedrockVerifiedBlueprintBuilder
} = require('./bedrock-mission-coordinator.cjs');

function makeWorld(overrides = {}) {
  let now = 100000;
  const placement = {
    pending: null,
    last: { status: 'idle', reason: 'none' },
    start(requestId, supportPosition, face, confirmed, itemName) {
      if (confirmed !== true || face !== 1 || itemName !== 'minecraft:oak_planks')
        return { status: 'rejected', reason: 'invalid_test_placement' };
      this.pending = { requestId };
      this.last = { status: 'awaiting_server_confirmation', requestId };
      return { status: 'accepted', requestId };
    },
    cancel(reason) {
      this.pending = null;
      this.last = { status: 'rejected', reason };
      return true;
    },
    snapshot() { return { pending: this.pending, last: this.last }; }
  };
  const slots = Array.from({ length: 36 }, (_, slot) => ({
    slot, empty: true, networkId: 0, count: 0, itemName: null,
    fresh: true, hasStackId: true, stackId: 0, blockRuntimeId: 0
  }));
  slots[0] = {
    slot: 0, empty: false, networkId: 5, count: 32, itemName: 'minecraft:oak_planks',
    fresh: true, hasStackId: true, stackId: 20, blockRuntimeId: 9001
  };
  const inventory = {
    known: true, fresh: true, fullSnapshotFresh: true, registryKnown: true,
    unresolvedItemCount: 0, container: { container_id: 'hotbar_and_inventory' },
    windowId: 0, slotCount: 36, generation: 1, revision: 4,
    items: slots
  };
  const terrain = {
    observationAge: () => 100,
    blockName(_dimension, _x, y) { return y > 64 ? 'minecraft:air' : 'minecraft:stone'; },
    kind(_dimension, _x, y) { return y > 64 ? 'walkable' : 'solid'; }
  };
  const world = {
    clock: () => now,
    setClock(value) { now = value; },
    closed: false, spawned: true, dimension: 0,
    position: { x: 10.5, y: 65.62, z: 10.5 },
    positionUsable: () => true,
    lastServerPositionAt: now,
    movement: { capability: () => 'ready', snapshot: () => ({ active: false, manualOverrideActive: false }) },
    movementAuthority: 1,
    playerGameMode: 'survival',
    itemStackNetManager: true,
    selectedHotbarSlot: 0,
    lastEquipmentSlot: 0,
    lastEquipmentNetworkId: 5,
    lastEquipmentAt: now,
    terrain,
    inventoryLedger: {
      playerInventory: () => ({ ...inventory }),
      containerSnapshot: () => ({ known: true, fresh: true, fullSnapshotFresh: true,
        unresolvedItemCount: 0, slots }),
      snapshot: () => ({ generation: 1, player: inventory })
    },
    lifeSenses: { snapshot: () => ({ nearbyEntities: [] }) },
    gameplayWorld: () => ({ safetyHold: false }),
    respawnRecovery: { state: 'alive' },
    gameplayAgent: {
      active: false,
      snapshot() { return { active: this.active, goal: this.goal, reason: this.reason, serverVerifiedSteps: 0 }; },
      readiness: () => null,
      start(_world, options) {
        this.active = true;
        this.goal = options.goal;
        this.reason = 'agent_started';
        this.options = options;
        return { status: 'accepted', reason: 'agent_started' };
      },
      stop(reason) { this.active = false; this.reason = reason; }
    },
    autonomy: { snapshot: () => ({ active: false }) },
    layerTwo: {
      knownPlayers: () => ['FriendOne'],
      preview: () => ({ status: 'idle', goal: null }),
      follow(name) { return name === 'FriendOne' ? { status: 'accepted' } : { status: 'rejected' }; }
    },
    layerThree: { preview: () => ({ status: 'idle', itemName: null }) },
    intelligence: { snapshot: () => ({}) },
    skillCoordinator: null,
    runtimeExtensions: null,
    survivalPlacement: placement
  };
  return Object.assign(world, overrides);
}

test('Guardian mission requires an exact currently visible player and uses existing Bedrock agent', () => {
  const world = makeWorld();
  const coordinator = new BedrockMissionCoordinator({ clock: world.clock });
  const missing = coordinator.preview(world, 'guardian_escort', { playerName: 'NotVisible' });
  assert.equal(missing.status, 'blocked');
  assert.equal(missing.reason, 'guardian_target_must_be_visible_in_current_world');

  const preview = coordinator.preview(world, 'guardian_escort', { playerName: 'FriendOne' });
  assert.equal(preview.status, 'ready');
  assert.equal(preview.previewOnly, true);
  assert.equal(preview.dispatchAllowed, false);
  assert.equal(world.gameplayAgent.active, false);

  const started = coordinator.start(world, 'guardian_escort', {
    confirmed: true, playerName: 'FriendOne'
  });
  assert.equal(started.status, 'accepted');
  assert.equal(world.gameplayAgent.goal, 'follow');
  assert.equal(world.gameplayAgent.options.playerName, 'FriendOne');
  assert.equal(coordinator.snapshot().active.owner, 'gameplay_agent');
});

test('mission preflight fails closed for stale position, manual control and safety hold', () => {
  const world = makeWorld();
  const coordinator = new BedrockMissionCoordinator({ clock: world.clock });
  world.positionUsable = () => false;
  assert.equal(coordinator.preview(world, 'safe_exploration').reason, 'fresh_server_position_required');

  world.positionUsable = () => true;
  world.manualInputState = { active: true };
  assert.equal(coordinator.start(world, 'safe_exploration', { confirmed: true }).reason,
    'manual_control_has_priority');

  world.manualInputState = { active: false };
  world.gameplayWorld = () => ({ safetyHold: true });
  assert.equal(coordinator.start(world, 'safe_exploration', { confirmed: true }).reason,
    'survival_safety_hold');
  assert.equal(world.gameplayAgent.active, false);
});

test('safe exploration starts the existing verified Bedrock gameplay agent only after confirmation', () => {
  const world = makeWorld();
  const coordinator = new BedrockMissionCoordinator({ clock: world.clock });
  assert.equal(coordinator.start(world, 'safe_exploration').reason, 'confirmation_required');
  const started = coordinator.start(world, 'safe_exploration', { confirmed: true });
  assert.equal(started.status, 'accepted');
  assert.equal(world.gameplayAgent.goal, 'explore');
  assert.equal(started.serverVerified, false);
  assert.equal(coordinator.snapshot().last.serverVerified, false);
});

test('Builder preflight requires fresh resolved inventory, a held full-block stack and known terrain', () => {
  const world = makeWorld();
  const builder = new BedrockVerifiedBlueprintBuilder({ clock: world.clock });
  const plan = builder.plan(world);
  assert.equal(plan.status, 'ready');
  assert.equal(plan.executable, true);
  assert.equal(plan.blueprint, 'shelter_perimeter_walls_3x3_two_high');
  assert.equal(plan.steps.length, 14);
  assert.equal(plan.requiredBlocks, 14);
  assert.equal(plan.material, 'minecraft:oak_planks');
  assert.equal(plan.description.includes('no roof'), true);

  world.lastEquipmentSlot = 1;
  assert.equal(builder.plan(world).reason, 'fresh_server_confirmed_held_block_required');

  world.lastEquipmentSlot = 0;
  world.inventoryLedger.playerInventory = () => ({ known: false, fresh: false, reason: 'inventory_stale' });
  assert.equal(builder.plan(world).reason, 'inventory_stale');
});

test('Builder dispatches exactly one placement and advances only after both server postconditions', () => {
  const world = makeWorld();
  const builder = new BedrockVerifiedBlueprintBuilder({ clock: world.clock });
  const started = builder.start(world, { confirmed: true });
  assert.equal(started.status, 'accepted');
  assert.equal(started.totalBlocks, 14);
  assert.ok(world.survivalPlacement.pending);
  assert.equal(builder.snapshot().completedBlocks, 0);

  const requestId = world.survivalPlacement.pending.requestId;
  world.survivalPlacement.pending = null;
  world.survivalPlacement.last = {
    status: 'ok', requestId, blockVerified: true, inventoryVerified: false,
    serverBlockVerified: true, serverInventoryVerified: false, postconditionVerified: false
  };
  const failed = builder.tick(world);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.completedBlocks, 0);
  assert.equal(failed.reason, 'server_placement_postcondition_not_verified');
});

test('Builder advances one block at a time after authoritative block and inventory confirmation', () => {
  const world = makeWorld();
  const builder = new BedrockVerifiedBlueprintBuilder({ clock: world.clock });
  assert.equal(builder.start(world, { confirmed: true }).status, 'accepted');
  let verified = 0;
  while (builder.snapshot().active && verified < 14) {
    const pending = world.survivalPlacement.pending;
    assert.ok(pending, 'one placement must be awaiting server acknowledgement');
    world.survivalPlacement.pending = null;
    world.survivalPlacement.last = {
      status: 'ok', requestId: pending.requestId,
      blockVerified: true, inventoryVerified: true,
      serverBlockVerified: true, serverInventoryVerified: true,
      postconditionVerified: true, completedAt: world.clock()
    };
    // Simulate the exact server block update for this target before another
    // placement starts. Subsequent wall/upper-layer targets become support.
    const step = builder.active.plan.steps[builder.active.index];
    const oldBlockName = world.terrain.blockName;
    world.terrain.blockName = (_dimension, x, y, z) =>
      x === step.target.x && y === step.target.y && z === step.target.z
        ? 'minecraft:oak_planks' : oldBlockName(_dimension, x, y, z);
    const oldKind = world.terrain.kind;
    world.terrain.kind = (_dimension, x, y, z) =>
      x === step.target.x && y === step.target.y && z === step.target.z
        ? 'solid' : oldKind(_dimension, x, y, z);
    builder.tick(world);
    verified++;
  }
  assert.equal(builder.snapshot().status, 'completed');
  assert.equal(builder.snapshot().completedBlocks, 14);
  assert.equal(builder.snapshot().totalBlocks, 14);
});

test('Manual control preempts the builder and cancels a pending placement', () => {
  const world = makeWorld();
  const builder = new BedrockVerifiedBlueprintBuilder({ clock: world.clock });
  assert.equal(builder.start(world, { confirmed: true }).status, 'accepted');
  const stopped = builder.tick({
    ...world,
    manualInputState: { active: true }
  });
  assert.equal(stopped.status, 'paused');
  assert.equal(stopped.reason, 'manual_control_preempted_blueprint');
  assert.equal(world.survivalPlacement.pending, null);
});

test('Builder refuses to build in creative mode or before server movement authority is ready', () => {
  const world = makeWorld();
  const builder = new BedrockVerifiedBlueprintBuilder({ clock: world.clock });
  world.playerGameMode = 'creative';
  assert.equal(builder.plan(world).reason, 'survival_game_mode_required');
  world.playerGameMode = 'survival';
  world.movement.capability = () => 'waiting';
  assert.equal(builder.plan(world).reason, 'physics_movement_capability_not_ready');
});

test('ODYSSEY mission accepts running dependency workflows and reports only verified terminal completion', () => {
  const world = makeWorld();
  let workflow = { status: 'running', phase: 'executing_dependency', reason: 'running_dependency_step:mine_wood_log',
    stepIndex: 1, steps: [{}, {}], dependenciesCompleted: 1, verified: false };
  let cancelled = null;
  const coordinator = new BedrockMissionCoordinator({
    clock: world.clock,
    odyssey: {
      plan: () => ({ status: 'ready', canStart: true, strategy: 'dependency_graph', reason: 'dependency_plan_ready' }),
      start: () => ({ status: 'running', accepted: true, reason: 'dependency_workflow_started' }),
      snapshot: () => workflow,
      cancel: (_world, reason) => { cancelled = reason; workflow = { ...workflow, status: 'cancelled', reason }; return true; }
    }
  });
  const started = coordinator.start(world, 'odyssey_skill', {
    confirmed: true, taskId: 'craft_wooden_pickaxe', args: {}
  });
  assert.equal(started.status, 'accepted');
  assert.equal(coordinator.snapshot().active.owner, 'odyssey');

  const active = coordinator.tick(world);
  assert.equal(active.status, 'active');
  assert.equal(active.serverVerified, false);
  assert.equal(active.verifiedSteps, 1);

  workflow = { status: 'completed', phase: 'completed',
    reason: 'goal_and_all_dependency_postconditions_verified', dependenciesCompleted: 2, verified: true };
  const finished = coordinator.tick(world);
  assert.equal(finished.status, 'completed');
  assert.equal(finished.serverVerified, true);
  assert.equal(finished.verifiedSteps, 2);
  assert.equal(coordinator.snapshot().active, null);
});

test('ODYSSEY mission cancellation delegates to the dependency engine without claiming completion', () => {
  const world = makeWorld();
  let cancelled = false;
  const coordinator = new BedrockMissionCoordinator({
    clock: world.clock,
    odyssey: {
      plan: () => ({ status: 'ready', canStart: true }),
      start: () => ({ status: 'running', accepted: true }),
      snapshot: () => ({ status: 'running', verified: false }),
      cancel: () => { cancelled = true; return true; }
    }
  });
  assert.equal(coordinator.start(world, 'odyssey_skill', {
    confirmed: true, taskId: 'craft_wooden_pickaxe'
  }).status, 'accepted');
  coordinator.stop(world, 'user_cancelled');
  assert.equal(cancelled, true);
  assert.equal(coordinator.snapshot().last.status, 'paused');
  assert.equal(coordinator.snapshot().last.serverVerified, false);
});

test('ODYSSEY already-satisfied goal is immediately accepted only with authoritative verification', () => {
  const world = makeWorld();
  const coordinator = new BedrockMissionCoordinator({
    clock: world.clock,
    odyssey: {
      plan: () => ({ status: 'ready', canStart: true }),
      start: () => ({ status: 'completed', verified: true,
        reason: 'root_goal_already_satisfied_by_authoritative_state' }),
      snapshot: () => ({ status: 'completed', verified: true }),
      cancel: () => false
    }
  });
  const result = coordinator.start(world, 'odyssey_skill', {
    confirmed: true, taskId: 'craft_wooden_pickaxe'
  });
  assert.equal(result.status, 'accepted');
  assert.equal(result.completed, true);
  assert.equal(result.serverVerified, true);
  assert.equal(coordinator.snapshot().active, null);
});

test('shared action envelope can veto a Bedrock mission even when local checks pass', () => {
  const world = makeWorld({
    runtimeExtensions: {
      envelope: { evaluate: () => ({ allowed: false, reason: 'server_capability_not_negotiated' }) }
    }
  });
  const coordinator = new BedrockMissionCoordinator({ clock: world.clock });
  const result = coordinator.start(world, 'safe_exploration', { confirmed: true });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'server_capability_not_negotiated');
  assert.equal(world.gameplayAgent.active, false);
});

test('Stopping the mission cancels only its owner and never claims server completion', () => {
  const world = makeWorld();
  const coordinator = new BedrockMissionCoordinator({ clock: world.clock });
  coordinator.start(world, 'safe_exploration', { confirmed: true });
  const stopped = coordinator.stop(world, 'test_stop');
  assert.equal(stopped.status, 'ok');
  assert.equal(world.gameplayAgent.active, false);
  assert.equal(coordinator.snapshot().last.status, 'paused');
  assert.equal(coordinator.snapshot().last.serverVerified, false);
});
