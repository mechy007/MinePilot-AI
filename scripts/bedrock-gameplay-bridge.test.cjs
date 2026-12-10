'use strict';
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { test } = require('node:test');
const { BedrockGameplayBridge } = require('./bedrock-gameplay-bridge.cjs');
const { learningEngineFor, odysseyCapabilityStates } = require('./bedrock-skill-manifest.cjs');
const { BedrockTerrainCache } = require('./bedrock-terrain-cache.cjs');

async function importGameplay(moduleName) {
  const stagedPaths = [
    join(__dirname, 'gameplay', `${moduleName}.js`),
    join(__dirname, '..', 'gameplay', `${moduleName}.js`)
  ];
  const builtPath = join(__dirname, '..', 'dist', 'src', 'gameplay', `${moduleName}.js`);
  const target = stagedPaths.find(existsSync) ?? builtPath;
  if (!existsSync(target)) throw new Error(`Gameplay module is not staged or built: ${moduleName}`);
  return import(require('node:url').pathToFileURL(target).href);
}

class Client extends EventEmitter {
  sent = [];
  queue(packet, value) { this.sent.push({ packet, value }); }
}
const origin = { x: 8.5, y: 64, z: 10.5 };
const start = { runtime_entity_id: 123n, player_position: origin, dimension: 0,
  current_tick: 100n, movement_authority: 1 };
function initialized(client, bridge) {
  client.emit('start_game', start);
  client.emit('spawn');
  client.emit('level_chunk', { x: 0, z: 0, dimension: 0 });
  assert.equal(bridge.snapshot().state, 'observing');
  // Strip the two intentional initial loading-screen completion writes;
  // later tests assert zero unsolicited *gameplay* input packets.
  client.sent.length = 0;
}
test('automatic mode start and stop commands reach the session controller', () => {
  const client = new Client();
  const calls = [];
  let enabled = false;
  const automaticMode = {
    snapshot() { return { enabled }; },
    start(world, options) {
      calls.push({ action: 'start', world, options });
      enabled = true;
      return { status: 'accepted', reason: 'automatic_survival_mode_started' };
    },
    stop(reason) {
      calls.push({ action: 'stop', reason });
      enabled = false;
      return { status: 'ok', reason: 'automatic_mode_stopped' };
    }
  };
  const bridge = new BedrockGameplayBridge(client, { automaticMode });
  const started = bridge.execute({
    version: 'minepilot.gameplay.v1', requestId: 'automatic-mode-start',
    action: 'automatic_mode_start', confirmed: true
  });
  assert.equal(started.status, 'accepted');
  assert.equal(calls[0].action, 'start');
  assert.equal(calls[0].world, bridge);
  assert.deepEqual(calls[0].options, { confirmed: true });

  const stopped = bridge.execute({
    version: 'minepilot.gameplay.v1', requestId: 'automatic-mode-stop',
    action: 'automatic_mode_stop'
  });
  assert.equal(stopped.status, 'ok');
  assert.deepEqual(calls[1], { action: 'stop', reason: 'user_disabled_automatic_mode' });
  bridge.stop();
});

test('odyssey dropItem dispatches through the shared confirmed inventory transaction executor', () => {
  const client = new Client();
  const calls = [];
  const gameplayTransactions = {
    startDrop(...args) {
      calls.push(args);
      return { status: 'accepted', reason: 'drop_request_queued_waiting_for_server_postcondition',
        awaitingServerConfirmation: true };
    },
    close() {}
  };
  const bridge = new BedrockGameplayBridge(client, { gameplayTransactions });
  const sourceAddress = {
    window_id: 0, container: { container_id: 'hotbar_and_inventory' }, slot: 4
  };
  const result = bridge.execute({
    version: 'minepilot.gameplay.v1', requestId: 'drop-bridge-1',
    action: 'odyssey_execute', confirmed: true, primitive: 'dropItem',
    args: { sourceAddress, count: 2 }
  });
  assert.equal(result.status, 'accepted');
  assert.deepEqual(calls, [['drop-bridge-1', sourceAddress, 2, true]]);
  bridge.stop();
});

test('manual move commands reach the active controller and release through the same bridge', () => {
  const client = new Client();
  let received = null;
  let releases = 0;
  const placementCancels = [];
  const survivalPlacement = {
    cancel(reason) { placementCancels.push(reason); return true; },
    close() {}
  };
  const movement = {
    capability() { return 'unavailable'; },
    runManualHold(world, options) { received = { world, options }; return { status: 'accepted', reason: 'movement_controls_applied' }; },
    releaseManual() { releases++; return true; },
    stop() {}, stopPresence() {}, snapshot() { return { capability: 'ready' }; }
  };
  const bridge = new BedrockGameplayBridge(client, { movement, survivalPlacement }).start();
  bridge.runtimeExtensions = null;
  client.emit('start_game', start);
  client.emit('spawn');
  const result = bridge.execute({
    version: 'minepilot.gameplay.v1', requestId: 'manual-vector', action: 'manual_move',
    confirmed: true, mode: 'vector', ticks: 8, motionX: 0.4, motionY: 0.7,
    jump: true, sprint: true, sneak: false
  });
  assert.equal(result.status, 'accepted');
  assert.equal(received.world, bridge);
  assert.deepEqual(received.options, { mode: 'vector', ticks: 8, vector: { x: 0.4, y: 0.7 },
    jump: true, sprint: true, sneak: false });
  assert.deepEqual(placementCancels, ['new_world_session', 'manual_control_preempted']);
  assert.equal(bridge.skillCoordinator.snapshot().lease.owner, 'manual_control');
  const stopped = bridge.execute({
    version: 'minepilot.gameplay.v1', requestId: 'manual-release', action: 'manual_stop'
  });
  assert.equal(stopped.status, 'ok');
  assert.equal(releases, 1);
  assert.equal(bridge.skillCoordinator.snapshot().lease, null);
  bridge.stop();
});

test('wood resource gather completes only after block change and authoritative inventory increase', () => {
  const client = new Client();
  let now = 1000;
  let inventory = {
    known: true, fresh: true, fullSnapshotFresh: true, registryKnown: true,
    unresolvedItemCount: 0, revision: 1, generation: 1, observedAt: now,
    items: []
  };
  const calls = [];
  let breakState = { status: 'in_progress', serverChanged: false };
  const blockBreaker = {
    start(world, position, confirmed) {
      calls.push({ world, position, confirmed });
      return { status: 'accepted' };
    },
    snapshot() { return breakState; },
    observedBlock() {},
    abort() {}
  };
  const terrain = {
    reset() {},
    blockName() { return 'minecraft:oak_log'; },
    kind() { return 'solid'; },
    blockId() { return 7; }
  };
  const bridge = new BedrockGameplayBridge(client, {
    clock: () => now, terrain, blockBreaker,
    inventoryLedger: { playerInventory: () => inventory }
  });
  bridge.spawned = true;
  bridge.position = { x: 8.5, y: 64, z: 8.5 };
  bridge.dimension = 0;
  bridge.positionUsable = () => true;
  bridge.movement = { snapshot: () => ({ presenceActive: true, active: false }) };
  const target = { x: 8, y: 64, z: 8 };
  const started = bridge.startResourceGather('wood_gathering', target, true);
  assert.equal(started.status, 'accepted');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].world, bridge);
  assert.deepEqual(calls[0].position, target);

  breakState = { status: 'observed', serverChanged: true };
  bridge.observePendingResourceBlock({ position: target });
  assert.equal(bridge.lastResourceGather.blockChanged, true);
  assert.equal(bridge.lastResourceGather.inventoryVerified, false);

  now = 1200;
  inventory = {
    known: true, fresh: true, fullSnapshotFresh: true, registryKnown: true,
    unresolvedItemCount: 0, revision: 2, generation: 1, observedAt: now,
    items: [{ itemName: 'minecraft:oak_log', count: 1, empty: false }]
  };
  assert.equal(bridge.checkPendingResourceGather(), true);
  assert.equal(bridge.lastResourceGather.status, 'collected');
  assert.equal(bridge.lastResourceGather.inventoryVerified, true);
  assert.deepEqual(bridge.lastResourceGather.inventoryDelta, [
    { itemName: 'minecraft:oak_log', before: 0, after: 1 }
  ]);
  bridge.stop();
});

test('resource gather timeout and cancellation abort the server-side block-break intent', () => {
  function fixture() {
    let now = 1000;
    let active = false;
    const aborts = [];
    const blockBreaker = {
      start() { active = true; return { status: 'accepted' }; },
      snapshot() { return { status: active ? 'in_progress' : 'idle', active }; },
      abort(reason, options) {
        aborts.push({ reason, options });
        active = false;
        return true;
      }
    };
    const terrain = {
      reset() {},
      blockName() { return 'minecraft:oak_log'; },
      kind() { return 'solid'; },
      blockId() { return 7; }
    };
    const inventory = {
      known: true, fresh: true, fullSnapshotFresh: true, registryKnown: true,
      unresolvedItemCount: 0, revision: 1, generation: 1, observedAt: now, items: []
    };
    const bridge = new BedrockGameplayBridge(new Client(), {
      clock: () => now, terrain, blockBreaker,
      inventoryLedger: { playerInventory: () => inventory }
    });
    bridge.spawned = true;
    bridge.position = { x: 8.5, y: 64, z: 8.5 };
    bridge.dimension = 0;
    bridge.positionUsable = () => true;
    bridge.movement = { snapshot: () => ({ presenceActive: true, active: false }) };
    const started = bridge.startResourceGather('wood_gathering', { x: 8, y: 64, z: 8 }, true);
    assert.equal(started.status, 'accepted');
    return { bridge, aborts, isBreakerActive: () => active };
  }

  const timedOut = fixture();
  assert.equal(timedOut.bridge.finishResourceGather('incomplete', 'server_block_change_not_observed'), true);
  assert.deepEqual(timedOut.aborts, [{ reason: 'server_block_change_not_observed', options: undefined }]);
  assert.equal(timedOut.isBreakerActive(), false);
  assert.equal(timedOut.bridge.lastResourceGather.status, 'incomplete');

  const cancelled = fixture();
  assert.equal(cancelled.bridge.cancelResourceGather('user_stop'), true);
  assert.deepEqual(cancelled.aborts, [{ reason: 'user_stop', options: undefined }]);
  assert.equal(cancelled.isBreakerActive(), false);
  assert.equal(cancelled.bridge.lastResourceGather.status, 'stopped');
});

test('bridge installs its bounded block-break executor into the movement tick controller', () => {
  const client = new Client();
  let installed = null;
  const movement = {
    setBlockExecutor(executor) { installed = executor; },
    stop() {}, stopPresence() {}, snapshot() { return {}; }
  };
  const bridge = new BedrockGameplayBridge(client, { movement, terrain: { reset() {} } });
  assert.ok(bridge.blockBreaker);
  assert.equal(installed, bridge.blockBreaker);
  assert.equal(typeof installed.start, 'function');
  bridge.stop();
});

test('nearby resource discovery separates fresh wood logs from fresh stone blocks within reach', () => {
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client).start();
  initialized(client, bridge);
  bridge.terrain = {
    reset() {},
    blockObservation(dimension, x, y, z, maxAgeMs) {
      assert.equal(dimension, 0);
      assert.equal(maxAgeMs, 5000);
      if (x === 7 && y === 64 && z === 10)
        return { fresh: true, name: 'minecraft:stripped_mangrove_log' };
      if (x === 9 && y === 64 && z === 10)
        return { fresh: true, name: 'minecraft:pale_oak_log' };
      if (x === 8 && y === 64 && z === 10)
        return { fresh: false, name: 'minecraft:birch_log' };
      return { fresh: true, name: 'minecraft:stone' };
    }
  };
  assert.deepEqual(bridge.findNearbyResourceTarget('wood'), { x: 7, y: 64, z: 10 });
  assert.deepEqual(bridge.findNearbyResourceTarget('wood', { blockName: 'minecraft:pale_oak_log' }),
    { x: 9, y: 64, z: 10 });
  assert.deepEqual(bridge.findNearbyResourceTarget('wood', { blockName: 'minecraft:stripped_mangrove_log' }),
    { x: 7, y: 64, z: 10 });
  assert.deepEqual(bridge.resourceDropCandidates('wood', 'minecraft:pale_oak_log'), ['minecraft:pale_oak_log']);
  assert.deepEqual(bridge.resourceDropCandidates('wood', 'minecraft:stripped_mangrove_log'),
    ['minecraft:stripped_mangrove_log']);
  assert.deepEqual(bridge.findNearbyResourceTarget('stone'), { x: 8, y: 63, z: 10 });
  bridge.position = null;
  assert.equal(bridge.findNearbyResourceTarget('wood'), null);
  bridge.stop();
});


test('confirmed resource gathering automatically chooses the nearest fresh decoded block when no position is supplied', () => {
  let now = 1000;
  const target = { x: 5, y: 64, z: 6 };
  const starts = [];
  let breakerActive = false;
  const inventory = { known: true, fresh: true, fullSnapshotFresh: true,
    registryKnown: true, unresolvedItemCount: 0, revision: 1, generation: 1,
    observedAt: now, items: [] };
  const terrain = {
    reset() {},
    blockObservation(_dimension, x, y, z, maxAgeMs) {
      assert.equal(maxAgeMs, 5000);
      return x === target.x && y === target.y && z === target.z
        ? { fresh: true, name: 'minecraft:oak_log' }
        : { fresh: false, name: 'minecraft:oak_log' };
    },
    blockName(_dimension, x, y, z) {
      return x === target.x && y === target.y && z === target.z
        ? 'minecraft:oak_log' : 'minecraft:air';
    }
  };
  const blockBreaker = {
    start(_world, position, confirmed) {
      starts.push({ position: { ...position }, confirmed });
      breakerActive = true;
      return { status: 'accepted' };
    },
    snapshot() { return { active: breakerActive }; },
    abort() { breakerActive = false; }
  };
  const bridge = new BedrockGameplayBridge(new Client(), {
    clock: () => now, terrain, blockBreaker,
    inventoryLedger: { playerInventory: () => inventory },
    movement: { snapshot: () => ({ active: false, presenceActive: true }), stop() {}, stopPresence() {} }
  });
  bridge.spawned = true;
  bridge.position = { x: 5.5, y: 64, z: 5.5 };
  bridge.dimension = 0;
  bridge.positionUsable = () => true;

  const result = bridge.startResourceGather('wood_gathering', undefined, true);
  assert.equal(result.status, 'accepted');
  assert.equal(result.targetSource, 'fresh_nearby_decoded_terrain');
  assert.deepEqual(result.position, target);
  assert.deepEqual(starts, [{ position: target, confirmed: true }]);
  assert.equal(bridge.pendingResourceGather.targetSource, 'fresh_nearby_decoded_terrain');
  bridge.stop();
});


test('confirmed resource gathering automatically chooses the nearest fresh decoded block when no position is supplied', () => {
  let now = 1000;
  const target = { x: 5, y: 64, z: 6 };
  const starts = [];
  let breakerActive = false;
  const inventory = { known: true, fresh: true, fullSnapshotFresh: true,
    registryKnown: true, unresolvedItemCount: 0, revision: 1, generation: 1,
    observedAt: now, items: [] };
  const terrain = {
    reset() {},
    blockObservation(_dimension, x, y, z, maxAgeMs) {
      assert.equal(maxAgeMs, 5000);
      return x === target.x && y === target.y && z === target.z
        ? { fresh: true, name: 'minecraft:oak_log' }
        : { fresh: false, name: 'minecraft:oak_log' };
    },
    blockName(_dimension, x, y, z) {
      return x === target.x && y === target.y && z === target.z
        ? 'minecraft:oak_log' : 'minecraft:air';
    }
  };
  const blockBreaker = {
    start(_world, position, confirmed) {
      starts.push({ position: { ...position }, confirmed });
      breakerActive = true;
      return { status: 'accepted' };
    },
    snapshot() { return { active: breakerActive }; },
    abort() { breakerActive = false; }
  };
  const bridge = new BedrockGameplayBridge(new Client(), {
    clock: () => now, terrain, blockBreaker,
    inventoryLedger: { playerInventory: () => inventory },
    movement: { snapshot: () => ({ active: false, presenceActive: true }), stop() {}, stopPresence() {} }
  });
  bridge.spawned = true;
  bridge.position = { x: 5.5, y: 64, z: 5.5 };
  bridge.dimension = 0;
  bridge.positionUsable = () => true;

  const result = bridge.startResourceGather('wood_gathering', undefined, true);
  assert.equal(result.status, 'accepted');
  assert.equal(result.targetSource, 'fresh_nearby_decoded_terrain');
  assert.deepEqual(result.position, target);
  assert.deepEqual(starts, [{ position: target, confirmed: true }]);
  assert.equal(bridge.pendingResourceGather.targetSource, 'fresh_nearby_decoded_terrain');
  bridge.stop();
});


test('add-on compatibility routes read-only world and threat observations without gameplay packets', () => {
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client, { lifeSenses: {
    reset() {}, snapshot: () => ({ state: 'exploring_ready', nearbyEntities: [], hostilesNearby: 0 })
  } }).start();
  initialized(client, bridge);
  bridge.layerEight = null;
  const beforePackets = client.sent.length;
  const world = bridge.execute({
    version: 'minepilot.gameplay.v1', requestId: 'addon-inspect-world',
    action: 'addon_compatibility', sourceAddon: 'AI Player+ v3.0',
    command: 'inspect_world', args: {}
  });
  const threats = bridge.execute({
    version: 'minepilot.gameplay.v1', requestId: 'addon-inspect-threats',
    action: 'addon_compatibility', sourceAddon: 'AI Multiplayer 1.9',
    command: 'inspect_threats', args: {}
  });
  assert.equal(world.status, 'ok');
  assert.equal(world.readOnly, true);
  assert.equal(world.world.spawned, true);
  assert.equal(threats.status, 'ok');
  assert.equal(threats.readOnly, true);
  assert.ok(Array.isArray(threats.threats));
  assert.equal(client.sent.length, beforePackets, 'observations must not send gameplay packets');
  bridge.stop();
});

test('ODYSSEY native skill requests return a Bedrock compatibility preview without dispatching gameplay', () => {
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client).start();
  initialized(client, bridge);
  // Isolate the compatibility route from the separate UI readiness preview gate.
  bridge.layerEight = null;
  const beforePackets = client.sent.length;
  const result = bridge.execute({
    version: 'minepilot.gameplay.v1', requestId: 'odyssey-preview',
    action: 'native_skill_start', confirmed: true, skillId: 'odyssey_mine_coal_ore'
  });
  assert.equal(result.nativeSkillId, 'odyssey_mine_coal_ore');
  assert.equal(result.execution, 'bedrock_native_composition_preview_only');
  assert.equal(result.executable, false);
  assert.equal(result.dispatchAllowed, false);
  assert.equal(client.sent.length, beforePackets, 'preview must not send Minecraft gameplay packets');
  bridge.stop();
});

test('ODYSSEY execution dispatcher waits for server equipment confirmation before completing an equip skill', () => {
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client, { clock: () => 10000 }).start();
  initialized(client, bridge);
  bridge.layerThree = {
    reset() {}, snapshot: () => ({}),
    hotbarItems: () => ({ known: true, observedAt: 10000, slots: [
      { slot: 3, itemName: 'minecraft:iron_axe', count: 1, networkId: 42 }
    ] })
  };
  const result = bridge.execute({
    version: 'minepilot.gameplay.v1', requestId: 'odyssey-equip-axe',
    action: 'native_skill_start', skillId: 'odyssey_equip_axe_or_craft_one',
    confirmed: true, execute: true, args: {}
  });
  assert.equal(result.status, 'accepted');
  assert.equal(result.accepted, true);
  assert.equal(result.awaitingServerConfirmation, true);
  assert.equal(bridge.snapshot().odysseyWorkflow.status, 'running');
  client.emit('mob_equipment', {
    runtime_entity_id: 123n, selected_slot: 3, slot: 3, item: { network_id: 42, count: 1 }
  });
  bridge.tickLearning();
  const completedWorkflow = bridge.snapshot().odysseyWorkflow;
  assert.equal(completedWorkflow.status, 'completed', JSON.stringify({ workflow: completedWorkflow,
    hotbar: bridge.hotbarSelectionSnapshot(), selectedSlot: bridge.selectedHotbarSlot,
    equipmentNetworkId: bridge.lastEquipmentNetworkId }));
  assert.equal(bridge.snapshot().odysseyWorkflow.verified, true);
  bridge.stop();
});

test('Bedrock gameplay bridge routes confirmed food and container transaction primitives to the verifier', () => {
  const client = new Client();
  const calls = [];
  const gameplayTransactions = {
    startTransfer(...args) {
      calls.push({ kind: 'transfer', args });
      return { status: 'accepted', reason: 'transfer_queued', requestId: args[0] };
    },
    startConsumeFood(...args) {
      calls.push({ kind: 'consume', args });
      return { status: 'accepted', reason: 'consume_queued', requestId: args[0] };
    },
    startEquip(...args) {
      calls.push({ kind: 'equip', args });
      return { status: 'accepted', reason: 'equip_queued', requestId: args[0] };
    },
    observeInventory() { return false; },
    observeVitals() { return false; },
    snapshot() { return { pending: null, last: { status: 'idle' } }; },
    close() {}
  };
  const bridge = new BedrockGameplayBridge(client, { gameplayTransactions }).start();
  const transfer = bridge.execute({
    version: 'minepilot.gameplay.v1', requestId: 'container-transfer', action: 'odyssey_execute',
    primitive: 'transferItems', confirmed: true,
    args: { sourceAddress: { window_id: 0, container: { container_id: 'hotbar_and_inventory' }, slot: 9 },
      destinationAddress: { window_id: 2, container: { container_id: 'container', dynamic_container_id: 7 }, slot: 3 },
      count: 4 }
  });
  const eat = bridge.execute({
    version: 'minepilot.gameplay.v1', requestId: 'consume-food', action: 'odyssey_execute',
    primitive: 'consumeFood', confirmed: true,
    args: { sourceAddress: { window_id: 0, container: { container_id: 'hotbar_and_inventory' }, slot: 0 } }
  });
  const equip = bridge.execute({
    version: 'minepilot.gameplay.v1', requestId: 'equip-armor', action: 'odyssey_execute',
    primitive: 'equipItem', confirmed: true,
    args: {
      sourceAddress: { window_id: 0, container: { container_id: 'hotbar_and_inventory' }, slot: 10 },
      destinationAddress: { window_id: 0, container: { container_id: 'armor' }, slot: 0 }
    }
  });
  assert.equal(transfer.status, 'accepted');
  assert.equal(eat.status, 'accepted');
  assert.equal(equip.status, 'accepted');
  assert.equal(calls.length, 3);
  assert.equal(calls[0].kind, 'transfer');
  assert.equal(calls[0].args[0], 'container-transfer');
  assert.deepEqual(calls[0].args[2], {
    window_id: 2, container: { container_id: 'container', dynamic_container_id: 7 }, slot: 3
  });
  assert.equal(calls[0].args[3], 4);
  assert.equal(calls[0].args[4], true);
  assert.equal(calls[1].kind, 'consume');
  assert.equal(calls[1].args[0], 'consume-food');
  assert.equal(calls[1].args[2], true);
  assert.equal(calls[2].kind, 'equip');
  assert.equal(calls[2].args[0], 'equip-armor');
  assert.equal(calls[2].args[3], true);
  const unconfirmed = bridge.execute({
    version: 'minepilot.gameplay.v1', requestId: 'no-confirm', action: 'odyssey_execute',
    primitive: 'consumeFood', confirmed: false, args: {}
  });
  assert.equal(unconfirmed.reason, 'confirmation_required');
  assert.equal(calls.length, 3);
  bridge.stop();
});

test('Bedrock bridge trusts server container open/close events and clears them on dimension change', () => {
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client).start();
  initialized(client, bridge);
  const chest = { window_id: 2, container: { container_id: 'container' }, slot: 0 };
  assert.equal(bridge.containerSessions.isAddressOpen(chest, { dimension: 0 }), false);
  client.emit('container_open', {
    window_id: 2, window_type: 0, position: { x: 12, y: 64, z: 12 }, target_entity_id: 0n
  });
  assert.equal(bridge.snapshot().containerSessions.openCount, 1);
  assert.equal(bridge.containerSessions.isAddressOpen(chest, { dimension: 0 }), true);
  client.emit('container_close', { window_id: 2, window_type: 0, server_initiated_close: true });
  assert.equal(bridge.containerSessions.isAddressOpen(chest, { dimension: 0 }), false);
  client.emit('container_open', {
    window_id: 3, window_type: 0, position: { x: 12, y: 64, z: 12 }, target_entity_id: 0n
  });
  client.emit('change_dimension', { dimension: 1 });
  assert.equal(bridge.snapshot().containerSessions.dimension, 1);
  assert.equal(bridge.snapshot().containerSessions.openCount, 0);
  bridge.stop();
  assert.equal(client.listenerCount('container_open'), 0);
  assert.equal(client.listenerCount('container_close'), 0);
});

test('rotation-only MovePlayer packets never rewrite position or clear movement prediction', () => {
  const client = new Client();
  let rotations = 0, observed = 0, teleports = 0;
  const movement = {
    observeRotation() { rotations++; },
    observeServerPosition() { observed++; },
    teleport() { teleports++; },
    stop() {}, stopPresence() {}, snapshot() { return {}; }
  };
  const bridge = new BedrockGameplayBridge(client, { movement }).start();
  client.emit('start_game', start);
  client.emit('spawn');
  const before = { ...bridge.position };
  client.emit('move_player', { runtime_entity_id: 123n,
    position: { x: 999, y: 80, z: 999 }, yaw: 45, pitch: -10, mode: 3 });
  assert.deepEqual(bridge.position, before);
  assert.equal(rotations, 1);
  assert.equal(observed, 0);
  assert.equal(teleports, 0);
  client.emit('move_player', { runtime_entity_id: 123n,
    position: { x: 10, y: 64, z: 11 }, yaw: 90, pitch: 0, mode: 0 });
  assert.deepEqual(bridge.position, { x: 10, y: 64, z: 11 });
  assert.equal(observed, 1);
  assert.equal(teleports, 0);
  client.emit('move_player', { runtime_entity_id: 123n,
    position: { x: 20, y: 70, z: 20 }, yaw: 0, pitch: 0, mode: 2 });
  assert.equal(teleports, 1);
  bridge.stop();
});

test('world state mirrors only live packet data, without inventing blocks', () => {
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client).start();
  assert.equal(bridge.snapshot().state, 'awaiting_world');
  initialized(client, bridge);
  assert.deepEqual(bridge.snapshot().position, origin);
  assert.equal(bridge.snapshot().blocksDecoded, false);
  assert.equal(bridge.snapshot().loadedChunkHeaders, 1);
  client.emit('add_player', { runtime_entity_id: 999n, username: 'Friend',
    position: { x: 2, y: 64, z: 5 } });
  client.emit('move_player', { runtime_entity_id: 999n, position: { x: 3, y: 64, z: 6 } });
  assert.equal(bridge.snapshot().visiblePlayers, 1);
  client.emit('move_player', { runtime_entity_id: 123n,
    position: { x: 10, y: 64, z: 10 }, yaw: 90 });
  assert.equal(bridge.snapshot().position.x, 10);
  client.emit('correct_player_move_prediction', {
    position: { x: 9, y: 64, z: 10 }, tick: 105n
  });
  assert.equal(bridge.snapshot().correctionCount, 1);
  assert.equal(bridge.snapshot().position.x, 9);
  client.emit('remove_actor', { entity_id: 999n });
  assert.equal(bridge.snapshot().visiblePlayers, 0);
  client.emit('change_dimension', { dimension: 1 });
  assert.equal(bridge.snapshot().position, null);
  assert.equal(bridge.snapshot().loadedChunkHeaders, 0);
  bridge.stop();
  assert.equal(client.listenerCount('level_chunk'), 0);
  assert.equal(bridge.snapshot().state, 'closed');
});
test('chunk cache is bounded and ignores invalid/chunkless packets', () => {
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client).start();
  for (let i = 0; i < 300; i++) client.emit('level_chunk', { x: i, z: 0, dimension: 0 });
  client.emit('level_chunk', { x: Infinity, z: 0, dimension: 0 });
  client.emit('level_chunk', { x: 0, z: 1e9, dimension: 0 });
  assert.equal(bridge.snapshot().loadedChunkHeaders, 128);
  bridge.stop();
});

test('Android gameplay inbox carries joystick commands through controller execution and receipts', t => {
  const dir = mkdtempSync(join(tmpdir(), 'minepilot-gameplay-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const commandPath = join(dir, 'command.json'), receiptPath = join(dir, 'receipt.json');
  let stops = 0, releases = 0;
  const manualInputs = [];
  const client = new Client();
  const movement = {
    stop() { stops++; },
    capability() { return 'ready'; },
    runManualHold(world, options) {
      manualInputs.push(options);
      return { status: 'accepted', reason: 'movement_controls_applied' };
    },
    releaseManual() { releases++; return true; },
    snapshot() { return { capability: 'ready', active: true }; }
  };
  const bridge = new BedrockGameplayBridge(client, { commandPath, receiptPath, movement }).start();
  client.emit('start_game', start);
  client.emit('spawn');
  const cmd = (requestId, action, rest = {}) => {
    writeFileSync(commandPath, JSON.stringify({
      version: 'minepilot.gameplay.v1', requestId, action, ...rest
    }));
    bridge.poll();
    assert.equal(existsSync(commandPath), false);
    return JSON.parse(readFileSync(receiptPath, 'utf8'));
  };
  assert.equal(cmd('cmd-1', 'status').status, 'ok');
  const manual = cmd('cmd-manual', 'manual_move', {
    confirmed: true, mode: 'vector', ticks: 8, motionX: 0.4, motionY: 0.7,
    jump: true, sprint: true, sneak: false
  });
  assert.equal(manual.status, 'accepted');
  assert.equal(manual.requestId, 'cmd-manual');
  assert.equal(manual.dispatchAccepted, true);
  assert.equal(manual.executionStage, 'dispatched');
  assert.equal(manual.serverConfirmation, 'awaiting_authoritative_position_change');
  assert.ok(manual.movementTelemetry);
  assert.deepEqual(manualInputs[0], {
    mode: 'vector', ticks: 8, vector: { x: 0.4, y: 0.7 },
    jump: true, sprint: true, sneak: false
  });
  assert.equal(bridge.confirmPendingManualMovement(
    { x: origin.x + 0.5, y: origin.y, z: origin.z }, Date.now() + 10), true);
  const confirmed = JSON.parse(readFileSync(receiptPath, 'utf8'));
  assert.equal(confirmed.status, 'ok');
  assert.equal(confirmed.executionStage, 'server_confirmed');
  assert.equal(confirmed.serverConfirmation, 'authoritative_position_changed');
  assert.equal(confirmed.actionTiming.serverConfirmed, true);
  const manualStop = cmd('cmd-manual-stop', 'manual_stop');
  assert.equal(manualStop.status, 'ok');
  assert.equal(releases, 1);
  assert.equal(cmd('cmd-2', 'stop_movement').reason, 'movement_cancelled');
  assert.equal(stops, 1);
  assert.equal(cmd('cmd-3', 'obsolete_movement_probe', { confirmed: true }).reason, 'invalid_command');
  assert.equal(cmd('cmd-4', 'mine').reason, 'invalid_command');
  writeFileSync(commandPath, '{"version":"minepilot.gameplay.v1","action":"status"');
  bridge.poll();
  const last = JSON.parse(readFileSync(receiptPath, 'utf8'));
  assert.equal(last.reason, 'invalid_command');
  assert.equal(last.dispatchAccepted, false);
  bridge.stop();
  assert.equal(stops, 2);
});

test('Layer 2 equipment, target removal and health override are observational', async () => {
  const { LayerOneController } = await importGameplay('layer-one');
  const { LayerTwoPlanner } = await importGameplay('layer-two');
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client, {
    layerOne: new LayerOneController(), layerTwo: new LayerTwoPlanner()
  }).start();
  initialized(client, bridge);
  client.emit('mob_equipment', {
    runtime_entity_id: 999n, slot: 1, item: { network_id: 40 }
  });
  assert.equal(bridge.snapshot().layerTwo.equipment.known, false);
  client.emit('mob_equipment', {
    runtime_entity_id: 123n, slot: 2, item: { network_id: 40 }
  });
  assert.equal(bridge.snapshot().layerTwo.equipment.known, true);
  assert.equal(bridge.snapshot().layerTwo.equipment.itemId, '40');
  client.emit('add_player', {
    runtime_entity_id: 456n, username: 'Friend', position: { x: 15, y: 64, z: 10.5 }
  });
  assert.equal(bridge.execute({
    version: 'minepilot.gameplay.v1', requestId: 'follow', action: 'plan_follow', playerName: 'Friend'
  }).status, 'accepted');
  client.emit('update_attributes', { runtime_entity_id: 123n,
    attributes: [{ name: 'minecraft:health', current: 3 }] });
  assert.equal(bridge.snapshot().layerTwo.preview.status, 'paused_by_safety');
  client.emit('remove_actor', { entity_id: 456n });
  assert.equal(bridge.snapshot().layerTwo.preview.status, 'paused_by_safety');
  client.emit('update_attributes', { runtime_entity_id: 123n,
    attributes: [{ name: 'minecraft:health', current: 20 }] });
  assert.equal(bridge.snapshot().layerTwo.preview.status, 'waiting_for_target');
  client.emit('change_dimension', { dimension: 1 });
  assert.equal(bridge.snapshot().layerTwo.preview.status, 'idle');
  assert.equal(bridge.snapshot().layerTwo.equipment.known, false);
  bridge.stop();
});

test('nested Bedrock PlayerRecords add/remove resolves names only for visible entities', async () => {
  const { LayerTwoPlanner } = await importGameplay('layer-two');
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client, { layerTwo: new LayerTwoPlanner() }).start();
  initialized(client, bridge);
  client.emit('player_list', { records: { type: 'add', records: [
    { uuid: 'fixture-uuid-1', username: 'Friend#1234' }
  ] } });
  client.emit('add_player', {
    runtime_entity_id: 200n, uuid: 'fixture-uuid-1',
    position: { x: 14, y: 64, z: 11 }
  });
  assert.deepEqual(bridge.snapshot().layerTwo.visiblePlayerNames, ['Friend#1234']);
  assert.equal(bridge.execute({ version: 'minepilot.gameplay.v1', requestId: 'follow1',
    action: 'plan_follow', playerName: 'Friend#1234' }).status, 'accepted');
  client.emit('player_list', { records: { type: 'remove', records: [
    { uuid: 'fixture-uuid-1' }
  ] } });
  client.emit('remove_actor', { entity_id: 200n });
  assert.equal(bridge.snapshot().layerTwo.preview.status, 'waiting_for_target');
  bridge.stop();
});

test('player names arriving after AddPlayer rehydrate the Follow target cache', async () => {
  const { LayerTwoPlanner } = await importGameplay('layer-two');
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client, { layerTwo: new LayerTwoPlanner() }).start();
  initialized(client, bridge);
  client.emit('add_player', {
    runtime_entity_id: 200n, uuid: 'late-name-uuid',
    position: { x: 14, y: 64, z: 11 }
  });
  assert.deepEqual(bridge.snapshot().layerTwo.visiblePlayerNames, []);
  client.emit('player_list', { records: { type: 'add', records: [
    { uuid: 'late-name-uuid', username: 'LateFriend' }
  ] } });
  assert.deepEqual(bridge.snapshot().layerTwo.visiblePlayerNames, ['LateFriend']);
  const plan = bridge.execute({
    version: 'minepilot.gameplay.v1', requestId: 'late-follow',
    action: 'plan_follow', playerName: 'LateFriend'
  });
  assert.equal(plan.status, 'accepted');
  assert.equal(bridge.snapshot().layerTwo.preview.targetName, 'LateFriend');
  bridge.stop();
});

test('Layer 3 block updates do not imply mining, and dimension resets resource targets', async () => {
  const { LayerThreePlanner } = await importGameplay('layer-three');
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client, { layerThree: new LayerThreePlanner() }).start();
  client.emit('start_game', {
    runtime_entity_id: 123n, player_position: { x: 0, y: 64, z: 0 },
    dimension: 'overworld', current_tick: 100n, movement_authority: 'server'
  });
  client.emit('spawn');
  client.emit('level_chunk', { x: 0, z: 0, dimension: 0 });
  assert.equal(bridge.snapshot().dimension, 0);
  assert.equal(bridge.snapshot().movementAuthority, 1);
  client.emit('update_block', { position: { x: 8, y: 64, z: 0 }, block_runtime_id: 175,
    flags: 2, layer: 0 });
  assert.equal(bridge.snapshot().layerThree.observedBlockUpdates, 1);
  const inspected = bridge.execute({
    version: 'minepilot.gameplay.v1', requestId: 'inspect-block', action: 'inspect_block'
  });
  assert.equal(inspected.reason, 'block_observation_only');
  assert.equal(bridge.snapshot().layerThree.route.status, 'route_unverified');
  assert.equal(bridge.snapshot().layerThree.route.executed, false);
  assert.deepEqual(client.sent.map(s => s.packet),
    ['serverbound_loading_screen', 'serverbound_loading_screen'],
    'spawn initialization packets do not imply gameplay or mining');
  client.emit('change_dimension', { dimension: 1 });
  assert.equal(bridge.snapshot().layerThree.observedBlockUpdates, 0);
  assert.equal(bridge.snapshot().layerThree.route.status, 'idle');
  bridge.stop();
});

test('Layer 7 optional advisor sees same-client survival and workflow state but never executes actions', async () => {
  const { LayerOneController } = await importGameplay('layer-one');
  const { LayerFourSupervisor } = await importGameplay('layer-four');
  const { LayerSevenAdvisor } = await importGameplay('layer-seven');
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client, {
    layerOne: new LayerOneController(), layerFour: new LayerFourSupervisor(),
    layerSeven: new LayerSevenAdvisor()
  }).start();
  initialized(client, bridge);
  const cmd = (requestId, action, more = {}) => bridge.execute({
    version: 'minepilot.gameplay.v1', requestId, action, ...more
  });
  assert.equal(bridge.snapshot().layerSeven.mode, 'off');
  assert.equal(cmd('suggest', 'advisor_mode', { mode:'suggestions' }).reason,'suggestions_only');
  assert.equal(bridge.snapshot().layerSeven.recommendation.action,'inspect');
  client.emit('update_attributes', { runtime_entity_id:123n, attributes: [
    { name:'minecraft:health',current:3 },
    { name:'minecraft:player.hunger',current:4 }
  ] });
  assert.equal(bridge.snapshot().layerSeven.recommendation.action,'stop');
  assert.equal(bridge.snapshot().layerSeven.recommendation.executed,false);
  assert.equal(cmd('review','advisor_review').status,'ok');
  assert.equal(bridge.snapshot().layerSeven.journalSize,1);
  assert.equal(client.sent.length,0);
  assert.equal(cmd('disable','advisor_mode',{mode:'off'}).status,'accepted');
  assert.equal(bridge.snapshot().layerSeven.journalSize,0);
  assert.equal(bridge.snapshot().layerSeven.mode,'off');
  bridge.stop();
});


test('Layer 8 enforces fresh world observations and never claims beta or autonomous gameplay', async () => {
  const { LayerEightReadiness } = await importGameplay('layer-eight');
  const { LayerSixWorkflow } = await importGameplay('layer-six');
  let now = 1000;
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client, {
    layerEight: new LayerEightReadiness(), layerSix: new LayerSixWorkflow(()=>now),
    clock: () => now
  }).start();
  initialized(client, bridge);
  const cmd = (id, action, more = {}) => bridge.execute({
    version: 'minepilot.gameplay.v1', requestId: id, action, ...more
  });
  assert.equal(bridge.snapshot().layerEight.stage,'planning_preview');
  assert.equal(bridge.snapshot().layerEight.releaseReady,false);
  assert.equal(bridge.snapshot().layerEight.liveWalkVerified,false);
  assert.equal(cmd('farm1','plan_workflow',{workflowKind:'farm_preview'}).status,'accepted');
  now += 30001;
  assert.equal(bridge.snapshot().layerEight.commandReason,'server_position_stale');
  assert.equal(cmd('farm2','plan_workflow',{workflowKind:'storage_preview'}).reason,'server_position_stale');
  assert.equal(cmd('stop','stop_movement').status,'ok','Stop always works with stale position');
  client.emit('move_player', { runtime_entity_id:123n, position:{x:9,y:64,z:10.5} });
  assert.equal(bridge.snapshot().layerEight.commandEligible,true);
  assert.equal(cmd('farm3','plan_workflow',{workflowKind:'storage_preview'}).status,'accepted');
  assert.equal(bridge.snapshot().layerEight.autonomousGameplayReady,false);
  assert.equal(client.sent.length,0);
  bridge.stop();
  assert.equal(bridge.snapshot().layerEight.stage,'disconnected');
});


test('server correction packet rotation updates yaw in the authenticated session',()=>{
  const client=new Client();
  const bridge=new BedrockGameplayBridge(client).start();
  initialized(client,bridge);
  client.emit('correct_player_move_prediction',{
    position:origin,rotation:{x:12,z:135},tick:105n
  });
  assert.equal(bridge.pitch,12);
  assert.equal(bridge.yaw,135);
  bridge.stop();
});


test('respawn waits four seconds before the first Bedrock handshake and accepts zero runtime IDs', () => {
  let now = 1000;
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client, { clock: () => now }).start();
  initialized(client, bridge);
  client.emit('update_attributes', { runtime_entity_id: 123n,
    attributes: [{ name: 'minecraft:health', current: 0 }] });
  assert.equal(bridge.snapshot().respawnRecovery.state, 'dead_waiting_for_server');
  client.emit('respawn', { runtime_entity_id: 0n, state: 0, position: origin });
  assert.equal(client.sent.length, 0);
  client.emit('respawn', { runtime_entity_id: '0', state: 1,
    position: { x: 12.5, y: 70, z: 8.5 } });
  assert.equal(client.sent.length, 0, 'early ReadyToSpawn does not bypass the delay');
  now += 3999;
  assert.equal(bridge.tickRespawnRecovery(), false);
  assert.equal(client.sent.length, 0);
  now += 1;
  assert.equal(bridge.tickRespawnRecovery(), true);
  assert.deepEqual(client.sent.map(packet => packet.packet), ['respawn', 'player_action']);
  assert.equal(client.sent[0].value.state, 2);
  assert.equal(client.sent[1].value.action, 'respawn');
  assert.equal(bridge.snapshot().respawnRecovery.state, 'respawn_action_sent');
  client.emit('update_attributes', { runtime_entity_id: 123n,
    attributes: [{ name: 'minecraft:health', current: 20 }] });
  assert.equal(bridge.snapshot().respawnRecovery.state, 'alive');
  assert.equal(bridge.snapshot().respawnRecovery.recovered, 1);
  assert.deepEqual(bridge.snapshot().position, { x: 12.5, y: 70, z: 8.5 });
  bridge.stop();
});

test('manual immediate respawn bypasses retry delay but preserves the server handshake', () => {
  let now = 1000;
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client, { clock: () => now }).start();
  initialized(client, bridge);
  client.emit('update_attributes', { runtime_entity_id: 123n,
    attributes: [{ name: 'minecraft:health', current: 0 }] });

  const early = bridge.execute({ version: 'minepilot.gameplay.v1',
    requestId: 'manual-respawn-early', action: 'immediate_respawn' });
  assert.deepEqual(early, { status: 'accepted',
    reason: 'immediate_respawn_waiting_for_server_state', awaitingServerConfirmation: true });
  assert.equal(client.sent.length, 0);

  // The pending request is dispatched automatically when server state arrives.
  client.emit('respawn', { runtime_entity_id: 123n, state: 0, position: origin });
  assert.deepEqual(client.sent.map(packet => packet.packet), ['respawn']);
  assert.equal(client.sent[0].value.state, 2);

  // The server must still confirm its spawned state before PlayerAction(respawn).
  client.emit('respawn', { runtime_entity_id: 123n, state: 1, position: origin });
  assert.deepEqual(client.sent.map(packet => packet.packet), ['respawn', 'player_action']);
  assert.equal(client.sent[1].value.action, 'respawn');
  bridge.stop();
});

test('respawn recovery preserves server spawn packets that arrive before zero-health attributes', () => {
  let now = 1000;
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client, { clock: () => now }).start();
  initialized(client, bridge);

  // Exercise the alternate event order: spawn-state packets first, then health=0.
  client.emit('respawn', { runtime_entity_id: 123n, state: 0, position: origin });
  client.emit('respawn', { runtime_entity_id: 123n, state: 1,
    position: { x: 14.5, y: 70, z: 9.5 } });
  assert.deepEqual(client.sent.map(packet => packet.packet), ['respawn']);
  client.emit('update_attributes', { runtime_entity_id: 123n,
    attributes: [{ name: 'minecraft:health', current: 0 }] });

  const recovery = bridge.snapshot().respawnRecovery;
  assert.equal(recovery.state, 'client_ready_sent');
  assert.equal(recovery.serverState, 1);
  assert.deepEqual(recovery.position, { x: 14.5, y: 70, z: 9.5 });

  now += 4000;
  assert.equal(bridge.tickRespawnRecovery(), true);
  assert.deepEqual(client.sent.map(packet => packet.packet), ['respawn', 'player_action']);
  client.emit('update_attributes', { runtime_entity_id: 123n,
    attributes: [{ name: 'minecraft:health', current: 20 }] });
  assert.equal(bridge.snapshot().respawnRecovery.state, 'alive');
  assert.equal(bridge.snapshot().respawnRecovery.recovered, 1);
  bridge.stop();
});

test('respawn recovery handles repeated deaths and runtime ID changes without a lifetime cap', () => {
  let now = 1000;
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client, { clock: () => now }).start();
  initialized(client, bridge);
  const cycles = [
    { stateZeroId: 0n, stateOneId: 456n, x: 12.5 },
    { stateZeroId: 789n, stateOneId: 789n, x: 13.5 },
    { stateZeroId: 0n, stateOneId: 0n, x: 14.5 },
    { stateZeroId: 901n, stateOneId: 902n, x: 15.5 }
  ];
  let recovered = 0;
  for (const cycle of cycles) {
    client.emit('set_health', { health: 0 });
    assert.equal(bridge.snapshot().respawnRecovery.state, 'dead_waiting_for_server');
    client.emit('respawn', { runtime_entity_id: cycle.stateZeroId, state: 0,
      position: { x: cycle.x, y: 70, z: 8.5 } });
    client.emit('respawn', { runtime_entity_id: cycle.stateOneId, state: 1,
      position: { x: cycle.x, y: 70, z: 8.5 } });
    const before = client.sent.length;
    now += 3999;
    bridge.tickRespawnRecovery();
    assert.equal(client.sent.length, before);
    now += 1;
    bridge.tickRespawnRecovery();
    const activeId = cycle.stateOneId === 0n ? bridge.self : cycle.stateOneId.toString();
    assert.equal(bridge.self, activeId);
    const action = client.sent.filter(item => item.packet === 'player_action').at(-1);
    assert.ok(action);
    assert.equal(action.value.runtime_entity_id, BigInt(activeId));
    assert.equal(bridge.snapshot().respawnRecovery.state, 'respawn_action_sent');
    client.emit('set_health', { health: 20 });
    recovered++;
    assert.equal(bridge.snapshot().respawnRecovery.state, 'alive');
    assert.equal(bridge.snapshot().respawnRecovery.recovered, recovered);
  }
  assert.equal(bridge.snapshot().respawnRecovery.deaths, 4);
  assert.equal(bridge.snapshot().respawnRecovery.actionRequests, 4);
  bridge.stop();
});

test('respawn retries continue beyond three attempts with capped exponential backoff', () => {
  let now = 1000;
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client, { clock: () => now }).start();
  initialized(client, bridge);
  client.emit('set_health', { health: 0 });
  client.emit('respawn', { runtime_entity_id: 0n, state: 0, position: origin });
  client.emit('respawn', { runtime_entity_id: 0n, state: 1, position: origin });
  assert.equal(bridge.snapshot().respawnRecovery.actionRequests, 0);
  now += 4000;
  bridge.tickRespawnRecovery();
  assert.equal(bridge.snapshot().respawnRecovery.actionRequests, 1);
  for (const [index, delay] of [1800, 3600, 7200, 10000].entries()) {
    now += delay;
    bridge.tickRespawnRecovery();
    assert.equal(bridge.snapshot().respawnRecovery.actionRequests, index + 2);
    const count = bridge.snapshot().respawnRecovery.actionRequests;
    bridge.tickRespawnRecovery();
    assert.equal(bridge.snapshot().respawnRecovery.actionRequests, count);
  }
  assert.equal(bridge.snapshot().respawnRecovery.error, null);
  client.emit('set_health', { health: 20 });
  assert.equal(bridge.snapshot().respawnRecovery.state, 'alive');
  bridge.stop();
});

test('respawn restores an active Follow plan only after server health recovery', () => {
  let now = 1000, autonomous = true, replanned = 0, restarted = 0;
  const client = new Client();
  const layerTwo = {
    reset() {},
    snapshot() { return {}; },
    preview() { return { goal: 'follow', targetName: 'Friend' }; },
    cancel() {},
    follow(name) { assert.equal(name, 'Friend'); replanned++; return { status: 'accepted' }; }
  };
  const autonomy = {
    snapshot() { return { active: autonomous }; },
    stop() { autonomous = false; },
    enable(world, options) {
      assert.equal(options.confirmed, true);
      restarted++; autonomous = true;
      return { status: 'accepted', reason: 'bounded_follow_autonomy_started' };
    }
  };
  const movement = { stop() {}, stopPresence() {}, startPresence() {} };
  const bridge = new BedrockGameplayBridge(client, { clock: () => now, layerTwo, autonomy, movement }).start();
  initialized(client, bridge);
  // startGame resets optional runtimes; explicitly enable the fake Follow task
  // after initialization to model a user-enabled task at the moment of death.
  autonomous = true;
  client.emit('set_health', { health: 0 });
  assert.equal(bridge.snapshot().respawnRecovery.resumeTask.goal, 'follow');
  assert.equal(autonomous, false);
  client.emit('respawn', { runtime_entity_id: 0n, state: 0, position: origin });
  client.emit('respawn', { runtime_entity_id: 0n, state: 1, position: origin });
  now += 4000;
  bridge.tickRespawnRecovery();
  assert.equal(replanned, 0);
  client.emit('set_health', { health: 20 });
  assert.equal(replanned, 1);
  assert.equal(restarted, 1);
  assert.equal(autonomous, true);
  assert.equal(bridge.snapshot().respawnRecovery.resumeResult, 'autonomous_task_resumed');
  bridge.stop();
});

test('spawn completes loading gate exactly once and does not claim combat/physics readiness', () => {
  const client=new Client();
  const bridge=new BedrockGameplayBridge(client).start();
  client.emit('start_game',{...start,player_gamemode:'fallback',world_gamemode:'survival',difficulty:2});
  client.emit('respawn',{runtime_entity_id:123n,state:1,
    position:{x:8.5,y:65,z:10.5}});
  assert.equal(client.sent.length,1);
  assert.equal(client.sent[0].packet,'respawn');
  assert.equal(client.sent[0].value.state,2);
  assert.equal(bridge.snapshot().position.y,65);
  client.emit('spawn');
  client.emit('level_chunk',{x:0,z:0,dimension:0});
  assert.deepEqual(client.sent.slice(-2).map(x=>x.packet),
    ['serverbound_loading_screen','serverbound_loading_screen']);
  assert.deepEqual(client.sent.slice(-2).map(x=>x.value.type),[1,2]);
  client.emit('spawn');
  assert.equal(client.sent.length,3,'duplicate spawn does not resend loading');
  const snap=bridge.snapshot();
  assert.equal(snap.serverGameMode,'survival');
  assert.equal(snap.difficulty,2);
  assert.equal(snap.spawnHandshake.respawnAcknowledged,1);
  assert.equal(snap.spawnHandshake.loadingPacketsSent,2);
  assert.equal(snap.spawnHandshake.loadingCompleted,true);
  assert.equal(snap.blocksDecoded,false);
  bridge.stop();
  assert.equal(client.listenerCount('respawn'),0);
});

test('player game modes are observed but never altered, and other players cannot spoof local mode',()=>{
  const client=new Client();
  const bridge=new BedrockGameplayBridge(client).start();
  client.emit('start_game',{...start,player_gamemode:'creative',world_gamemode:'survival'});
  client.emit('spawn');
  assert.equal(bridge.snapshot().serverGameMode,'creative');
  client.emit('update_player_game_type',{gamemode:'survival',player_unique_id:999n});
  assert.equal(bridge.snapshot().serverGameMode,'creative');
  client.emit('set_player_game_type',{gamemode:'survival'});
  assert.equal(bridge.snapshot().serverGameMode,'survival');
  client.emit('change_dimension',{dimension:1});
  assert.equal(bridge.snapshot().spawnHandshake.loadingCompleted,false);
  client.emit('spawn');
  assert.equal(bridge.snapshot().spawnHandshake.loadingPacketsSent,2);
  bridge.stop();
});

test('spawn frame only writes handshake packets; no automatic walking/mining occurs',()=>{
  const client=new Client();
  const bridge=new BedrockGameplayBridge(client).start();
  client.emit('start_game',start);
  client.emit('spawn');
  assert.deepEqual(client.sent.map(x=>x.packet),
    ['serverbound_loading_screen','serverbound_loading_screen']);
  assert.equal(client.sent.some(x=>x.packet==='player_auth_input'),false);
  bridge.stop();
});


test('pinned Bedrock 1.26.60 serializer accepts spawn completion and respawn acknowledgement frames',()=>{
  const {createSerializer}=require('bedrock-protocol/src/transforms/serializer');
  const codec=createSerializer('1.26.60');
  const frames=[
    {name:'respawn',params:{position:origin,state:2,runtime_entity_id:123n}},
    {name:'serverbound_loading_screen',params:{type:1}},
    {name:'serverbound_loading_screen',params:{type:2}}
  ];
  for(const frame of frames) {
    const encoded=codec.createPacketBuffer(frame);
    assert.ok(Buffer.isBuffer(encoded) && encoded.length>0,frame.name+' serializes');
  }
});


test('addon-derived follow priority is wired to same Xbox world without automatic movement', async()=>{
  const { LayerTwoPlanner } = await importGameplay('layer-two');
  const { BedrockMotionArbiter } = await importGameplay('addon-navigation');
  const client=new Client();
  const bridge=new BedrockGameplayBridge(client,{
    layerTwo:new LayerTwoPlanner(),
    addonNavigation:new BedrockMotionArbiter()
  }).start();
  initialized(client,bridge);
  client.emit('add_player',{
    runtime_entity_id:456n,username:'BuilderFriend',
    position:{x:14,y:64,z:10.5}
  });
  const follow=bridge.execute({version:'minepilot.gameplay.v1',
    requestId:'follow-addon',action:'plan_follow',playerName:'BuilderFriend'});
  assert.equal(follow.status,'accepted');
  assert.equal(bridge.snapshot().addonNavigation.owner,null,
    'unknown terrain may not claim a physical Follow route');
  assert.equal(bridge.snapshot().addonNavigation.state,'idle');
  assert.equal(bridge.snapshot().navigationRoute,undefined);
  assert.equal(bridge.snapshot().addonNavigation.executed,false);
  assert.equal(client.sent.some(s=>s.packet==='player_auth_input'),false);
  assert.equal(bridge.execute({version:'minepilot.gameplay.v1',requestId:'addon-stop',
    action:'stop_movement'}).status,'ok');
  assert.equal(bridge.snapshot().addonNavigation.owner,null);
  bridge.stop();
});


test('authority inferred from modern protocol, explicit rewind and new dimension reset',()=>{
  const client=new Client();
  const bridge=new BedrockGameplayBridge(client).start();
  client.emit('start_game',{...start,movement_authority:undefined,rewind_history_size:40});
  assert.equal(bridge.movementAuthority,2);
  assert.equal(bridge.snapshot().movementAuthoritySource,'protocol_1_26_default');
  client.emit('change_dimension',{dimension:1});
  assert.equal(bridge.movementAuthority,null);
  client.emit('start_game',{...start,movement_authority:undefined,rewind_history_size:0});
  assert.equal(bridge.movementAuthority,1);
  bridge.stop();
});


test('ODYSSEY read-only observation results survive the private IPC receipt boundary', t => {
  const dir = mkdtempSync(join(tmpdir(), 'minepilot-odyssey-observe-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const commandPath = join(dir, 'command.json'), receiptPath = join(dir, 'receipt.json');
  const layerThree = { reset() {}, snapshot: () => ({}), inventoryItems: () => ({ known: true, observedAt: 10000,
    counts: { 'minecraft:oak_log': 4 } }) };
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client, { commandPath, receiptPath, layerThree,
    clock: () => 10000 }).start();
  t.after(() => bridge.stop());
  initialized(client, bridge);
  // Keep the inventory snapshot time aligned with the bridge clock.
  const command = { version: 'minepilot.gameplay.v1', requestId: 'odyssey-1',
    action: 'odyssey_observe', confirmed: true, primitive: 'getLogsCount' };
  writeFileSync(commandPath, JSON.stringify(command));
  bridge.poll();
  const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
  assert.equal(receipt.status, 'ok');
  assert.equal(receipt.primitive, 'getLogsCount');
  assert.equal(receipt.result, 4);
  assert.equal(receipt.verifiedBy, 'server_inventory_content');
  assert.equal(receipt.readOnly, true);
  assert.equal(receipt.executed, false);
  bridge.stop();
});


test('native Level 1 inventory skill routes through the read-only executor', () => {
  const client = new Client();
  const layerThree = {
    reset() {},
    snapshot: () => ({}),
    inventoryItems: () => ({ known: true, observedAt: 10000, counts: {
      'minecraft:oak_log': 4, 'minecraft:stripped_oak_log': 2,
      'minecraft:oak_planks': 12, 'minecraft:birch_planks': 3
    } })
  };
  const bridge = new BedrockGameplayBridge(client, { layerThree, clock: () => 10000 }).start();
  initialized(client, bridge);
  // This test isolates the action dispatch; the production Layer 8 preflight
  // remains enabled and is exercised by the normal command lifecycle tests.
  bridge.layerEight = null;
  const result = bridge.executeCommand({
    version: 'minepilot.gameplay.v1', requestId: 'level1-count-logs',
    action: 'native_skill_start', skillId: 'count_logs'
  });
  assert.equal(result.status, 'ok');
  assert.equal(result.result, 6);
  assert.equal(result.primitive, 'getLogsCount');
  assert.equal(result.readOnly, true);
  assert.equal(result.executed, false);
  bridge.stop();
});

test('general gameplay start reconciles learning results and generic stop cannot take ownership', () => {
  const client = new Client();
  let agent = { active: false, goal: 'none', reason: 'gameplay_run_budget_exhausted', serverVerifiedSteps: 3 };
  let starts = 0, stops = 0;
  const gameplayAgent = {
    snapshot: () => ({ ...agent }),
    start(_world, options) {
      starts++;
      agent = { active: true, goal: options.goal, reason: 'running', serverVerifiedSteps: 0 };
      return { status: 'accepted', reason: 'started' };
    },
    stop(reason) {
      stops++;
      agent = { ...agent, active: false, reason };
      return { status: 'ok', reason };
    }
  };
  const bridge = new BedrockGameplayBridge(client, { gameplayAgent }).start();
  initialized(client, bridge);
  agent = { active: false, goal: 'none', reason: 'gameplay_run_budget_exhausted', serverVerifiedSteps: 3 };
  const engine = learningEngineFor(bridge);
  engine.activeRun = {
    taskId: 'safe_exploration', goal: 'explore', title: 'Safe exploration',
    steps: [], startedAt: 1, sessionId: 'test-session',
    requestedStop: false, owner: 'manual', seenActive: true
  };
  const start = bridge.execute({ version: 'minepilot.gameplay.v1', requestId: 'new-goal',
    action: 'agent_start', confirmed: true, goal: 'survive' });
  assert.equal(start.status, 'accepted');
  assert.equal(engine.activeRun, null);
  assert.equal(engine.recentRuns.at(-1).taskId, 'safe_exploration');
  assert.equal(engine.recentRuns.at(-1).outcome, 'verified');
  assert.equal(starts, 1);

  engine.activeRun = {
    taskId: 'safe_exploration', goal: 'explore', title: 'Safe exploration',
    steps: [], startedAt: 2, sessionId: 'test-session',
    requestedStop: false, owner: 'manual', seenActive: true
  };
  const beforeStops = stops;
  const stop = bridge.execute({ version: 'minepilot.gameplay.v1', requestId: 'wrong-stop',
    action: 'agent_stop' });
  assert.equal(stop.status, 'rejected');
  assert.equal(stop.reason, 'learning_task_owned_use_learning_stop');
  assert.equal(stops, beforeStops);
  bridge.stop();
});


test('StartGame inventory transaction negotiation is tracked without assuming a mode', () => {
  const enabledClient = new Client();
  const enabled = new BedrockGameplayBridge(enabledClient).start();
  enabledClient.emit('start_game', { ...start, enable_item_stack_net_manager: true });
  assert.equal(enabled.snapshot().itemStackNetManager, true);
  assert.equal(enabled.snapshot().inventoryTransactionMode, 'server_authoritative');
  assert.equal(enabled.snapshot().stackRequests.enabled, true);
  enabled.stop();

  const legacyClient = new Client();
  const legacy = new BedrockGameplayBridge(legacyClient).start();
  legacyClient.emit('start_game', { ...start, enable_item_stack_net_manager: false });
  assert.equal(legacy.snapshot().itemStackNetManager, false);
  assert.equal(legacy.snapshot().inventoryTransactionMode, 'legacy');
  assert.equal(legacy.snapshot().stackRequests.enabled, false);
  legacy.stop();

  const unknownClient = new Client();
  const unknown = new BedrockGameplayBridge(unknownClient).start();
  unknownClient.emit('start_game', start);
  assert.equal(unknown.snapshot().itemStackNetManager, null);
  assert.equal(unknown.snapshot().inventoryTransactionMode, 'unknown');
  assert.equal(unknown.snapshot().stackRequests.enabled, false);
  unknown.stop();
});


test('tool equip selects only a server-observed hotbar slot and waits for matching mob equipment', () => {
  let now = 1000;
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client, { clock: () => now }).start();
  initialized(client, bridge);
  bridge.layerThree = { reset() {}, snapshot: () => ({}), hotbarItems: () => ({ known: true, observedAt: now, slots: [
    { slot: 2, itemName: 'minecraft:iron_axe', count: 1, networkId: 7 },
    { slot: 5, itemName: 'minecraft:stone', count: 32, networkId: 9 }
  ] }) };
  const call = primitive => bridge.execute({ version: 'minepilot.gameplay.v1',
    requestId: 'equip-tool', action: 'odyssey_execute', primitive, args: {}, confirmed: true });
  const result = call('equipAxe');
  assert.equal(result.status, 'accepted');
  assert.equal(result.awaitingServerConfirmation, true);
  assert.deepEqual(client.sent.at(-1), { packet: 'player_hotbar',
    value: { selected_slot: 2, window_id: 0, select_slot: true } });
  assert.equal(bridge.snapshot().hotbarSelection.pending.status, 'awaiting_server_confirmation');
  client.emit('mob_equipment', { runtime_entity_id: 123n, selected_slot: 2, slot: 2,
    item: { network_id: 7, count: 1 } });
  assert.equal(bridge.snapshot().hotbarSelection.pending, null);
  assert.equal(bridge.snapshot().hotbarSelection.last.status, 'verified');
  assert.equal(bridge.snapshot().hotbarSelection.last.itemName, 'minecraft:iron_axe');
  client.emit('mob_equipment', { runtime_entity_id: 123n, selected_slot: 2, slot: 2,
    item: { network_id: 99, count: 1 } });
  assert.equal(bridge.snapshot().hotbarSelection.last.status, 'invalidated');
  assert.equal(bridge.snapshot().hotbarSelection.last.reason, 'server_equipment_changed');
  const retry = call('equipAxe');
  assert.equal(retry.status, 'accepted');
  assert.equal(retry.awaitingServerConfirmation, true);
  assert.equal(bridge.snapshot().hotbarSelection.pending.status, 'awaiting_server_confirmation');
  bridge.stop();
});

test('tool equip fails closed without fresh hotbar inventory or a matching tool', () => {
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client).start();
  initialized(client, bridge);
  bridge.layerThree = { reset() {}, snapshot: () => ({}), hotbarItems: () => ({ known: false, observedAt: null, slots: [] }) };
  const call = primitive => bridge.execute({ version: 'minepilot.gameplay.v1',
    requestId: 'equip-tool-blocked', action: 'odyssey_execute', primitive, args: {}, confirmed: true });
  assert.equal(call('equipPickaxe').reason, 'fresh_hotbar_inventory_required');
  bridge.layerThree = { reset() {}, snapshot: () => ({}), hotbarItems: () => ({ known: true, observedAt: Date.now(), slots: [] }) };
  assert.equal(call('equipPickaxe').reason, 'matching_tool_not_in_hotbar');
  assert.equal(client.sent.length, 0);
  bridge.stop();
});


test('player_hotbar slot changes invalidate a previously verified equipment receipt', () => {
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client, { clock: () => 10000 }).start();
  initialized(client, bridge);
  bridge.selectedHotbarSlot = 2;
  bridge.lastHotbarSelection = {
    status: 'verified', itemName: 'minecraft:iron_pickaxe',
    networkId: 7, slot: 2, verifiedAt: 9000
  };

  client.emit('player_hotbar', {
    window_id: 0, select_slot: true, selected_slot: 3
  });

  assert.equal(bridge.selectedHotbarSlot, 3);
  assert.equal(bridge.hotbarSelectionSnapshot().last.status, 'invalidated');
  assert.equal(bridge.hotbarSelectionSnapshot().last.reason, 'server_hotbar_slot_changed');
  bridge.stop();
});

test('unconfirmed hotbar selection times out and can be retried without claiming success', () => {
  let now = 1000;
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client, { clock: () => now }).start();
  initialized(client, bridge);
  bridge.layerThree = { reset() {}, snapshot: () => ({}), hotbarItems: () => ({ known: true, observedAt: 1000, slots: [
    { slot: 1, itemName: 'minecraft:stone_sword', count: 1, networkId: 15 }
  ] }) };
  const call = () => bridge.execute({ version: 'minepilot.gameplay.v1',
    requestId: 'equip-timeout', action: 'odyssey_execute',
    primitive: 'equipSword', args: {}, confirmed: true });
  assert.equal(call().status, 'accepted');
  now = 6001;
  assert.equal(bridge.snapshot().hotbarSelection.last.status, 'timed_out');
  assert.equal(bridge.snapshot().hotbarSelection.pending, null);
  assert.equal(call().status, 'accepted');
  assert.equal(client.sent.filter(x => x.packet === 'player_hotbar').length, 2);
  assert.equal(bridge.snapshot().hotbarSelection.last, null);
  bridge.stop();
});


test('world snapshots do not run intelligence decisions or update navigation intents', () => {
  const client = new Client();
  let decisions = 0;
  let navigationUpdates = 0;
  const intelligence = {
    reset() {},
    snapshot: () => ({ decisionCount: decisions }),
    decide() { decisions++; return { decisionCount: decisions }; },
    shouldEmergencyStop: () => false,
    noteOutcome() {}
  };
  const addonNavigation = {
    reset() {},
    snapshot: () => ({ state: 'idle', reason: 'no_live_intent', executed: false }),
    request() { return { accepted: true }; },
    release() {},
    update() {
      navigationUpdates++;
      return { state: 'idle', reason: 'no_live_intent', executed: false };
    }
  };
  const bridge = new BedrockGameplayBridge(client, { intelligence, addonNavigation }).start();
  initialized(client, bridge);

  bridge.snapshot();
  bridge.snapshot();
  assert.equal(decisions, 0);
  assert.equal(navigationUpdates, 0);

  bridge.tickControlPlane();
  assert.equal(decisions, 1);
  assert.equal(navigationUpdates, 1);
  bridge.stop();
});


test('bridge mirrors full Bedrock inventory content and incremental slots without refreshing snapshot age', () => {
  let now = 1000;
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client, { clock: () => now }).start();
  initialized(client, bridge);
  client.emit('item_registry', { itemstates: [
    { runtime_id: 5, name: 'minecraft:oak_log' },
    { runtime_id: 8, name: 'minecraft:stick' }
  ] });
  const empty = () => ({ network_id: 0, count: 0, metadata: 0,
    has_stack_id: false, block_runtime_id: 0 });
  const items = Array.from({ length: 36 }, empty);
  items[0] = { network_id: 5, count: 4, metadata: 0, has_stack_id: true,
    stack_id: 22, block_runtime_id: 0 };
  client.emit('inventory_content', { window_id: 0, input: items,
    container: { container_id: 'hotbar_and_inventory' }, storage_item: empty() });
  let snapshot = bridge.snapshot();
  assert.equal(snapshot.inventory.player.known, true);
  assert.equal(snapshot.inventory.player.fresh, true);
  assert.equal(snapshot.inventory.player.items[0].itemName, 'minecraft:oak_log');
  assert.equal(snapshot.inventory.player.items[0].stackId, 22);
  assert.equal(odysseyCapabilityStates(bridge, {
    worldReady: true, localNavigationReady: false, skills: []
  }).inventory_read.state, 'ready');

  now = 20000;
  client.emit('inventory_slot', { window_id: 0, slot: 0,
    item: { network_id: 5, count: 3, metadata: 0, has_stack_id: true,
      stack_id: 23, block_runtime_id: 0 } });
  snapshot = bridge.snapshot();
  assert.equal(snapshot.inventory.player.fresh, false,
    'an incremental slot update must not renew the complete inventory snapshot');
  assert.equal(snapshot.inventory.player.items[0].stackId, 23);
  assert.equal(odysseyCapabilityStates(bridge, {
    worldReady: true, localNavigationReady: false, skills: []
  }).inventory_read.state, 'partial');
  bridge.stop();
});


test('1.26.60 subchunk batches decode center-relative offsets and all-air results', () => {
  const terrain = new BedrockTerrainCache();
  terrain.reset(0);
  terrain.setRegistry(new Map([[0, { name: 'minecraft:air', boundingBox: 'empty' }]]));
  const payload = Buffer.from([9, 1, 5, 1, 0]);
  const decoded = terrain.subChunk({
    dimension: 0,
    center: { x: 3, y: 4, z: 2 },
    entries: [{
      sub_chunk_pos_offset: { x: 1, y: 1, z: 1 },
      result: 1,
      payload
    }, {
      sub_chunk_pos_offset: { x: 0, y: 2, z: 0 },
      result: 6
    }]
  });
  assert.equal(decoded, 2);
  assert.equal(terrain.snapshot().decodedSections, 2);
  assert.equal(terrain.blockId(0, 64, 80, 48), 0,
    'center plus relative offset resolves the expected subchunk column');
  assert.equal(terrain.blockName(0, 64, 80, 48), 'minecraft:air');
  assert.equal(terrain.blockId(0, 48, 96, 32), 0,
    'SuccessAllAir uses the registry air runtime ID without an absent payload');
});

test('the live bridge forwards official subchunk packets into its terrain cache', () => {
  const client = new Client();
  const terrain = new BedrockTerrainCache();
  const bridge = new BedrockGameplayBridge(client, {
    terrain,
    registryResolver: () => new Map([[0, { name: 'minecraft:air', boundingBox: 'empty' }]])
  }).start();
  client.emit('start_game', start);
  client.emit('spawn');
  client.emit('subchunk', {
    dimension: 0,
    center: { x: 0, y: 4, z: 0 },
    entries: [{
      sub_chunk_pos_offset: { x: 0, y: 0, z: 0 },
      result: 1,
      payload: Buffer.from([9, 1, 4, 1, 0])
    }]
  });
  assert.equal(bridge.snapshot().terrain.decodedSections, 1);
  assert.equal(bridge.snapshot().terrain.collisionClassificationReady, true);
  bridge.stop();
});

test('vanilla runtime registry refuses hashed IDs but retains known states beside custom definitions', () => {
  const { createVanillaRuntimeRegistry, clearRuntimeRegistryCache } =
    require('./bedrock-runtime-registry.cjs');
  clearRuntimeRegistryCache();
  const load = () => ({ blocks: [
    { minStateId: 0, maxStateId: 1000, name: 'air', boundingBox: 'empty' }
  ] });
  const hashedRegistry = createVanillaRuntimeRegistry({
    server_version: '1.26.66.1', block_network_ids_are_hashes: true
  });
  assert.ok(hashedRegistry instanceof Map);
  assert.equal(hashedRegistry.get((-2144268767) >>> 0).name, 'minecraft:stone');
  // This fixture loader is intentionally synthetic. Real production
  // registries are sourced from the pinned palette and fail closed on custom IDs.
  const customRegistry = createVanillaRuntimeRegistry({
    server_version: '1.26.60',
    block_properties: [{ name: 'custom:example', states: {} }]
  }, load);
  assert.equal(customRegistry.size, 1001);
  assert.equal(customRegistry.get(0).name, 'minecraft:air');
  assert.equal(customRegistry.get(1001), undefined,
    'custom states without a verified numeric mapping remain unknown');
  clearRuntimeRegistryCache();
});


test('Bedrock 1.26.60 skeleton chunks trigger a bounded and deduplicated local subchunk request', () => {
  let now = 1000;
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client, { clock: () => now }).start();
  client.emit('start_game', { ...start, player_position: { x: 33.25, y: 70.5, z: -17.75 } });
  const header = { x: 2, z: -2, dimension: 0, sub_chunk_count: 0xffffffff };
  client.emit('level_chunk', header);
  const request = client.sent.find(item => item.packet === 'subchunk_request');
  assert.ok(request, 'skeleton chunk requests actual block subchunks');
  assert.equal(request.value.dimension, 0);
  assert.deepEqual(request.value.origin, { x: 2, y: 4, z: -2 });
  assert.deepEqual(request.value.requests, [
    { x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 },
    { x: 0, y: 1, z: 0 }, { x: 0, y: -2, z: 0 },
    { x: 0, y: 2, z: 0 }
  ]);
  assert.equal(bridge.snapshot().subchunkRequestsSent, 1);
  client.emit('level_chunk', header);
  assert.equal(client.sent.filter(item => item.packet === 'subchunk_request').length, 1,
    'repeated skeleton chunk headers do not flood the server');
  now += 15001;
  client.emit('level_chunk', header);
  assert.equal(client.sent.filter(item => item.packet === 'subchunk_request').length, 2,
    'a new request can be retried after the cooldown');
  bridge.stop();
});

test('subchunk request packet shape is accepted by the pinned Bedrock 1.26.60 serializer', () => {
  const { createSerializer } = require('bedrock-protocol/src/transforms/serializer');
  const serializer = createSerializer('1.26.60');
  const buffer = serializer.createPacketBuffer({
    name: 'subchunk_request',
    params: {
      dimension: 0,
      requests: [{ x: 0, y: -2, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 2, z: 0 }],
      origin: { x: 2, y: 4, z: -2 }
    }
  });
  assert.ok(Buffer.isBuffer(buffer) && buffer.length > 10);
});


test('single-block placement requires Bedrock operator permission, observed air, acknowledgement and block-update proof', () => {
  const client = new Client();
  let blockName = 'minecraft:air';
  const terrain = {
    reset() {}, levelChunk() {},
    blockName(dimension, x, y, z) {
      return dimension === 0 && x === 8 && y === 64 && z === 10 ? blockName : null;
    },
    updateBlock() {},
    snapshot() { return { decodedSections: 1, registryEntries: 1 }; }
  };
  const bridge = new BedrockGameplayBridge(client, { terrain }).start();
  client.emit('start_game', {
    ...start, entity_id: 321n, enable_commands: true, permission_level: 'operator'
  });
  client.emit('spawn');
  client.emit('level_chunk', { x: 0, z: 0, dimension: 0 });
  const result = bridge.execute({
    version: 'minepilot.gameplay.v1', requestId: 'place-one',
    action: 'odyssey_execute', primitive: 'placeBlock', confirmed: true,
    args: { position: { x: 8, y: 64, z: 10 }, blockId: 'stone' }
  });
  assert.equal(result.status, 'accepted');
  const request = client.sent.find(packet => packet.packet === 'command_request');
  assert.ok(request);
  assert.equal(request.value.command, 'setblock 8 64 10 minecraft:stone keep');
  assert.equal(request.value.origin.type, 'Player');
  assert.equal(request.value.origin.player_entity_id, 321n);
  assert.equal(request.value.internal, false);
  assert.equal(request.value.version, 'Latest');

  client.emit('command_output', {
    origin: { request_id: request.value.origin.request_id },
    success_count: 1, output: [{ success: true }]
  });
  assert.equal(bridge.snapshot().blockPlacement.state, 'awaiting_server_confirmation');
  assert.equal(bridge.snapshot().blockPlacement.serverAcknowledged, true);
  assert.equal(bridge.snapshot().blockPlacement.serverObserved, false);

  blockName = 'minecraft:stone';
  client.emit('update_block', {
    position: { x: 8, y: 64, z: 10 }, block_runtime_id: 3317, layer: 0
  });
  assert.equal(bridge.snapshot().blockPlacement.status, 'ok');
  assert.equal(bridge.snapshot().blockPlacement.serverObserved, true);
  assert.equal(bridge.snapshot().blockPlacement.reason, 'block_placed_and_server_observed');
  bridge.stop();
});

test('single-block placement rejects non-operator and occupied targets without sending commands', () => {
  for (const permission of ['member', 'operator']) {
    const client = new Client();
    const terrain = {
      reset() {}, levelChunk() {}, updateBlock() {},
      blockName() { return permission === 'operator' ? 'minecraft:stone' : 'minecraft:air'; },
      snapshot() { return { decodedSections: 1, registryEntries: 1 }; }
    };
    const bridge = new BedrockGameplayBridge(client, { terrain }).start();
    client.emit('start_game', {
      ...start, entity_id: 321n, enable_commands: true, permission_level: permission
    });
    client.emit('spawn');
    client.emit('level_chunk', { x: 0, z: 0, dimension: 0 });
    const result = bridge.execute({
      version: 'minepilot.gameplay.v1', requestId: 'place-guard',
      action: 'odyssey_execute', primitive: 'placeBlock', confirmed: true,
      args: { position: { x: 8, y: 64, z: 10 }, blockId: 'stone' }
    });
    assert.equal(result.status, 'rejected');
    assert.equal(result.reason, permission === 'operator'
      ? 'target_must_be_observed_air' : 'bedrock_operator_command_permission_required');
    assert.equal(client.sent.some(packet => packet.packet === 'command_request'), false);
    bridge.stop();
  }
});

test('block placement Bedrock command packet serializes against the pinned 1.26.60 protocol schema', () => {
  const { createSerializer } = require('bedrock-protocol/src/transforms/serializer');
  const serializer = createSerializer('1.26.60');
  const buffer = serializer.createPacketBuffer({
    name: 'command_request',
    params: {
      command: 'setblock 8 64 10 minecraft:stone keep',
      origin: {
        type: 'Player', uuid: '123e4567-e89b-42d3-a456-426614174000',
        request_id: '123e4567-e89b-42d3-a456-426614174001',
        player_entity_id: 321n
      },
      internal: false, version: 'Latest'
    }
  });
  assert.ok(Buffer.isBuffer(buffer) && buffer.length > 20);
});

test('Bedrock crafting dispatch requires exact server recipe, stack response and fresh inventory postcondition', async () => {
  let now = 1000;
  let currentInventory = {
    known: true, fresh: true, fullSnapshotFresh: true, registryKnown: true,
    unresolvedItemCount: 0, revision: 10, generation: 1, observedAt: now,
    items: [
      { slot: 0, itemName: 'minecraft:oak_log', count: 1, empty: false },
      { slot: 1, itemName: 'minecraft:oak_planks', count: 0, empty: false }
    ]
  };
  const inventoryLedger = {
    reset() {},
    observeItemRegistry() {},
    observeContent() {},
    playerInventory() { return currentInventory; },
    snapshot() { return { player: currentInventory, windows: [] }; }
  };
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client, {
    clock: () => now, inventoryLedger
  }).start();
  client.emit('start_game', { ...start, enable_item_stack_net_manager: true });
  client.emit('spawn');
  client.emit('level_chunk', { x: 0, z: 0, dimension: 0 });
  client.emit('item_registry', { itemstates: [
    { runtime_id: 1, name: 'minecraft:oak_log' },
    { runtime_id: 2, name: 'minecraft:oak_planks' }
  ] });
  client.emit('crafting_data', { clear_recipes: true, shaped_recipes: [], shapeless_recipes: [{
    recipe_id: 'minecraft:oak_planks',
    network_id: 42,
    input: [{ type: 1, descriptor_type: 'name', name: 'minecraft:oak_log', metadata: 0, count: 1 }],
    output: [{ network_id: 2, count: 4, metadata: 0 }],
    block: 'crafting_table'
  }] });

  const result = bridge.execute({
    version: 'minepilot.gameplay.v1', requestId: 'craft-one',
    action: 'odyssey_execute', primitive: 'craftRecipe', confirmed: true,
    args: { resultItem: 'minecraft:oak_planks', timesCrafted: 1 }
  });
  assert.equal(result.status, 'accepted');
  assert.equal(result.awaitingServerConfirmation, true);
  const packet = client.sent.find(item => item.packet === 'item_stack_request');
  assert.ok(packet);
  assert.deepEqual(packet.value.requests[0].actions[0], {
    type_id: 'craft_recipe', legacy_type_id: 12,
    recipe_network_id: 42, times_crafted: 1
  });

  client.emit('item_stack_response', { responses: [{ request_id: -1, status: 'ok' }] });
  await Promise.resolve();
  now = 1010;
  currentInventory = {
    ...currentInventory, revision: 11, observedAt: now,
    items: [
      { slot: 0, itemName: 'minecraft:oak_log', count: 0, empty: false },
      { slot: 1, itemName: 'minecraft:oak_planks', count: 4, empty: false }
    ]
  };
  client.emit('inventory_content', { window_id: 0, container: { container_id: 'hotbar_and_inventory' }, input: [] });
  const crafting = bridge.snapshot().crafting;
  assert.equal(crafting.status, 'ok');
  assert.equal(crafting.reason, 'craft_response_and_inventory_verified');
  assert.equal(crafting.serverAcknowledged, true);
  assert.equal(crafting.inventoryVerified, true);
  bridge.stop();
});

test('Bedrock crafting completes when the server confirms output through slot deltas only', async () => {
  let now = 1000;
  let currentInventory = {
    known: true, fresh: true, fullSnapshotFresh: true, registryKnown: true,
    unresolvedItemCount: 0, revision: 10, generation: 1, observedAt: now,
    items: [
      { slot: 0, itemName: 'minecraft:oak_log', count: 1, empty: false },
      { slot: 1, itemName: 'minecraft:oak_planks', count: 0, empty: true }
    ]
  };
  const inventoryLedger = {
    reset() {}, observeItemRegistry() {}, observeContent() {}, observeSlot() {},
    playerInventory() { return currentInventory; },
    snapshot() { return { player: currentInventory, windows: [] }; }
  };
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client, { clock: () => now, inventoryLedger }).start();
  client.emit('start_game', { ...start, enable_item_stack_net_manager: true });
  client.emit('spawn');
  client.emit('level_chunk', { x: 0, z: 0, dimension: 0 });
  client.emit('item_registry', { itemstates: [
    { runtime_id: 1, name: 'minecraft:oak_log' },
    { runtime_id: 2, name: 'minecraft:oak_planks' }
  ] });
  client.emit('crafting_data', { clear_recipes: true, shaped_recipes: [], shapeless_recipes: [{
    recipe_id: 'minecraft:oak_planks', network_id: 42,
    input: [{ type: 1, descriptor_type: 'name', name: 'minecraft:oak_log', metadata: 0, count: 1 }],
    output: [{ network_id: 2, count: 4, metadata: 0 }], block: 'crafting_table'
  }] });
  const result = bridge.execute({
    version: 'minepilot.gameplay.v1', requestId: 'craft-slot-delta',
    action: 'odyssey_execute', primitive: 'craftRecipe', confirmed: true,
    args: { resultItem: 'minecraft:oak_planks' }
  });
  assert.equal(result.status, 'accepted');
  client.emit('item_stack_response', { responses: [{ request_id: -1, status: 'ok' }] });
  await Promise.resolve();
  now = 1010;
  currentInventory = {
    ...currentInventory, revision: 11, observedAt: 1000,
    items: [
      { slot: 0, itemName: 'minecraft:oak_log', count: 0, empty: true },
      { slot: 1, itemName: 'minecraft:oak_planks', count: 4, empty: false }
    ]
  };
  client.emit('inventory_slot', { window_id: 0, slot: 0,
    item: { network_id: 0, count: 0, metadata: 0, has_stack_id: false } });
  assert.equal(bridge.snapshot().crafting.status, 'ok');
  assert.equal(bridge.snapshot().crafting.inventoryVerified, true);
  assert.equal(bridge.snapshot().crafting.reason, 'craft_response_and_inventory_verified');
  bridge.stop();
});

test('Bedrock crafting rejects unsupported recipe, stale inventory and unnegotiated stack transactions', () => {
  const client = new Client();
  let currentInventory = {
    known: true, fresh: false, fullSnapshotFresh: false, registryKnown: true,
    unresolvedItemCount: 0, revision: 1, generation: 1, observedAt: 1000, items: []
  };
  const inventoryLedger = {
    reset() {}, observeItemRegistry() {}, observeContent() {},
    playerInventory() { return currentInventory; },
    snapshot() { return { player: currentInventory, windows: [] }; }
  };
  const bridge = new BedrockGameplayBridge(client, { inventoryLedger }).start();
  client.emit('start_game', { ...start, enable_item_stack_net_manager: false });
  client.emit('spawn');
  client.emit('level_chunk', { x: 0, z: 0, dimension: 0 });
  const result = bridge.execute({
    version: 'minepilot.gameplay.v1', requestId: 'craft-blocked',
    action: 'odyssey_execute', primitive: 'craftRecipe', confirmed: true,
    args: { resultItem: 'minecraft:oak_planks' }
  });
  assert.equal(result.status, 'rejected');
  assert.equal(result.reason, 'server_authoritative_inventory_not_negotiated');
  assert.equal(client.sent.some(item => item.packet === 'item_stack_request'), false);
  bridge.stop();

  currentInventory = { ...currentInventory, fresh: true, fullSnapshotFresh: true };
});


test('respawn does not resume movement when health arrives before the server spawn position', () => {
  let now = 1000;
  let starts = 0;
  const client = new Client();
  const movement = {
    startPresence() { starts++; },
    stopPresence() {},
    stop() {}
  };
  const bridge = new BedrockGameplayBridge(client, { clock: () => now, movement }).start();
  initialized(client, bridge);
  const startsBeforeDeath = starts;
  client.emit('set_health', { health: 0 });
  client.emit('respawn', { runtime_entity_id: 0n, state: 0,
    position: { x: 12.5, y: 70, z: 8.5 } });
  client.emit('set_health', { health: 20 });
  assert.equal(bridge.snapshot().respawnRecovery.state, 'dead_waiting_for_server');
  assert.equal(bridge.spawned, false);
  assert.equal(starts, startsBeforeDeath, 'health alone must not restart movement');

  client.emit('respawn', { runtime_entity_id: 456n, state: 1,
    position: { x: 18.5, y: 72, z: 4.5 } });
  assert.equal(bridge.snapshot().respawnRecovery.state, 'alive');
  assert.deepEqual(bridge.snapshot().position, { x: 18.5, y: 72, z: 4.5 });
  assert.equal(bridge.spawned, true);
  assert.equal(starts, startsBeforeDeath + 1);
  bridge.stop();
});

test('server returning to SearchingForSpawn restarts the correct respawn handshake stage', () => {
  let now = 1000;
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client, { clock: () => now }).start();
  initialized(client, bridge);
  client.emit('set_health', { health: 0 });
  client.emit('respawn', { runtime_entity_id: 0n, state: 0, position: origin });
  client.emit('respawn', { runtime_entity_id: 0n, state: 1, position: origin });
  now += 4000;
  bridge.tickRespawnRecovery();
  assert.equal(bridge.snapshot().respawnRecovery.actionRequests, 1);
  assert.equal(bridge.snapshot().respawnRecovery.state, 'respawn_action_sent');

  client.emit('respawn', { runtime_entity_id: 789n, state: 0,
    position: { x: 14.5, y: 70, z: 11.5 } });
  assert.equal(bridge.snapshot().respawnRecovery.state, 'dead_waiting_for_server');
  const sentBeforeRetry = client.sent.length;
  now += 1799;
  bridge.tickRespawnRecovery();
  assert.equal(client.sent.length, sentBeforeRetry);
  now += 1;
  bridge.tickRespawnRecovery();
  assert.equal(client.sent.at(-1).packet, 'respawn');
  assert.equal(bridge.snapshot().respawnRecovery.state, 'client_ready_sent');
  client.emit('respawn', { runtime_entity_id: 789n, state: 1,
    position: { x: 14.5, y: 70, z: 11.5 } });
  assert.equal(client.sent.at(-1).packet, 'player_action');
  assert.equal(bridge.snapshot().respawnRecovery.actionRequests, 2);
  bridge.stop();
});


test('movement readiness retries exact missing subchunk sections without bypassing collision safety', () => {
  let now = 1000;
  const client = new Client();
  const movement = {
    capability() { return 'unavailable'; },
    snapshot() { return { unknownCells: [
      { x: 40, y: 70, z: -20, reason: 'block_not_observed' },
      { x: 41, y: 70, z: -19, reason: 'block_not_observed' },
      { x: 8, y: 64, z: 10, reason: 'collision_mapping_unavailable' }
    ] }; },
    stop() {}, stopPresence() {}
  };
  const bridge = new BedrockGameplayBridge(client, { movement, clock: () => now }).start();
  client.emit('start_game', { ...start, player_position: { x: 8.5, y: 64, z: 10.5 } });
  client.emit('spawn');
  client.sent.length = 0;

  assert.equal(bridge.snapshot().movement, 'unavailable',
    'unknown terrain must continue to block movement');
  let requests = client.sent.filter(item => item.packet === 'subchunk_request');
  assert.equal(requests.length, 1, 'request the exact section containing the unknown block');
  assert.deepEqual(requests[0].value.requests, [
    { x: 2, y: 0, z: -2 }
  ]);

  bridge.snapshot();
  assert.equal(client.sent.filter(item => item.packet === 'subchunk_request').length, 1,
    'repeated status snapshots must respect the per-section retry backoff');
  now += 15001;
  bridge.snapshot();
  assert.equal(client.sent.filter(item => item.packet === 'subchunk_request').length, 2,
    'a still-missing section can be retried after its bounded backoff');
  bridge.stop();
});

test('live control loop actively runs terrain preflight and exposes its status', () => {
  const client = new Client();
  const movement = {
    capability() { return 'unavailable'; },
    snapshot() { return { unknownCells: [
      { x: 40, y: 70, z: -20, reason: 'block_not_observed' }
    ] }; },
    stop() {}, stopPresence() {}
  };
  const bridge = new BedrockGameplayBridge(client, { movement }).start();
  client.emit('start_game', { ...start, player_position: { x: 8.5, y: 64, z: 10.5 } });
  client.emit('spawn');
  client.sent.length = 0;
  bridge.tickControlPlane();
  const requests = client.sent.filter(item => item.packet === 'subchunk_request');
  assert.equal(requests.length, 1, 'control loop requests missing terrain without waiting for UI polling');
  const status = bridge.snapshot().terrainCheck;
  assert.equal(status.ready, false);
  assert.equal(status.state, 'blocked', 'the request is not treated as proof that terrain arrived');
  assert.equal(status.reason, 'terrain_observation_incomplete');
  bridge.stop();
});
test('responsive IPC polling is decoupled from the slower gameplay safety loop', () => {
  const client = new Client();
  const intervals = [];
  const cleared = [];
  const bridge = new BedrockGameplayBridge(client, {
    commandPath: '/tmp/minepilot-command.json', receiptPath: '/tmp/minepilot-receipt.json',
    commandPollMs: 25, controlTickMs: 100,
    setInterval: (fn, ms) => { const handle = { fn, ms }; intervals.push(handle); return handle; },
    clearInterval: handle => cleared.push(handle)
  }).start();
  assert.deepEqual(intervals.map(item => item.ms), [25, 100]);
  assert.equal(bridge.commandPollMs, 25);
  assert.equal(bridge.controlTickMs, 100);
  bridge.stop();
  assert.equal(cleared.length, 2);
});

test('IPC polling interval is clamped to a safe range', () => {
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client, { commandPollMs: 1, controlTickMs: 1 });
  assert.equal(bridge.commandPollMs, 10);
  assert.equal(bridge.controlTickMs, 50);
  bridge.stop();
});

test('manual input mailbox persists held intent until terrain is ready and clears on release or expiry', () => {
  const directory = mkdtempSync(join(tmpdir(), 'minepilot-manual-input-'));
  const manualInputPath = join(directory, 'manual-input-state.json');
  let now = 1000;
  let ready = false;
  let attempts = 0;
  let releases = 0;
  let applied = null;
  let refreshes = 0;
  let refreshResult = { status: 'accepted' };
  const movement = {
    capability: () => ready ? 'ready' : 'unavailable',
    refreshManualHold() { refreshes++; return refreshResult; },
    releaseManual() { releases++; }
  };
  const bridge = new BedrockGameplayBridge(new Client(), {
    manualInputPath,
    movement,
    clock: () => now
  });
  bridge.execute = command => {
    attempts++;
    if (!ready) return { status: 'rejected', reason: 'terrain_not_fully_observed' };
    applied = command;
    return { status: 'accepted', reason: 'movement_controls_applied' };
  };
  const writeState = state => writeFileSync(manualInputPath, JSON.stringify(state));
  try {
    writeState({
      version: 'minepilot.manual-input.v1',
      requestId: 'hold-one',
      active: true,
      expiresAt: 2400,
      mode: 'vector',
      ticks: 8,
      motionX: 0.6,
      motionY: 0.2,
      jump: false,
      sprint: true,
      sneak: false
    });

    bridge.pollManualInput();
    assert.equal(bridge.snapshot().manualInput.status, 'waiting');
    assert.equal(bridge.snapshot().manualInput.reason, 'terrain_not_fully_observed');
    assert.equal(existsSync(manualInputPath), true, 'blocked input remains locally queued');
    bridge.pollManualInput();
    assert.equal(attempts, 1, 'do not spam the runtime while readiness remains blocked');

    ready = true;
    bridge.pollManualInput();
    assert.equal(attempts, 2, 'retry the same held input when readiness becomes available');
    assert.equal(applied?.motionX, 0.6);
    assert.equal(applied?.sprint, true);
    assert.equal(bridge.snapshot().manualInput.status, 'accepted');
    bridge.pollManualInput();
    assert.equal(attempts, 2, 'an accepted state is not replayed continuously');
    assert.equal(refreshes, 1, 'an unchanged held state refreshes the hold without replaying movement');
    refreshResult = { status: 'expired', reason: 'manual_hold_not_active' };
    bridge.pollManualInput();
    assert.equal(bridge.snapshot().manualInput.status, 'waiting',
      'a lost hold returns to waiting so the still-held input can be safely re-applied');
    refreshResult = { status: 'accepted' };
    bridge.pollManualInput();
    assert.equal(attempts, 3, 'a lost hold is re-dispatched once after readiness is rechecked');
    assert.equal(bridge.snapshot().manualInput.status, 'accepted');
    assert.equal(releases, 1, 'expired hold is released before the same held intent is retried');

    writeState({
      version: 'minepilot.manual-input.v1',
      requestId: 'release-one',
      active: false
    });
    bridge.pollManualInput();
    assert.equal(releases, 2, 'explicit release also clears the retried manual hold');
    assert.equal(bridge.snapshot().manualInput.reason, 'manual_control_released');

    writeState({
      version: 'minepilot.manual-input.v1',
      requestId: 'hold-expired',
      active: true,
      expiresAt: 3000,
      mode: 'forward',
      ticks: 8,
      motionX: 0,
      motionY: 1
    });
    now = 4000;
    bridge.pollManualInput();
    assert.equal(releases, 3, 'expired held input actively releases the movement controller');
    assert.equal(bridge.snapshot().manualInput.status, 'expired');
  } finally {
    bridge.stop();
    rmSync(directory, { recursive: true, force: true });
  }
});


test('missing manual-input mailbox immediately releases an active hold but is harmless at startup', () => {
  const directory = mkdtempSync(join(tmpdir(), 'minepilot-manual-missing-'));
  const manualInputPath = join(directory, 'manual-input-state.json');
  let releases = 0;
  const movement = { releaseManual() { releases++; } };
  const bridge = new BedrockGameplayBridge(new Client(), { manualInputPath, movement });
  try {
    bridge.pollManualInput();
    assert.equal(releases, 0, 'a mailbox that has not been created is normal before the first touch');

    bridge.manualInputState = {
      active: true, status: 'accepted', reason: 'movement_controls_applied', expiresAt: 3000
    };
    bridge.manualActionLeaseToken = 'expired-or-active-lease';
    bridge.lastManualInputRequestId = 'hold-one';
    bridge.lastManualInputFingerprint = 'forward';
    bridge.pollManualInput();

    assert.equal(releases, 1, 'disappearing mailbox must immediately stop an accepted hold');
    assert.equal(bridge.manualActionLeaseToken, null);
    assert.equal(bridge.lastManualInputRequestId, null);
    assert.equal(bridge.lastManualInputFingerprint, null);
    assert.equal(bridge.snapshot().manualInput.reason, 'manual_input_missing');
    assert.equal(bridge.snapshot().manualInput.active, false);
  } finally {
    bridge.stop();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('malformed manual-input mailbox immediately releases the active hold', () => {
  const directory = mkdtempSync(join(tmpdir(), 'minepilot-manual-corrupt-'));
  const manualInputPath = join(directory, 'manual-input-state.json');
  writeFileSync(manualInputPath, '{not-json');
  let releases = 0;
  const movement = { releaseManual() { releases++; } };
  const bridge = new BedrockGameplayBridge(new Client(), { manualInputPath, movement });
  bridge.manualInputState = { active: true, status: 'accepted', expiresAt: 3000 };
  try {
    bridge.pollManualInput();
    assert.equal(releases, 1);
    assert.equal(bridge.snapshot().manualInput.reason, 'manual_input_read_failed');
    assert.equal(bridge.snapshot().manualInput.active, false);
  } finally {
    bridge.stop();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('movement presence retries after spawn when terrain was not ready on the first attempt', () => {
  let now = 1000;
  let ready = false;
  let active = false;
  let attempts = 0;
  const movement = {
    capability: () => active ? 'ready' : 'unavailable',
    snapshot: () => ({ presenceActive: active }),
    startPresence: () => {
      attempts++;
      if (!ready) return false;
      active = true;
      return true;
    },
    stop: () => {},
    stopPresence: () => {},
    resetSession: () => {}
  };
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client, {
    movement, clock: () => now, terrainCheck: { check: () => ({ state: 'waiting' }) }
  });
  bridge.movementAuthority = 1;
  bridge.onSpawn();
  assert.equal(attempts, 1);
  assert.equal(bridge.snapshot().movementPresence.state, 'waiting');

  ready = true;
  now += 500;
  bridge.tickControlPlane();
  assert.equal(attempts, 2);
  assert.equal(bridge.snapshot().movementPresence.state, 'active');
  bridge.stop();
});


test('session diagnostics retain bounded packet and command summaries without raw identities', () => {
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client, {
    movement: { capability() { return 'unavailable'; }, stop() {}, stopPresence() {},
      snapshot() { return { state: 'idle' }; } }
  }).start();
  client.emit('start_game', { ...start, player_position: { x: 8.5, y: 64, z: 10.5 },
    xuid: 'must-not-be-retained', gamertag: 'must-not-be-retained' });
  client.emit('spawn');
  client.emit('level_chunk', { x: 2, z: -3, dimension: 0, ownerXuid: 'private' });
  const result = bridge.execute({ version: 'minepilot.gameplay.v1',
    requestId: 'diagnostic-status', action: 'status' });
  assert.equal(result.status, 'ok');
  const snapshot = bridge.snapshot();
  assert.equal(snapshot.packetTelemetry.received >= 3, true);
  assert.equal(snapshot.packetTelemetry.byType.start_game, 1);
  assert.equal(snapshot.packetTelemetry.byType.spawn, 1);
  assert.equal(snapshot.packetTelemetry.byType.level_chunk, 1);
  assert.equal(snapshot.packetTelemetry.lastType, 'level_chunk');
  assert.deepEqual(snapshot.packetTelemetry.lastSummary, { x: 2, z: -3, dimension: 0 });
  assert.equal(JSON.stringify(snapshot).includes('must-not-be-retained'), false);
  assert.equal(JSON.stringify(snapshot).includes('private'), false);
  assert.equal(snapshot.commandTelemetry.received, 1);
  assert.equal(snapshot.commandTelemetry.last.action, 'status');
  assert.equal(snapshot.commandTelemetry.last.status, 'ok');
  bridge.stop();
});


test('outbound Bedrock packets are counted and the original queue is restored on stop', () => {
  const client = new Client();
  const originalQueue = client.queue;
  const bridge = new BedrockGameplayBridge(client).start();
  client.queue('player_auth_input', {
    position: { x: 1, y: 64, z: 2 },
    move_vector: { x: 0, z: 1 },
    input_data: ['up', 'sprint'],
    input_mode: 'touch'
  });
  const telemetry = bridge.snapshot().packetTelemetry;
  assert.equal(telemetry.sentByType.player_auth_input, 1);
  assert.equal(telemetry.lastSentType, 'player_auth_input');
  assert.equal(telemetry.events.some(event =>
    event.direction === 'out' && event.type === 'player_auth_input'), true);
  assert.deepEqual(telemetry.lastSentSummary.position, { x: 1, y: 64, z: 2 });
  bridge.stop();
  assert.equal(client.queue, originalQueue);
});


test('gameplay command exceptions are retained in diagnostic history before propagating', () => {
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client, {
    movement: { capability() { return 'ready'; },
      runManualHold() { throw new TypeError('synthetic movement failure'); },
      releaseManual() {}, stop() {}, stopPresence() {}, snapshot() { return {}; } }
  }).start();
  client.emit('start_game', start);
  client.emit('spawn');
  assert.throws(() => bridge.execute({
    version: 'minepilot.gameplay.v1', requestId: 'manual-throws',
    action: 'manual_move', confirmed: true, mode: 'vector',
    ticks: 8, motionX: 0.2, motionY: 0.8
  }), /synthetic movement failure/);
  const last = bridge.snapshot().commandTelemetry.last;
  assert.equal(last.action, 'manual_move');
  assert.equal(last.status, 'failed');
  assert.equal(last.reason, 'command_exception');
  assert.equal(last.errorName, 'TypeError');
  bridge.stop();
});


test('wood gathering accepts only observed log-family blocks and verifies block plus inventory delta', () => {
  let now = 1000;
  const client = new Client();
  let inventory = { known: true, fresh: true, fullSnapshotFresh: true, registryKnown: true,
    unresolvedItemCount: 0, revision: 1, generation: 1, observedAt: now,
    items: [{ itemName: 'minecraft:oak_log', count: 0, empty: false }] };
  const blockBreaker = { start: () => ({ status: 'accepted' }),
    snapshot: () => ({ status: 'observed', serverChanged: true }), abort() {} };
  const terrain = { reset() {}, levelChunk() {}, snapshot: () => ({ decodedSections: 0 }), blockName: () => 'minecraft:oak_log' };
  const bridge = new BedrockGameplayBridge(client, {
    clock: () => now, terrain, blockBreaker,
    inventoryLedger: { reset() {}, observeSlot() {}, observeContent() {}, playerInventory: () => inventory, snapshot: () => ({ player: inventory }) },
    movement: { stop() {}, stopPresence() {}, snapshot() { return { active: false, presenceActive: true }; } }
  }).start();
  client.emit('start_game', start); client.emit('spawn'); client.emit('level_chunk', { x: 0, z: 0, dimension: 0 });
  assert.equal(bridge.startResourceGather('wood_gathering', { x: 8, y: 64, z: 10 }, true).status, 'accepted');
  assert.equal(bridge.snapshot().resourceGathering.blockChanged, false);
  bridge.observePendingResourceBlock({ position: { x: 8, y: 64, z: 10 } });
  assert.equal(bridge.snapshot().resourceGathering.state, 'awaiting_server_confirmation');
  inventory = { ...inventory, fresh: false, fullSnapshotFresh: false,
    revision: 2, observedAt: ++now,
    items: [{ itemName: 'minecraft:oak_log', count: 1, empty: false }] };
  client.emit('inventory_slot', { window_id: 0, slot: 0,
    item: { network_id: 5, count: 1, metadata: 0, has_stack_id: true,
      stack_id: 24, block_runtime_id: 0 } });
  assert.equal(bridge.snapshot().resourceGathering.status, 'awaiting_server_confirmation',
    'an incremental slot delta must not replace the full-snapshot freshness gate');
  inventory = { ...inventory, fresh: true, fullSnapshotFresh: true,
    revision: 3, observedAt: ++now };
  client.emit('inventory_content', { window_id: 0,
    container: { container_id: 'hotbar_and_inventory' }, input: [] });
  assert.equal(bridge.snapshot().resourceGathering.status, 'collected');
  assert.equal(bridge.snapshot().resourceGathering.inventoryVerified, true);
  bridge.stop();
});

test('a fresh authoritative inventory-slot increase can confirm a gather without renewing the full snapshot', () => {
  let now = 1000;
  const client = new Client();
  let inventory = { known: true, fresh: true, fullSnapshotFresh: true, registryKnown: true,
    unresolvedItemCount: 0, revision: 1, generation: 1, observedAt: now,
    items: [{ itemName: 'minecraft:oak_log', count: 0, empty: true, source: 'full', observedAt: now }] };
  const terrain = { reset() {}, levelChunk() {}, snapshot: () => ({ decodedSections: 0 }),
    blockName: () => 'minecraft:oak_log' };
  const bridge = new BedrockGameplayBridge(client, {
    clock: () => now, terrain,
    blockBreaker: { start: () => ({ status: 'accepted' }),
      snapshot: () => ({ status: 'observed', serverChanged: true }), abort() {} },
    inventoryLedger: { reset() {}, observeSlot() {}, observeContent() {},
      playerInventory: () => inventory, snapshot: () => ({ player: inventory }) },
    movement: { stop() {}, stopPresence() {}, snapshot() { return { active: false, presenceActive: true }; } }
  }).start();
  client.emit('start_game', start); client.emit('spawn');
  client.emit('level_chunk', { x: 0, z: 0, dimension: 0 });
  assert.equal(bridge.startResourceGather('wood_gathering', { x: 8, y: 64, z: 10 }, true).status, 'accepted');
  bridge.observePendingResourceBlock({ position: { x: 8, y: 64, z: 10 } });
  now += 100;
  inventory = { ...inventory, revision: 2,
    items: [{ itemName: 'minecraft:oak_log', count: 1, empty: false,
      source: 'incremental', observedAt: now }] };
  client.emit('inventory_slot', { window_id: 0, slot: 0,
    item: { network_id: 5, count: 1, metadata: 0, has_stack_id: true,
      stack_id: 25, block_runtime_id: 0 } });
  const result = bridge.snapshot().resourceGathering;
  assert.equal(result.status, 'collected');
  assert.equal(result.inventoryVerified, true);
  assert.equal(result.inventoryDelta[0].after, 1);
  assert.equal(inventory.observedAt, 1000, 'incremental slot evidence must not rewrite the full-snapshot timestamp');
  bridge.stop();
});

test('stone gathering verifies the fresh item in the currently selected hotbar slot', () => {
  let now = 1000;
  const client = new Client();
  const inventory = { known: true, fresh: true, fullSnapshotFresh: true, registryKnown: true,
    unresolvedItemCount: 0, revision: 1, generation: 1, observedAt: now,
    items: [{ itemName: 'minecraft:cobblestone', count: 0, empty: false }] };
  const terrain = { reset() {}, levelChunk() {}, snapshot: () => ({ decodedSections: 0 }), blockName: () => 'minecraft:stone' };
  let held = { known: true, observedAt: now, slots: [
    { slot: 1, itemName: 'minecraft:stone', count: 1, networkId: 9 },
    { slot: 2, itemName: 'minecraft:iron_pickaxe', count: 1, networkId: 7 }
  ] };
  let breakCalls = 0;
  const bridge = new BedrockGameplayBridge(client, {
    clock: () => now, terrain,
    layerThree: { reset() {}, hotbarItems: () => held },
    inventoryLedger: { reset() {}, snapshot: () => ({}), playerInventory: () => inventory },
    blockBreaker: { start: () => { breakCalls++; return { status: 'accepted' }; },
      snapshot: () => ({}), abort() {} },
    movement: { stop() {}, stopPresence() {}, snapshot() { return { active: false, presenceActive: true }; } }
  }).start();
  client.emit('start_game', start); client.emit('spawn'); client.emit('level_chunk', { x: 0, z: 0, dimension: 0 });

  // A stale selection record cannot overrule the actual currently selected slot.
  bridge.lastHotbarSelection = { status: 'verified', itemName: 'minecraft:iron_pickaxe',
    networkId: 7, slot: 1 };
  bridge.selectedHotbarSlot = 1;
  const reselect = bridge.startResourceGather('stone_gathering', { x: 8, y: 64, z: 10 }, true);
  assert.equal(reselect.status, 'accepted');
  assert.equal(reselect.autoResume, true);
  assert.equal(breakCalls, 0);
  assert.deepEqual(client.sent.at(-1), { packet: 'player_hotbar',
    value: { selected_slot: 2, window_id: 0, select_slot: true } });

  // The matching server equipment acknowledgement now resumes mining automatically.
  held = { known: true, observedAt: ++now, slots: [
    { slot: 1, itemName: 'minecraft:stone', count: 1, networkId: 9 },
    { slot: 2, itemName: 'minecraft:iron_pickaxe', count: 1, networkId: 7 }
  ] };
  client.emit('mob_equipment', { runtime_entity_id: 123n, selected_slot: 2, slot: 2,
    item: { network_id: 7, count: 1 } });
  assert.equal(breakCalls, 1);
  assert.equal(bridge.pendingResourceGather?.position.x, 8);
  assert.equal(bridge.lastResourceGather.resumedAfterToolSelection, true);
  bridge.stop();
});


test('crafting-table session is trusted only for a fresh nearby server-open table block', () => {
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client).start();
  initialized(client, bridge);
  let age = 100;
  bridge.terrain = {
    reset() {},
    observationAge(dimension, x, y, z) {
      assert.equal(dimension, 0);
      assert.deepEqual({ x, y, z }, { x: 9, y: 64, z: 10 });
      return age;
    },
    blockName() { return 'minecraft:crafting_table'; }
  };
  const table = { x: 9, y: 64, z: 10 };
  client.emit('container_open', {
    window_id: 4, window_type: 1, position: table, target_entity_id: 0n
  });
  assert.equal(bridge.hasOpenCraftingTable(), true);
  age = 10001;
  assert.equal(bridge.hasOpenCraftingTable(), false, 'stale table terrain must not unlock 3x3 crafting');
  age = 100;
  client.emit('container_close', { window_id: 4, window_type: 1, server_initiated_close: true });
  assert.equal(bridge.hasOpenCraftingTable(), false, 'closed server window must not unlock 3x3 crafting');
  bridge.stop();
});


test('crafting-table setup moves table to hotbar, selects it, places it and opens a server-confirmed table window', () => {
  const client = new Client();
  let now = 10000;
  let placed = false;
  let inventory = {
    known: true, fresh: true, fullSnapshotFresh: true, registryKnown: true,
    unresolvedItemCount: 0, revision: 1, generation: 1, observedAt: now,
    windowId: 'inventory', container: { container_id: 'hotbar_and_inventory' }, slotCount: 36,
    items: [
      { slot: 4, itemName: null, count: 0, empty: true },
      { slot: 12, itemName: 'minecraft:crafting_table', count: 1, empty: false }
    ]
  };
  let hotbar = { known: true, observedAt: now, slots: [
    { slot: 4, itemName: null, count: 0, empty: true, networkId: 0 }
  ] };
  let transaction = { pending: null, last: { status: 'idle' } };
  let placement = { pending: null, last: { status: 'idle' } };
  let open = { pending: null, last: { status: 'idle' } };
  let transferArgs = null;
  const gameplayTransactions = {
    startTransfer(...args) {
      transferArgs = args;
      transaction = { pending: { requestId: args[0] }, last: { status: 'awaiting_server_confirmation', requestId: args[0] } };
      return { status: 'accepted', reason: 'transfer_queued' };
    },
    snapshot() { return transaction; },
    cancel() {}, close() {}
  };
  const survivalPlacement = {
    start(requestId, support, face, confirmed) {
      assert.equal(face, 1); assert.equal(confirmed, true);
      placement = { pending: { requestId, support }, last: { status: 'awaiting_server_confirmation', requestId } };
      return { status: 'accepted' };
    },
    snapshot() { return placement; },
    cancel() {}, close() {}
  };
  const containerOpenExecutor = {
    start(requestId, position, face, confirmed) {
      assert.deepEqual(position, { x: 1, y: 64, z: 0 });
      assert.equal(face, 1); assert.equal(confirmed, true);
      open = { pending: { requestId }, last: { status: 'awaiting_server_confirmation', requestId } };
      return { status: 'accepted' };
    },
    observeOpen(packet) {
      open = { pending: null, last: { status: 'ok', requestId: open.pending.requestId,
        serverOpenVerified: true } };
    },
    snapshot() { return open; },
    cancel() {}, close() {}
  };
  const terrain = {
    reset() {},
    snapshot() { return {}; },
    levelChunk() {},
    blockObservation(d, x, y, z) {
      if (x === 1 && y === 63 && z === 0) return { fresh: true, name: 'minecraft:stone' };
      if (x === 1 && y === 64 && z === 0) return { fresh: true, name: placed ? 'minecraft:crafting_table' : 'minecraft:air' };
      return { fresh: false, name: null };
    },
    kind(d, x, y, z) { return x === 1 && y === 63 && z === 0 ? 'solid' : 'air'; },
    blockName(d, x, y, z) {
      if (x === 1 && y === 64 && z === 0) return placed ? 'minecraft:crafting_table' : 'minecraft:air';
      if (x === 1 && y === 63 && z === 0) return 'minecraft:stone';
      return 'minecraft:air';
    },
    observationAge() { return 10; },
    blockId() { return 1; }
  };
  const bridge = new BedrockGameplayBridge(client, {
    clock: () => now, terrain,
    inventoryLedger: { playerInventory: () => ({ ...inventory, observedAt: now }), reset() {}, snapshot: () => ({ generation: 1 }) },
    layerThree: { hotbarItems: () => hotbar, snapshot() { return {}; }, reset() {}, observeInventorySlot() {}, observeInventory() {} },
    gameplayTransactions, survivalPlacement, containerOpenExecutor
  }).start();
  initialized(client, bridge);
  bridge.position = { x: 0.5, y: 64, z: 0.5 };
  bridge.lastServerPositionAt = now;
  bridge.positionUsable = () => true;
  bridge.playerGameMode = 'survival';
  bridge.itemStackNetManager = true;
  const unconfirmed = bridge.startCraftingTableSetup();
  assert.equal(unconfirmed.status, 'rejected');
  assert.equal(unconfirmed.reason, 'confirmation_required');
  assert.equal(transferArgs, null, 'unconfirmed setup must not rearrange inventory');
  const started = bridge.startCraftingTableSetup(true);
  assert.equal(started.status, 'accepted');
  assert.equal(bridge.craftingTableSetup.phase, 'awaiting_hotbar_transfer');
  assert.equal(transferArgs[1].slot, 12);
  assert.equal(transferArgs[2].slot, 4);
  assert.equal(transferArgs[3], 1);

  hotbar = { known: true, observedAt: now, slots: [
    { slot: 4, itemName: 'minecraft:crafting_table', count: 1, empty: false, networkId: 77 }
  ] };
  inventory = { ...inventory, revision: 2, observedAt: now + 1, items: [
    { slot: 4, itemName: 'minecraft:crafting_table', count: 1, empty: false },
    { slot: 12, itemName: null, count: 0, empty: true }
  ] };
  transaction = { pending: null, last: { status: 'ok', requestId: transferArgs[0], postconditionVerified: true } };
  now++;
  bridge.tickCraftingTableSetup();
  assert.equal(bridge.craftingTableSetup.phase, 'awaiting_hotbar_selection');
  client.emit('mob_equipment', {
    runtime_entity_id: 123n, selected_slot: 4, slot: 4, item: { network_id: 77, count: 1 }
  });
  bridge.tickCraftingTableSetup();
  assert.equal(bridge.craftingTableSetup.phase, 'awaiting_placement');

  placed = true;
  hotbar = { known: true, observedAt: now, slots: [
    { slot: 4, itemName: null, count: 0, empty: true, networkId: 0 }
  ] };
  placement = { pending: null, last: { status: 'ok',
    requestId: bridge.craftingTableSetup.placementRequestId,
    serverBlockVerified: true, serverInventoryVerified: true,
    targetPosition: { x: 1, y: 64, z: 0 } } };
  bridge.tickCraftingTableSetup();
  assert.equal(bridge.craftingTableSetup.phase, 'awaiting_open_hand_selection');
  client.emit('mob_equipment', {
    runtime_entity_id: 123n, selected_slot: 4, slot: 4, item: { network_id: 0, count: 0 }
  });
  bridge.tickCraftingTableSetup();
  assert.equal(bridge.craftingTableSetup.phase, 'awaiting_open');
  client.emit('container_open', {
    window_id: 4, window_type: 1, position: { x: 1, y: 64, z: 0 }, target_entity_id: 0n
  });
  bridge.tickCraftingTableSetup();
  const completed = bridge.craftingTableSetupSnapshot();
  assert.equal(completed.status, 'completed');
  assert.equal(completed.verified, true);
  assert.equal(Object.hasOwn(completed, 'leaseToken'), false, 'internal action token must not escape in snapshots');
  assert.equal(bridge.hasOpenCraftingTable(), true);
  const coordinator = bridge.snapshot().skillCoordinator;
  assert.equal(coordinator.lease, null, 'verified completion must release action ownership');
  assert.equal(coordinator.outcomes.setup_crafting_table.lastOutcome, 'verified');
  assert.ok(coordinator.artifacts.some(item => item.key === 'crafting.table.open'));
  bridge.stop();
});


test('crafting-table setup frees a hotbar slot without moving the server-selected item', () => {
  const client = new Client();
  let now = 20000;
  let inventory = {
    known: true, fresh: true, fullSnapshotFresh: true, registryKnown: true,
    unresolvedItemCount: 0, revision: 1, generation: 1, observedAt: now,
    windowId: 'inventory', container: { container_id: 'hotbar_and_inventory' }, slotCount: 36,
    items: [
      ...Array.from({ length: 9 }, (_, slot) => ({
        slot, itemName: 'minecraft:stone', count: slot === 1 ? 64 : 1, empty: false, networkId: 5 + slot
      })),
      { slot: 12, itemName: 'minecraft:crafting_table', count: 1, empty: false },
      { slot: 30, itemName: null, count: 0, empty: true }
    ]
  };
  let transaction = { pending: null, last: { status: 'idle' } };
  const transfers = [];
  const gameplayTransactions = {
    startTransfer(...args) {
      transfers.push(args);
      transaction = { pending: { requestId: args[0] },
        last: { status: 'awaiting_server_confirmation', requestId: args[0] } };
      return { status: 'accepted' };
    },
    snapshot() { return transaction; },
    cancel() {}, close() {}
  };
  const terrain = {
    reset() {}, snapshot() { return {}; },
    blockObservation() { return { fresh: false, name: null }; },
    blockName() { return 'minecraft:air'; }, observationAge() { return 0; }
  };
  const bridge = new BedrockGameplayBridge(client, {
    clock: () => now, terrain,
    inventoryLedger: { playerInventory: () => ({ ...inventory, observedAt: now }),
      reset() {}, snapshot: () => ({ generation: 1 }) },
    layerThree: { hotbarItems: () => ({ known: true, observedAt: now, slots: inventory.items.slice(0, 9) }),
      snapshot() { return {}; }, reset() {}, observeInventorySlot() {}, observeInventory() {} },
    gameplayTransactions,
    survivalPlacement: { snapshot: () => ({ pending: null, last: {} }), cancel() {}, close() {} },
    containerOpenExecutor: { snapshot: () => ({ pending: null, last: {} }), cancel() {}, close() {} }
  });
  bridge.spawned = true; bridge.closed = false; bridge.dimension = 0;
  bridge.position = { x: 0.5, y: 64, z: 0.5 }; bridge.positionUsable = () => true;
  bridge.playerGameMode = 'survival'; bridge.itemStackNetManager = true;
  bridge.selectedHotbarSlot = 0; bridge.lastEquipmentAt = now;
  const started = bridge.startCraftingTableSetup(true);
  assert.equal(started.status, 'accepted');
  assert.equal(bridge.craftingTableSetup.phase, 'awaiting_hotbar_displacement');
  assert.equal(transfers.length, 1);
  assert.equal(transfers[0][1].slot, 1, 'do not move the currently selected hotbar slot');
  assert.equal(transfers[0][2].slot, 30, 'move the non-selected item into the empty main inventory slot');
  assert.equal(transfers[0][3], 64, 'move the complete non-selected stack');

  inventory = { ...inventory, revision: 2, observedAt: now + 1, items: inventory.items.map(item =>
    item.slot === 1 ? { slot: 1, itemName: null, count: 0, empty: true }
      : item.slot === 30 ? { slot: 30, itemName: 'minecraft:stone', count: 64, empty: false, networkId: 6 }
        : item) };
  transaction = { pending: null, last: { status: 'ok',
    requestId: bridge.craftingTableSetup.displacementRequestId, postconditionVerified: true } };
  now++;
  bridge.tickCraftingTableSetup();
  assert.equal(transfers.length, 2);
  assert.equal(transfers[1][1].slot, 12, 'move the crafting table from main inventory');
  assert.equal(transfers[1][2].slot, 1, 'use the freed hotbar slot');
  assert.equal(bridge.craftingTableSetup.phase, 'awaiting_hotbar_transfer');
  bridge.cancelCraftingTableSetup('test_cleanup');
});


test('crafting-table setup can select a server-observed empty slot when placement consumed the only hotbar item',()=>{
 const client=new Client();
 let now=50000;
 const bridge=new BedrockGameplayBridge(client,{clock:()=>now});
 bridge.spawned=true;bridge.closed=false;bridge.dimension=0;
 bridge.selectedHotbarSlot=4;bridge.lastEquipmentSlot=4;
 bridge.lastEquipmentNetworkId=77;bridge.lastEquipmentAt=now;
 bridge.layerThree={hotbarItems:()=>({known:true,observedAt:now,slots:[]}),reset:()=>{}};
 bridge.craftingTableSetup={status:'running',phase:'awaiting_open_hand_selection',
  requestId:'table-only',position:{x:1,y:64,z:0}};
 const result=bridge.prepareCraftingTableOpen();
 assert.equal(result.status,'running','the workflow remains active while server equipment confirmation is pending');
 assert.equal(bridge.craftingTableSetup.phase,'awaiting_open_hand_selection');
 assert.equal(bridge.craftingTableSetup.expectedOpenHandSlot,0);
 assert.equal(bridge.craftingTableSetup.expectedOpenHandNetworkId,0);
 assert.equal(client.sent.at(-1).packet,'player_hotbar');
 assert.equal(client.sent.at(-1).value.selected_slot,0);
 bridge.stop();
});


test('crafting-table setup failure cancels only its owned transfer, placement and open requests', () => {
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client).start();
  const cancelled = [];
  bridge.craftingTableSetup = {
    status: 'running', phase: 'awaiting_placement',
    transferRequestId: 'table-transfer',
    displacementRequestId: 'table-displacement',
    placementRequestId: 'table-place',
    openRequestId: 'table-open'
  };
  bridge.gameplayTransactions = {
    snapshot: () => ({ pending: { requestId: 'table-displacement' } }),
    cancel: reason => { cancelled.push(['transfer', reason]); return true; }
  };
  bridge.survivalPlacement = {
    snapshot: () => ({ pending: { requestId: 'table-place' } }),
    cancel: reason => { cancelled.push(['placement', reason]); return true; }
  };
  bridge.containerOpenExecutor = {
    snapshot: () => ({ pending: { requestId: 'table-open' } }),
    cancel: reason => { cancelled.push(['open', reason]); return true; }
  };

  const result = bridge.failCraftingTableSetup('crafting_table_setup_timeout');
  assert.equal(result.status, 'blocked');
  assert.deepEqual(cancelled, [
    ['transfer', 'crafting_table_setup_timeout'],
    ['placement', 'crafting_table_setup_timeout'],
    ['open', 'crafting_table_setup_timeout']
  ]);
  bridge.stop();
});

test('registered crafting-table skill dispatches only after explicit confirmation', () => {
  const bridge = new BedrockGameplayBridge(new Client());
  let dispatched = 0;
  bridge.startCraftingTableSetup = confirmed => {
    assert.equal(confirmed, true);
    dispatched++;
    return { status: 'accepted', reason: 'table_setup_started' };
  };
  const rejected = bridge.execute({ version: 'minepilot.gameplay.v1', requestId: 'table-unconfirmed',
    action: 'native_skill_start', skillId: 'setup_crafting_table', confirmed: false });
  assert.equal(rejected.reason, 'confirmation_required');
  assert.equal(dispatched, 0);
  const accepted = bridge.execute({ version: 'minepilot.gameplay.v1', requestId: 'table-confirmed',
    action: 'native_skill_start', skillId: 'setup_crafting_table', confirmed: true });
  assert.equal(accepted.status, 'accepted');
  assert.equal(dispatched, 1);
  bridge.stop();
});

test('learning runtime tick advances the crafting-table state machine', () => {
  const bridge = new BedrockGameplayBridge(new Client());
  let ticks = 0;
  bridge.tickCraftingTableSetup = () => { ticks++; };
  bridge.tickLearning();
  assert.equal(ticks, 1);
  assert.equal(bridge.learningTickStatus.state, 'healthy');
  bridge.stop();
});

test('movement watchdog stops a stalled agent step, blocks its waypoint and requests fresh terrain',()=>{
 const calls=[];
 const movement={
  capability:()=> 'unavailable',snapshot:()=>({active:true,manualOverrideActive:false}),
  releaseManual:()=>calls.push('release_manual'),stop:()=>calls.push('stop')
 };
 const runtimeExtensions={
  markMovementRecovery:()=>calls.push('reset_watchdog'),
  recordSystem:(type,detail)=>calls.push([type,detail.outcome])
 };
 const bridge=new BedrockGameplayBridge(new Client(),{
  movement,runtimeExtensions,terrainCheck:{check:()=>{calls.push('terrain_refresh');return {columnsRequested:1};}}
 });
 bridge.gameplayAgent={
  snapshot:()=>({active:true}),
  noteFailure:reason=>calls.push(['agent_note_failure',reason]),
  stop:()=>{}
 };
 assert.equal(bridge.handleMovementWatchdog({stuck:true}),true);
 assert.deepEqual(calls,[
  ['agent_note_failure','movement_watchdog_stall'],
  'reset_watchdog','terrain_refresh',
  ['movement_watchdog','agent_failed_waypoint_and_replanning']
 ]);
 bridge.stop();
});

test('movement watchdog preserves manual priority and pauses an autonomous agent safely',()=>{
 const calls=[];
 const movement={
  capability:()=> 'unavailable',
  snapshot:()=>({active:true,manualOverrideActive:true}),
  releaseManual:()=>calls.push('release_manual'),
  stop:reason=>calls.push(['stop',reason])
 };
 const bridge=new BedrockGameplayBridge(new Client(),{
  movement,
  runtimeExtensions:{
   markMovementRecovery:()=>calls.push('reset_watchdog'),
   recordSystem:(type,detail)=>calls.push([type,detail.outcome])
  },
  terrainCheck:{check:()=>{calls.push('terrain_refresh');return {columnsRequested:0};}}
 });
 bridge.gameplayAgent={
  snapshot:()=>({active:true}),
  noteFailure:()=>calls.push('agent_note_failure'),
  pauseForIntelligence:reason=>calls.push(['agent_pause',reason])
 };
 assert.equal(bridge.handleMovementWatchdog({stuck:true}),true);
 assert.deepEqual(calls,[
  'release_manual',['stop','movement_watchdog_stall'],
  ['agent_pause','manual_override_preempted'],
  'reset_watchdog','terrain_refresh',
  ['movement_watchdog','manual_controls_released']
 ]);
 bridge.stop();
});

test('movement watchdog releases manual controls when no autonomous agent owns movement',()=>{
 const calls=[];
 const movement={
  capability:()=> 'unavailable',snapshot:()=>({active:true}),
  releaseManual:()=>calls.push('release_manual'),
  stop:reason=>calls.push(['stop',reason])
 };
 const bridge=new BedrockGameplayBridge(new Client(),{
  movement,runtimeExtensions:{markMovementRecovery:()=>calls.push('reset_watchdog')},
  terrainCheck:{check:()=>({columnsRequested:0})}
 });
 assert.equal(bridge.handleMovementWatchdog({stuck:true}),true);
 assert.deepEqual(calls,['release_manual',['stop','movement_watchdog_stall'],'reset_watchdog']);
 bridge.stop();
});


test('bridge records inbound server packets and successfully queued outbound inputs in bounded runtime diagnostics',()=>{
 const client=new Client();
 const bridge=new BedrockGameplayBridge(client).start();
 client.emit('start_game',start);
 client.queue('player_auth_input',{
  position:{x:8.5,y:64,z:10.5},input_data:['up','jump'],tick:101
 });
 const events=bridge.snapshot().runtimeExtensions.diagnostics.recentPackets;
 assert.equal(events.some(event=>event.direction==='in'&&event.type==='start_game'),true);
 assert.equal(events.some(event=>event.direction==='out'&&event.type==='player_auth_input'&&
  event.summary.input_data.includes('up')),true);
 assert.equal(JSON.stringify(events).includes('xuid'),false);
 bridge.stop();
});


test('action circuit-breaker rejection prevents command execution and writes a blocked receipt',()=>{
 const directory=mkdtempSync(join(tmpdir(),'minepilot-action-breaker-'));
 const commandPath=join(directory,'command.json'),receiptPath=join(directory,'receipt.json');
 const client=new Client(),recorded=[];
 const bridge=new BedrockGameplayBridge(client,{
  commandPath,receiptPath,
  runtimeExtensions:{
   beginAction:()=>({status:'blocked',reason:'action_circuit_breaker_open'}),
   recordCommand:(command,result)=>recorded.push({command,result})
  }
 });
 writeFileSync(commandPath,JSON.stringify({
  version:'minepilot.gameplay.v1',requestId:'breaker-blocked-1',
  action:'odyssey_execute',primitive:'placeBlock',args:{}
 }));
 bridge.poll();
 const receipt=JSON.parse(readFileSync(receiptPath,'utf8'));
 assert.equal(receipt.status,'blocked');
 assert.equal(receipt.reason,'action_circuit_breaker_open');
 assert.equal(recorded.length,1);
 assert.equal(client.sent.some(packet=>packet.packet==='player_auth_input'),false);
 bridge.stop();
 rmSync(directory,{recursive:true,force:true});
});


test('a command exception produces a failed receipt without terminating the IPC poll loop',()=>{
 const directory=mkdtempSync(join(tmpdir(),'minepilot-command-exception-'));
 const commandPath=join(directory,'command.json'),receiptPath=join(directory,'receipt.json');
 const recorded=[];
 const bridge=new BedrockGameplayBridge(new Client(),{
  commandPath,receiptPath,
  runtimeExtensions:{
   beginAction:()=>({status:'pending'}),
   recordCommand:(command,result)=>recorded.push(result),
   recordSystem:()=>{}
  }
 });
 bridge.execute=()=>{throw new TypeError('private adapter detail');};
 writeFileSync(commandPath,JSON.stringify({
  version:'minepilot.gameplay.v1',requestId:'exception-1',
  action:'odyssey_execute',primitive:'placeBlock',args:{}
 }));
 assert.doesNotThrow(()=>bridge.poll());
 const receipt=JSON.parse(readFileSync(receiptPath,'utf8'));
 assert.equal(receipt.status,'failed');
 assert.equal(receipt.reason,'command_exception');
 assert.equal(receipt.errorName,undefined);
 assert.equal(recorded.length,1);
 assert.equal(recorded[0].status,'failed');
 bridge.stop();
 rmSync(directory,{recursive:true,force:true});
});

test('stone gathering automatically resumes after the server confirms the selected pickaxe', () => {
  let now = 1000;
  const client = new Client();
  const target = { x: 8, y: 64, z: 10 };
  const inventory = {
    known: true, fresh: true, fullSnapshotFresh: true, registryKnown: true,
    unresolvedItemCount: 0, revision: 1, generation: 1, observedAt: now, items: []
  };
  const layerThree = {
    reset() {}, snapshot() { return {}; },
    hotbarItems() {
      return { known: true, observedAt: now, slots: [
        { slot: 2, itemName: 'minecraft:wooden_pickaxe', count: 1, networkId: 42 }
      ] };
    }
  };
  const terrain = {
    reset() {}, levelChunk() {}, snapshot() { return { decodedSections: 1 }; },
    blockName() { return 'minecraft:stone'; },
    blockObservation() { return { fresh: true, name: 'minecraft:stone' }; },
    kind() { return 'solid'; },
    blockId() { return 11; }
  };
  const breaks = [];
  let active = false;
  const blockBreaker = {
    start(_world, position, confirmed) {
      breaks.push({ position: { ...position }, confirmed });
      active = true;
      return { status: 'accepted', reason: 'break_intent_started' };
    },
    snapshot() { return { active, status: active ? 'in_progress' : 'idle' }; },
    abort() { active = false; }
  };
  const movement = {
    snapshot() { return { active: false, presenceActive: true }; },
    stop() {}, stopPresence() {}
  };
  const bridge = new BedrockGameplayBridge(client, {
    clock: () => now, terrain, blockBreaker, movement, layerThree,
    inventoryLedger: { reset() {}, snapshot: () => ({}), playerInventory: () => inventory }
  }).start();
  initialized(client, bridge);

  const request = bridge.startResourceGather('stone_gathering', target, true);
  assert.equal(request.status, 'accepted');
  assert.equal(request.autoResume, true);
  assert.equal(request.awaitingServerConfirmation, true);
  assert.equal(breaks.length, 0);
  assert.equal(bridge.snapshot().resourceGathering.state, 'awaiting_tool_confirmation');

  // A different entity's equipment packet must never trigger the queued task.
  bridge.equipment({ runtime_entity_id: 999n, selected_slot: 2, item: { network_id: 42 } });
  assert.equal(breaks.length, 0);
  // An unrelated item/slot does not satisfy the selected tool's identity.
  bridge.equipment({ runtime_entity_id: 123n, selected_slot: 1, item: { network_id: 99 } });
  assert.equal(breaks.length, 0);
  assert.ok(bridge.pendingResourceGatherIntent);

  // Only the authenticated player's matching equipment acknowledgement resumes mining.
  bridge.equipment({ runtime_entity_id: 123n, selected_slot: 2, item: { network_id: 42 } });
  assert.equal(breaks.length, 1);
  assert.deepEqual(breaks[0], { position: target, confirmed: true });
  assert.equal(bridge.pendingResourceGatherIntent, null);
  assert.equal(bridge.pendingResourceGather.position.x, target.x);
  assert.equal(bridge.lastResourceGather.resumedAfterToolSelection, true);
  bridge.stop();
});

test('cancelling a stone gather while its pickaxe selection is pending prevents automatic resume', () => {
  let now = 1000;
  const client = new Client();
  const inventory = {
    known: true, fresh: true, fullSnapshotFresh: true, registryKnown: true,
    unresolvedItemCount: 0, revision: 1, generation: 1, observedAt: now, items: []
  };
  let breaks = 0;
  const layerThree = {
    reset() {}, snapshot() { return {}; },
    hotbarItems() {
      return { known: true, observedAt: now, slots: [
        { slot: 2, itemName: 'minecraft:stone_pickaxe', count: 1, networkId: 51 }
      ] };
    }
  };
  const bridge = new BedrockGameplayBridge(client, {
    clock: () => now,
    terrain: {
      reset() {}, levelChunk() {}, snapshot() { return { decodedSections: 1 }; },
      blockName() { return 'minecraft:stone'; },
      blockObservation() { return { fresh: true, name: 'minecraft:stone' }; }
    },
    blockBreaker: {
      start() { breaks++; return { status: 'accepted' }; },
      snapshot() { return { active: false }; },
      abort() {}
    },
    movement: { snapshot: () => ({ active: false, presenceActive: true }), stop() {}, stopPresence() {} },
    layerThree,
    inventoryLedger: { reset() {}, snapshot: () => ({}), playerInventory: () => inventory }
  }).start();
  initialized(client, bridge);

  const request = bridge.startResourceGather('stone_gathering', { x: 8, y: 64, z: 10 }, true);
  assert.equal(request.status, 'accepted');
  assert.ok(bridge.pendingResourceGatherIntent);
  assert.equal(bridge.cancelResourceGather('user_stop'), true);
  assert.equal(bridge.pendingResourceGatherIntent, null);
  bridge.equipment({ runtime_entity_id: 123n, selected_slot: 2, item: { network_id: 51 } });
  assert.equal(breaks, 0);
  assert.equal(bridge.lastResourceGather.status, 'stopped');
  bridge.stop();
});

