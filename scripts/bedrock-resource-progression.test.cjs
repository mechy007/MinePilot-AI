'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { planBedrockResourceProgression } = require('./bedrock-resource-progression.cjs');

function bridgeWith(items, overrides = {}) {
  const inventory = {
    known: true, fresh: true, fullSnapshotFresh: true, registryKnown: true,
    unresolvedItemCount: 0, revision: 12, generation: 2, observedAt: 1000,
    items: items.map(([itemName, count]) => ({ itemName, count, empty: false }))
  };
  return {
    closed: false, spawned: true, dimension: 0, clock: () => 1000,
    inventoryLedger: { playerInventory: () => inventory },
    recipeCatalog: { snapshot: () => ({ observedAt: 1000, recipes: [] }) },
    ...overrides
  };
}

test('stone and coal progression refuses to mine without a pickaxe and exposes crafting-table dependency', () => {
  const plan = planBedrockResourceProgression(bridgeWith([
    ['minecraft:oak_log', 2]
  ]), 'mine_cobblestone');
  assert.equal(plan.status, 'blocked');
  assert.equal(plan.executable, false);
  assert.ok(plan.steps.some(s => s.type === 'craft_crafting_table'));
  assert.ok(plan.steps.some(s => s.type === 'place_crafting_table'));
  assert.ok(plan.steps.some(s => s.type === 'craft_wooden_pickaxe' &&
    s.reason === 'three_by_three_crafting_table_transaction_executor_missing'));
});

test('coal progression uses a server-observed pickaxe and still gates target and mining outcomes', () => {
  const plan = planBedrockResourceProgression(bridgeWith([
    ['minecraft:wooden_pickaxe', 1]
  ]), 'mine_five_coal_ores');
  assert.equal(plan.status, 'preview');
  assert.equal(plan.count, 5);
  assert.equal(plan.pickaxe, 'minecraft:wooden_pickaxe');
  assert.deepEqual(plan.steps.map(s => s.type), ['select_pickaxe', 'approach_target', 'mine_target']);
  assert.ok(plan.steps.every(s => s.serverVerified === false));
  assert.equal(plan.executable, false);
});

test('wood log gathering does not incorrectly require a pickaxe', () => {
  const plan = planBedrockResourceProgression(bridgeWith([]), 'mine_wood_log');
  assert.equal(plan.status, 'preview');
  assert.equal(plan.pickaxe, null);
  assert.equal(plan.steps.at(-1).type, 'mine_target');
});

test('unknown goal and stale or unresolved inventory fail closed', () => {
  assert.equal(planBedrockResourceProgression(bridgeWith([]), 'mine_diamonds').reason,
    'unknown_resource_progression_goal');
  const stale = bridgeWith([]);
  stale.inventoryLedger.playerInventory = () => ({ known: true, fresh: false });
  assert.equal(planBedrockResourceProgression(stale, 'mine_coal_ore').reason,
    'fresh_resolved_server_inventory_required');
  const incomplete = bridgeWith([]);
  incomplete.inventoryLedger.playerInventory = () => ({ known: true, fresh: true, fullSnapshotFresh: true,
    registryKnown: true, unresolvedItemCount: 0, observedAt: 1000 });
  assert.equal(planBedrockResourceProgression(incomplete, 'mine_coal_ore').reason,
    'fresh_resolved_server_inventory_required');
  const future = bridgeWith([]);
  future.inventoryLedger.playerInventory = () => ({ known: true, fresh: true, fullSnapshotFresh: true,
    registryKnown: true, unresolvedItemCount: 0, items: [], observedAt: 1001 });
  assert.equal(planBedrockResourceProgression(future, 'mine_coal_ore').reason,
    'fresh_resolved_server_inventory_required');
});

test('missing world session blocks planning', () => {
  const world = bridgeWith([]);
  world.spawned = false;
  assert.equal(planBedrockResourceProgression(world, 'mine_wood_log').reason,
    'authenticated_spawned_bedrock_world_required');
});
