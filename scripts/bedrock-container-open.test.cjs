'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { BedrockInventoryLedger } = require('./bedrock-inventory-ledger.cjs');
const { BedrockContainerSessions } = require('./bedrock-container-sessions.cjs');
const { BedrockContainerOpenExecutor, buildOpenContainerPacket } =
  require('./bedrock-container-open.cjs');
const { getBedrockSkillCoordinator } = require('./bedrock-skill-coordinator.cjs');

const empty = () => ({
  network_id: 0, count: 0, metadata: 0, has_stack_id: true, stack_id: 0,
  block_runtime_id: 0
});
const full = slots => ({
  window_id: 0, container: { container_id: 'hotbar_and_inventory' },
  input: slots, storage_item: empty()
});

function fixture() {
  let now = 1000;
  let terrainAge = 0;
  const blocks = new Map([['1,64,0', 'minecraft:chest'], ['2,64,0', 'minecraft:furnace']]);
  const client = { sent: [], queue(name, payload) { this.sent.push({ name, payload }); } };
  const ledger = new BedrockInventoryLedger({ clock: () => now });
  ledger.observeContent(full(Array.from({ length: 36 }, () => empty())));
  const sessions = new BedrockContainerSessions({ clock: () => now });
  sessions.reset(0);
  const completions = [];
  const world = {
    client, terrain: {
      observationAge() { return terrainAge; },
      registry: new Map([[70, { name: 'minecraft:chest' }], [71, { name: 'minecraft:furnace' }]]),
      blockName(_dimension, x, y, z) { return blocks.get([x,y,z].join(',')) ?? 'minecraft:unknown'; },
      blockId(_dimension, x, y, z) {
        const name = blocks.get([x,y,z].join(','));
        return name === 'minecraft:chest' ? 70 : name === 'minecraft:furnace' ? 71 : null;
      }
    },
    inventoryLedger: ledger, containerSessions: sessions, clock: () => now,
    itemStackNetManager: true, playerGameMode: 'survival', spawned: true,
    dimension: 0, position: { x: 0.5, y: 64, z: 0.5 },
    positionUsable: () => true, selectedHotbarSlot: 0,
    lastEquipmentAt: 1000, lastEquipmentSlot: 0, lastEquipmentNetworkId: 0,
    manualInputState: { active: false }, autonomy: null, gameplayAgent: null,
    pendingCraft: null, pendingResourceGather: null, pendingBlockPlacement: null,
    gameplayTransactions: null, survivalPlacement: null,
    recordContainerOpenCompletion(value) { completions.push(value); }
  };
  return { world, blocks, completions, client, sessions,
    advance(value) { now = value; } };
}

test('container open packet is an ItemUse transaction with no fabricated legacy slot actions', () => {
  const packet = buildOpenContainerPacket({
    position: { x: 1, y: 64, z: 0 }, face: 1, selectedSlot: 0,
    item: { empty: true }, targetBlockId: 70, fromPosition: { x: 0.5, y: 64, z: 0.5 }
  });
  assert.equal(packet.legacy_request_id, 0);
  assert.equal(Object.hasOwn(packet, 'legacy_set_item_slots'), false);
  assert.equal(packet.transaction.transaction_type, 'item_use');
  assert.equal(packet.transaction.action_type, 1);
  assert.equal(packet.transaction.trigger_type, 1);
  assert.deepEqual(packet.transaction.position, { x: 1, y: 64, z: 0 });
  assert.equal(packet.transaction.target_block_id, 70);
  assert.equal(packet.transaction.slot, 0);
  assert.equal(packet.transaction.item.network_id, 0);
});

test('opens only an observed nearby supported container and waits for matching server ContainerOpen', () => {
  const f = fixture();
  const executor = new BedrockContainerOpenExecutor(f.world);
  const result = executor.start('open-chest-1', { x: 1, y: 64, z: 0 }, 1, true);
  assert.equal(result.status, 'accepted');
  assert.equal(f.client.sent.length, 1);
  assert.equal(f.client.sent[0].name, 'inventory_transaction');
  assert.equal(executor.snapshot().last.status, 'awaiting_server_confirmation');
  const wrong = {
    window_id: 4, window_type: 0, position: { x: 2, y: 64, z: 0 }, target_entity_id: 0n
  };
  f.sessions.observeOpen(wrong, 0);
  assert.equal(executor.observeOpen(wrong, 0), false);
  const opened = {
    window_id: 5, window_type: 0, position: { x: 1, y: 64, z: 0 }, target_entity_id: 0n
  };
  f.sessions.observeOpen(opened, 0);
  assert.equal(executor.observeOpen(opened, 0), true);
  assert.equal(executor.snapshot().last.status, 'ok');
  assert.equal(executor.snapshot().last.windowId, 5);
  assert.equal(executor.snapshot().last.serverOpenVerified, true);
  assert.equal(f.completions.length, 1);
  executor.close();
});

test('container open refuses a stale decoded block observation', () => {
  const f = fixture();
  f.advance(1000);
  const executor = new BedrockContainerOpenExecutor(f.world);
  // The terrain cache reports an old block observation, so no use packet is sent.
  f.world.terrain.observationAge = () => 10001;
  assert.equal(executor.start('open-stale-container', { x: 1, y: 64, z: 0 }, 1, true).reason,
    'fresh_server_container_block_observation_required');
  assert.equal(f.client.sent.length, 0);
  executor.close();
});

test('container open refuses unknown blocks, out-of-reach targets and unconfirmed requests', () => {
  const f = fixture();
  const executor = new BedrockContainerOpenExecutor(f.world);
  assert.equal(executor.start('no-confirm', { x: 1, y: 64, z: 0 }, 1, false).reason,
    'confirmation_required');
  assert.equal(executor.start('unknown', { x: 9, y: 64, z: 0 }, 1, true).reason,
    'container_out_of_reach');
  assert.equal(executor.start('unsupported', { x: 0, y: 64, z: 0 }, 1, true).reason,
    'observed_block_is_not_a_supported_container');
  assert.equal(f.client.sent.length, 0);
  executor.close();
});

test('manual priority lease interrupts pending container opening before server event', () => {
  const f = fixture();
  const executor = new BedrockContainerOpenExecutor(f.world);
  assert.equal(executor.start('open-preempted', { x: 1, y: 64, z: 0 }, 1, true).status,
    'accepted');
  const coordinator = getBedrockSkillCoordinator(f.world);
  const manual = coordinator.acquireActionLease('manual_control', {
    priority: 'manual', actionId: 'manual-before-open', ttlMs: 1400
  });
  assert.equal(manual.status, 'acquired');
  const opened = {
    window_id: 5, window_type: 0, position: { x: 1, y: 64, z: 0 }, target_entity_id: 0n
  };
  f.sessions.observeOpen(opened, 0);
  assert.equal(executor.observeOpen(opened, 0), false);
  assert.equal(executor.snapshot().pending, null);
  assert.equal(executor.snapshot().last.reason, 'container_open_action_lease_lost');
  assert.equal(coordinator.snapshot().lease.owner, 'manual_control');
  executor.close();
});
