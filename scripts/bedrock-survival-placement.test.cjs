'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { BedrockInventoryLedger } = require('./bedrock-inventory-ledger.cjs');
const { BedrockSurvivalPlacement, buildPlacementPacket } =
  require('./bedrock-survival-placement.cjs');

const empty = () => ({
  network_id: 0, count: 0, metadata: 0, has_stack_id: true, stack_id: 0,
  block_runtime_id: 0
});
const stack = (network_id, count, stack_id) => ({
  network_id, count, metadata: 0, has_stack_id: true, stack_id,
  block_runtime_id: network_id
});
const full = slots => ({
  window_id: 0, container: { container_id: 'hotbar_and_inventory' },
  input: slots, storage_item: empty()
});

function fixture() {
  let now = 1000;
  let terrainAge = 0;
  const blocks = new Map([['0,64,0', 'minecraft:stone'], ['0,65,0', 'minecraft:air']]);
  const client = { sent: [], queue(name, payload) { this.sent.push({ name, payload }); } };
  const ledger = new BedrockInventoryLedger({ clock: () => now });
  ledger.observeItemRegistry({ itemstates: [{ runtime_id: 50, name: 'minecraft:oak_planks' }] });
  const slots = Array.from({ length: 36 }, empty);
  slots[0] = stack(50, 2, 500);
  ledger.observeContent(full(slots));
  const terrain = {
    registry: new Map([[50, { name: 'minecraft:oak_planks' }], [1, { name: 'minecraft:stone' }]]),
    observationAge() { return terrainAge; },
    blockName(_dimension, x, y, z) { return blocks.get([x,y,z].join(',')) ?? 'minecraft:unknown'; },
    kind(_dimension, x, y, z) { return blocks.get([x,y,z].join(',')) === 'minecraft:stone' ? 'solid' : 'unknown'; },
    blockId(_dimension, x, y, z) { return blocks.get([x,y,z].join(',')) === 'minecraft:stone' ? 1 : null; }
  };
  const completions = [];
  const world = {
    client, inventoryLedger: ledger, terrain, clock: () => now,
    itemStackNetManager: true, playerGameMode: 'survival', spawned: true,
    position: { x: 0.5, y: 64, z: 0.5 }, positionUsable: () => true, dimension: 0,
    selectedHotbarSlot: 0, lastEquipmentAt: 1000, lastEquipmentSlot: 0, lastEquipmentNetworkId: 50,
    autonomy: null, gameplayAgent: null, pendingCraft: null, pendingResourceGather: null,
    pendingBlockPlacement: null, gameplayTransactions: null,
    recordSurvivalPlacementCompletion(value) { completions.push(value); }
  };
  return {
    world, blocks, slots, completions,
    advance(value) { now = value; },
    setInventory(nextSlots) { ledger.observeContent(full(nextSlots)); },
    setTerrainAge(value) { terrainAge = value; }
  };
}

test('Bedrock survival placement builds protocol-2225 ItemUse transaction with explicit clicked support face', () => {
  const packet = buildPlacementPacket({
    supportPosition: { x: 1, y: 64, z: 2 },
    targetPosition: { x: 1, y: 65, z: 2 },
    face: 1, selectedSlot: 2,
    item: { networkId: 50, count: 3, metadata: 0, hasStackId: true, stackId: 22, blockRuntimeId: 50 },
    supportRuntimeId: 1, fromPosition: { x: 1.5, y: 64, z: 2.5 }
  });
  assert.equal(packet.legacy_request_id, 0);
  assert.equal(Object.hasOwn(packet, 'legacy_set_item_slots'), false);
  assert.equal(packet.transaction.transaction_type, 'item_use');
  assert.equal(packet.transaction.action_type, 0);
  assert.equal(packet.transaction.trigger_type, 1);
  assert.deepEqual(packet.transaction.position, { x: 1, y: 64, z: 2 });
  assert.equal(packet.transaction.face, 1);
  assert.equal(packet.transaction.slot, 2);
  assert.equal(packet.transaction.hand, 0);
  assert.equal(packet.transaction.target_block_id, 1);
  assert.deepEqual(packet.transaction.click_position, { x: 0.5, y: 1, z: 0.5 });
  assert.deepEqual(packet.transaction.item, {
    network_id: 50, count: 3, metadata: 0, has_stack_id: true, stack_id: 22,
    block_runtime_id: 50
  });
});

test('placement sends only when survival, known air/support, reach, held item and authoritative inventory agree', () => {
  const f = fixture();
  const placement = new BedrockSurvivalPlacement(f.world);
  const result = placement.start('place-1', { x: 0, y: 64, z: 0 }, 1, true);
  assert.equal(result.status, 'accepted');
  assert.deepEqual(result.targetPosition, { x: 0, y: 65, z: 0 });
  assert.equal(f.world.client.sent.length, 1);
  assert.equal(f.world.client.sent[0].name, 'inventory_transaction');
  assert.equal(placement.snapshot().pending.blockVerified, false);
  placement.close();
});

test('crafting-table setup cannot place a different currently held block', () => {
  const f = fixture();
  const placement = new BedrockSurvivalPlacement(f.world);
  const result = placement.start(
    'place-wrong-held-item', { x: 0, y: 64, z: 0 }, 1, true, 'minecraft:crafting_table'
  );
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'expected_held_block_mismatch');
  assert.equal(result.expectedItemName, 'minecraft:crafting_table');
  assert.equal(result.observedItemName, 'minecraft:oak_planks');
  assert.equal(f.world.client.sent.length, 0);
  placement.close();
});

test('survival placement refuses stale support or target terrain', () => {
  const f = fixture();
  f.setTerrainAge(10001);
  const placement = new BedrockSurvivalPlacement(f.world);
  assert.equal(placement.start('place-stale-terrain', { x: 0, y: 64, z: 0 }, 1, true).reason,
    'fresh_support_and_target_block_observations_required');
  assert.equal(f.world.client.sent.length, 0);
  placement.close();
});

test('survival placement refuses creative mode, unknown cells, unsupported faces, unconfirmed and unverified held inventory', () => {
  const f = fixture();
  const placement = new BedrockSurvivalPlacement(f.world);
  assert.equal(placement.start('no-confirm', { x: 0, y: 64, z: 0 }, 1, false).reason,
    'confirmation_required');
  f.world.playerGameMode = 'creative';
  assert.equal(placement.start('creative', { x: 0, y: 64, z: 0 }, 1, true).reason,
    'survival_game_mode_required');
  f.world.playerGameMode = 'survival';
  assert.equal(placement.start('face', { x: 0, y: 64, z: 0 }, 6, true).reason,
    'fresh_survival_world_and_target_required');
  f.blocks.set('0,65,0', 'minecraft:dirt');
  assert.equal(placement.start('occupied', { x: 0, y: 64, z: 0 }, 1, true).reason,
    'known_air_target_cell_required');
  placement.close();
});

test('placement is complete only after a matching block update and exact held-stack decrement from a newer snapshot', () => {
  const f = fixture();
  const placement = new BedrockSurvivalPlacement(f.world);
  const result = placement.start('place-verified', { x: 0, y: 64, z: 0 }, 1, true);
  assert.equal(result.status, 'accepted');
  f.blocks.set('0,65,0', 'minecraft:oak_planks');
  assert.equal(placement.observeBlockUpdate({ position: { x: 0, y: 65, z: 0 } }, 0), true);
  assert.equal(placement.snapshot().last.status, 'awaiting_server_confirmation');
  const after = [...f.slots];
  after[0] = stack(50, 1, 501);
  f.advance(1001);
  f.setInventory(after);
  assert.equal(placement.observeInventory(), true);
  assert.equal(placement.snapshot().last.status, 'ok');
  assert.equal(placement.snapshot().last.serverBlockVerified, true);
  assert.equal(placement.snapshot().last.serverInventoryVerified, true);
  assert.equal(f.completions.length, 1);
  assert.equal(f.completions[0].requestId, 'place-verified');
  placement.close();
});

test('placement fails closed if item use changes the world but inventory does not decrease', () => {
  const f = fixture();
  const placement = new BedrockSurvivalPlacement(f.world);
  const result = placement.start('place-no-decrement', { x: 0, y: 64, z: 0 }, 1, true);
  assert.equal(result.status, 'accepted');
  f.blocks.set('0,65,0', 'minecraft:oak_planks');
  placement.observeBlockUpdate({ position: { x: 0, y: 65, z: 0 } }, 0);
  const unchanged = [...f.slots];
  f.advance(1001);
  f.setInventory(unchanged);
  assert.equal(placement.observeInventory(), false);
  assert.equal(placement.snapshot().last.status, 'awaiting_server_confirmation');
  assert.equal(f.completions.length, 0);
  placement.close('test_finished');
});

test('higher-priority manual action lease preempts and cancels a pending placement', () => {
  const { getBedrockSkillCoordinator } = require('./bedrock-skill-coordinator.cjs');
  const f = fixture();
  const placement = new BedrockSurvivalPlacement(f.world);
  assert.equal(placement.start('place-preempted', { x: 0, y: 64, z: 0 }, 1, true).status, 'accepted');
  const coordinator = getBedrockSkillCoordinator(f.world);
  const manual = coordinator.acquireActionLease('manual_control', {
    priority: 'manual', actionId: 'manual-preemption', ttlMs: 1400
  });
  assert.equal(manual.status, 'acquired');
  assert.equal(placement.observeBlockUpdate({ position: { x: 0, y: 65, z: 0 } }, 0), false);
  assert.equal(placement.snapshot().pending, null);
  assert.equal(placement.snapshot().last.reason, 'survival_placement_action_lease_lost');
  assert.equal(coordinator.snapshot().lease.owner, 'manual_control');
  placement.close();
});

test('placement rejects a concurrent action and releases its pending timer when cancelled', () => {
  const f = fixture();
  const placement = new BedrockSurvivalPlacement(f.world);
  assert.equal(placement.start('place-busy-1', { x: 0, y: 64, z: 0 }, 1, true).status, 'accepted');
  assert.equal(placement.start('place-busy-2', { x: 0, y: 64, z: 0 }, 1, true).reason,
    'survival_placement_busy');
  assert.equal(placement.cancel('manual_control_preempted'), true);
  assert.equal(placement.snapshot().pending, null);
  assert.equal(placement.snapshot().last.reason, 'manual_control_preempted');
  placement.close();
});
