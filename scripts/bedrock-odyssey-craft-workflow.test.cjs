'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildCraftPlan,
  startBedrockOdysseyCraftWorkflow,
  tickBedrockOdysseyCraftWorkflow,
  cancelBedrockOdysseyCraftWorkflow,
  snapshotBedrockOdysseyCraftWorkflow
} = require('./bedrock-odyssey-craft-workflow.cjs');

function makeWorld(items = [{ itemName: 'minecraft:oak_log', count: 1 }]) {
  let now = 1000;
  const inventory = {
    known: true, fresh: true, fullSnapshotFresh: true, registryKnown: true,
    unresolvedItemCount: 0, generation: 1, revision: 1, observedAt: now,
    items: items.map((item, index) => ({
      empty: false, slot: index, itemName: item.itemName, count: item.count
    }))
  };
  const recipes = [
    { supported: true, id: 'oak_planks', networkId: 11, resultItem: 'minecraft:oak_planks',
      resultCount: 4, ingredients: [{ name: 'minecraft:oak_log', count: 1 }] },
    { supported: true, id: 'sticks', networkId: 12, resultItem: 'minecraft:stick',
      resultCount: 4, ingredients: [{ name: 'minecraft:oak_planks', count: 2 }] },
    { supported: true, id: 'crafting_table', networkId: 13, resultItem: 'minecraft:crafting_table',
      resultCount: 1, ingredients: [{ name: 'minecraft:oak_planks', count: 4 }] },
    { supported: true, id: 'chest', networkId: 14, resultItem: 'minecraft:chest',
      resultCount: 1, ingredients: [{ name: 'minecraft:oak_planks', count: 8 }] },
    { supported: true, id: 'wooden_pickaxe', networkId: 15, resultItem: 'minecraft:wooden_pickaxe',
      resultCount: 1, gridSize: 3, requiresCraftingTable: true,
      ingredients: [{ name: 'minecraft:oak_planks', count: 3 }, { name: 'minecraft:stick', count: 2 }] }
  ];
  const world = {
    closed: false, spawned: true, itemStackNetManager: true,
    clock: () => now,
    setNow(value) { now = value; },
    inventoryLedger: { playerInventory: () => ({ ...inventory, observedAt: now }) },
    recipeCatalog: { recipes },
    calls: [],
    startCraftRecipe(raw, args) {
      this.calls.push({ raw: { ...raw }, args: { ...args } });
      return { status: 'accepted' };
    },
    pendingCraft: null,
    lastCraft: null
  };
  return world;
}

test('crafting-table workflow resolves log -> four planks -> crafting table in dependency order', () => {
  const world = makeWorld();
  const plan = buildCraftPlan('craft_crafting_table', world);
  assert.equal(plan.status, 'ready');
  assert.equal(plan.resultItem, 'minecraft:crafting_table');
  assert.deepEqual(plan.steps.map(step => step.resultItem), [
    'minecraft:oak_planks', 'minecraft:crafting_table'
  ]);
  assert.deepEqual(plan.steps.map(step => step.timesCrafted), [1, 1]);
  assert.equal(plan.steps[0].outputExpected, 4);
});


test('stripped wood logs resolve to the matching unstripped planks family', () => {
  const world = makeWorld([{ itemName: 'minecraft:stripped_mangrove_log', count: 1 }]);
  world.recipeCatalog.recipes.unshift({
    supported: true, id: 'mangrove_planks', networkId: 31,
    resultItem: 'minecraft:mangrove_planks', resultCount: 4,
    ingredients: [{ name: 'minecraft:stripped_mangrove_log', count: 1 }]
  });
  const plan = buildCraftPlan('craft_wooden_planks', world);
  assert.equal(plan.status, 'ready');
  assert.equal(plan.resultItem, 'minecraft:mangrove_planks');
});

test('wood-specific crafting-table recipe is selected from the observed log variant', () => {
  const world = makeWorld([{ itemName: 'minecraft:oak_log', count: 1 }]);
  world.recipeCatalog.recipes.push(
    { supported: true, id: 'spruce_planks', networkId: 21, resultItem: 'minecraft:spruce_planks',
      resultCount: 4, ingredients: [{ name: 'minecraft:spruce_log', count: 1 }] },
    { supported: true, id: 'spruce_crafting_table', networkId: 22, resultItem: 'minecraft:crafting_table',
      resultCount: 1, ingredients: [{ name: 'minecraft:spruce_planks', count: 4 }] }
  );
  const plan = buildCraftPlan('craft_crafting_table', world);
  assert.equal(plan.status, 'ready');
  assert.deepEqual(plan.steps.map(step => step.recipeId), ['oak_planks', 'crafting_table']);
});

test('partial matching planks preserve the correct wood variant and expose missing logs', () => {
  const world = makeWorld([{ itemName: 'minecraft:oak_planks', count: 2 }]);
  world.recipeCatalog.recipes.push(
    { supported: true, id: 'spruce_planks', networkId: 21, resultItem: 'minecraft:spruce_planks',
      resultCount: 4, ingredients: [{ name: 'minecraft:spruce_log', count: 1 }] },
    { supported: true, id: 'spruce_crafting_table', networkId: 22, resultItem: 'minecraft:crafting_table',
      resultCount: 1, ingredients: [{ name: 'minecraft:spruce_planks', count: 4 }] }
  );
  const plan = buildCraftPlan('craft_crafting_table', world);
  assert.equal(plan.status, 'blocked');
  assert.equal(plan.missingItem, 'minecraft:oak_log');
});

test('stick workflow consumes two planks and produces four sticks', () => {
  const world = makeWorld([{ itemName: 'minecraft:oak_planks', count: 2 }]);
  const plan = buildCraftPlan('craft_sticks', world);
  assert.equal(plan.status, 'ready');
  assert.equal(plan.resultItem, 'minecraft:stick');
  assert.equal(plan.steps.length, 1);
  assert.equal(plan.steps[0].timesCrafted, 1);
  assert.equal(plan.steps[0].outputExpected, 4);
});

test('crafting workflow refuses to invent missing raw resources', () => {
  const world = makeWorld([]);
  const plan = buildCraftPlan('craft_crafting_table', world);
  assert.equal(plan.status, 'blocked');
  assert.equal(plan.reason, 'no_supported_server_recipe_for_result_item');
  assert.equal(plan.missingItem, 'minecraft:oak_log');
});

test('crafting workflow gathers a nearby verified log before planning the starter recipe chain', () => {
  const world = makeWorld([]);
  let gatherCalls = 0;
  let selectedOptions = null;
  world.findNearbyResourceTarget = (resource, options) => {
    selectedOptions = options;
    return resource === 'wood' ? { x: 8, y: 64, z: 8 } : null;
  };
  world.startResourceGather = (skillId, position, confirmed) => {
    gatherCalls++;
    assert.equal(skillId, 'wood_gathering');
    assert.deepEqual(position, { x: 8, y: 64, z: 8 });
    assert.equal(confirmed, true);
    world.lastResourceGather = { status: 'awaiting_server_confirmation', inventoryVerified: false };
    return { status: 'accepted' };
  };
  const started = startBedrockOdysseyCraftWorkflow(world, 'craft_crafting_table', {}, {
    confirmed: true
  });
  assert.equal(started.status, 'running');
  assert.equal(started.phase, 'gathering');
  assert.equal(gatherCalls, 1);
  assert.deepEqual(selectedOptions, { blockName: 'minecraft:oak_log' });
  assert.equal(world.calls.length, 0, 'crafting must wait for verified resource acquisition');

  const inventory = world.inventoryLedger.playerInventory();
  inventory.items.push({ empty: false, slot: 1, itemName: 'minecraft:oak_log', count: 1 });
  world.inventoryLedger.playerInventory = () => ({
    ...inventory, fresh: true, fullSnapshotFresh: true, registryKnown: true,
    unresolvedItemCount: 0, revision: 2, generation: 1, observedAt: world.clock()
  });
  world.lastResourceGather = {
    status: 'collected', inventoryVerified: true,
    reason: 'server_block_change_and_inventory_increase_observed'
  };
  const next = tickBedrockOdysseyCraftWorkflow(world);
  assert.equal(next.phase, 'crafting');
  assert.equal(next.status, 'running');
  assert.equal(world.calls.length, 1);
  assert.equal(world.calls[0].args.resultItem, 'minecraft:oak_planks');
});

test('resource workflow gathers multiple logs when a recipe dependency needs them', () => {
  const world = makeWorld([]);
  let gatherCalls = 0;
  world.findNearbyResourceTarget = () => ({ x: 8 + gatherCalls, y: 64, z: 8 });
  world.startResourceGather = (skillId, position, confirmed) => {
    gatherCalls++;
    assert.equal(skillId, 'wood_gathering');
    assert.equal(confirmed, true);
    world.lastResourceGather = { status: 'awaiting_server_confirmation', inventoryVerified: false };
    return { status: 'accepted' };
  };
  const started = startBedrockOdysseyCraftWorkflow(world, 'craft_chest', {}, { confirmed: true });
  assert.equal(started.phase, 'gathering');
  assert.equal(gatherCalls, 1);
  const observed = world.inventoryLedger.playerInventory();
  observed.items.push({ empty: false, slot: 1, itemName: 'minecraft:oak_log', count: 1 });
  world.inventoryLedger.playerInventory = () => ({
    ...observed, fresh: true, fullSnapshotFresh: true, registryKnown: true,
    unresolvedItemCount: 0, revision: 2, generation: 1, observedAt: world.clock()
  });
  world.lastResourceGather = { status: 'collected', inventoryVerified: true };
  const secondGather = tickBedrockOdysseyCraftWorkflow(world);
  assert.equal(secondGather.phase, 'gathering');
  assert.equal(gatherCalls, 2);
  assert.equal(world.calls.length, 0);

  observed.items[0].count = 2;
  world.inventoryLedger.playerInventory = () => ({
    ...observed, fresh: true, fullSnapshotFresh: true, registryKnown: true,
    unresolvedItemCount: 0, revision: 3, generation: 1, observedAt: world.clock()
  });
  world.lastResourceGather = { status: 'collected', inventoryVerified: true };
  const crafting = tickBedrockOdysseyCraftWorkflow(world);
  assert.equal(crafting.phase, 'crafting');
  assert.equal(world.calls.length, 1);
  assert.equal(world.calls[0].args.resultItem, 'minecraft:oak_planks');
  assert.equal(world.calls[0].args.timesCrafted, 2);
});

test('wood acquisition does not guess when no fresh nearby target is available', () => {
  const world = makeWorld([]);
  world.findNearbyResourceTarget = () => null;
  world.startResourceGather = () => { throw new Error('must not dispatch without a target'); };
  const result = startBedrockOdysseyCraftWorkflow(world, 'craft_crafting_table', {}, {
    confirmed: true
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'no_fresh_verified_wood_log_within_interaction_range');
  assert.equal(world.calls.length, 0);
});

test('3x3 recipe is retained but blocked until a server-observed crafting table is open', () => {
  const world = makeWorld([
    { itemName: 'minecraft:oak_planks', count: 3 },
    { itemName: 'minecraft:stick', count: 2 }
  ]);
  const blocked = buildCraftPlan('craft_wooden_pickaxe', world);
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.reason, 'crafting_table_session_required');
  world.hasOpenCraftingTable = () => true;
  const ready = buildCraftPlan('craft_wooden_pickaxe', world);
  assert.equal(ready.status, 'ready');
  assert.equal(ready.resultItem, 'minecraft:wooden_pickaxe');
  assert.equal(ready.steps[0].recipeId, 'wooden_pickaxe');
});

test('workflow serializes craft transactions and advances only on ack plus inventory verification', () => {
  const world = makeWorld();
  const started = startBedrockOdysseyCraftWorkflow(world, 'odyssey_craft_crafting_table', {}, {
    confirmed: true
  });
  assert.equal(started.status, 'running');
  assert.equal(started.executable, true);
  assert.equal(world.calls.length, 1);
  assert.equal(world.calls[0].args.resultItem, 'minecraft:oak_planks');
  const firstRequestId = world.calls[0].raw.requestId;

  world.lastCraft = {
    requestId: firstRequestId, status: 'ok',
    serverAcknowledged: true, inventoryVerified: true
  };
  const second = tickBedrockOdysseyCraftWorkflow(world);
  assert.equal(second.status, 'running');
  assert.equal(second.stepIndex, 1);
  assert.equal(world.calls.length, 2);
  assert.equal(world.calls[1].args.resultItem, 'minecraft:crafting_table');

  world.lastCraft = {
    requestId: world.calls[1].raw.requestId, status: 'ok',
    serverAcknowledged: true, inventoryVerified: true
  };
  const done = tickBedrockOdysseyCraftWorkflow(world);
  assert.equal(done.status, 'completed');
  assert.equal(done.stepIndex, 2);
  assert.equal(snapshotBedrockOdysseyCraftWorkflow(world).reason,
    'all_recipe_transactions_server_acknowledged_and_inventory_verified');
});

test('workflow requires confirmation and can be cancelled while awaiting a server result', () => {
  const world = makeWorld();
  const denied = startBedrockOdysseyCraftWorkflow(world, 'craft_crafting_table', {}, {});
  assert.equal(denied.reason, 'confirmation_required');
  const started = startBedrockOdysseyCraftWorkflow(world, 'craft_crafting_table', {}, {
    confirmed: true
  });
  assert.equal(started.status, 'running');
  assert.equal(cancelBedrockOdysseyCraftWorkflow(world, 'user_stop'), true);
  assert.equal(snapshotBedrockOdysseyCraftWorkflow(world).status, 'cancelled');
});


test('craft planning reserves existing planks before resolving later stick ingredients',()=>{
 const world=makeWorld([
  {itemName:'minecraft:crafting_table',count:1},
  {itemName:'minecraft:oak_planks',count:3},
  {itemName:'minecraft:oak_log',count:1}
 ]);
 world.hasOpenCraftingTable=()=>true;
 const plan=buildCraftPlan('craft_wooden_pickaxe',world);
 assert.equal(plan.status,'ready');
 assert.deepEqual(plan.steps.map(step=>step.resultItem),[
  'minecraft:oak_planks','minecraft:stick','minecraft:wooden_pickaxe'
 ]);
 assert.equal(plan.steps[0].outputExpected,4);
 assert.equal(plan.steps[1].outputExpected,4);
});
