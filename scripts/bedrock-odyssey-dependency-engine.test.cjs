'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { CATALOG } = require('./bedrock-odyssey-skill-library.cjs');
const {
  dependencyOrder,
  planBedrockOdysseyDependencyWorkflow,
  startBedrockOdysseyDependencyWorkflow,
  tickBedrockOdysseyDependencyWorkflow,
  cancelBedrockOdysseyDependencyWorkflow,
  summarizeBedrockOdysseyDependencyEngine,
  outputSpecForSkill
} = require('./bedrock-odyssey-dependency-engine.cjs');
const { BedrockActionTimeManager } = require('./bedrock-action-time-manager.cjs');

function makeWorld() {
  let now = 1000;
  let targetNumber = 0;
  let inventory = {
    known: true, fresh: true, fullSnapshotFresh: true, registryKnown: true,
    unresolvedItemCount: 0, generation: 1, revision: 1, observedAt: now, items: []
  };
  let currentTarget = null;
  const craftCalls = [];
  const world = {
    clock: () => now,
    setNow(value) { now = value; },
    spawned: true, closed: false, dimension: 0, itemStackNetManager: true,
    position: { x: 0.5, y: 64, z: 0.5 },
    positionUsable: () => true,
    inventoryLedger: {
      playerInventory: () => ({ ...inventory, observedAt: now,
        items: inventory.items.map(item => ({ ...item })) })
    },
    setInventory(itemName, count) {
      inventory = {
        ...inventory, revision: inventory.revision + 1, observedAt: now,
        items: count > 0 ? [{ empty: false, slot: 0, itemName, count }] : []
      };
    },
    setInventoryItems(items) {
      inventory = { ...inventory, revision: inventory.revision + 1, observedAt: now,
        items: items.map((item, slot) => ({ empty: false, slot, ...item })) };
    },
    recipeCatalog: {
      recipes: [
        {
          supported: true, id: 'pale_oak_planks', networkId: 201,
          resultItem: 'minecraft:pale_oak_planks', resultCount: 4,
          ingredients: [{ name: 'minecraft:pale_oak_log', count: 1 }]
        },
        {
          supported: true, id: 'pale_oak_sticks', networkId: 202,
          resultItem: 'minecraft:stick', resultCount: 4,
          ingredients: [{ name: 'minecraft:pale_oak_planks', count: 2 }]
        },
        {
          supported: true, id: 'pale_oak_crafting_table', networkId: 203,
          resultItem: 'minecraft:crafting_table', resultCount: 1,
          ingredients: [{ name: 'minecraft:pale_oak_planks', count: 4 }]
        }
      ]
    },
    findNearbyResourceTarget(resource, options = {}) {
      if (resource !== 'wood') return null;
      if (options.blockName && options.blockName !== 'minecraft:pale_oak_log') return null;
      targetNumber++;
      return { x: 1 + (targetNumber % 3), y: 64, z: 0 };
    },
    terrain: {
      blockObservation() {
        return { fresh: true, name: 'minecraft:pale_oak_log' };
      }
    },
    startResourceGather(skillId, position, confirmed) {
      assert.equal(skillId, 'wood_gathering');
      assert.equal(confirmed, true);
      currentTarget = { ...position };
      world.lastResourceGather = {
        status: 'awaiting_server_confirmation', resource: 'wood',
        position: { ...position }, inventoryVerified: false
      };
      return { status: 'accepted', reason: 'wood_gather_started' };
    },
    cancelResourceGather(reason) {
      world.cancelledGather = reason;
      if (currentTarget) world.lastResourceGather = {
        status: 'stopped', resource: 'wood', position: { ...currentTarget }, reason
      };
      return true;
    },
    blockBreaker: { abort(reason) { world.breakAborted = reason; } },
    pendingCraft: null,
    stackRequests: { snapshot: () => ({ pending: null }) },
    startCraftRecipe(request, args) {
      craftCalls.push({ request: { ...request }, args: { ...args } });
      return { status: 'accepted', requestId: request.requestId };
    },
    get currentTarget() { return currentTarget; },
    get craftCalls() { return craftCalls; }
  };
  return world;
}

test('all 183 catalog dependency closures are present and acyclic', () => {
  assert.equal(CATALOG.compositions.length, 183);
  for (const skill of CATALOG.compositions) {
    const graph = dependencyOrder(skill.id);
    assert.equal(graph.isValid, true, skill.id + ': ' + JSON.stringify(graph));
    assert.equal(graph.order[graph.order.length - 1], skill.id);
    for (const dependency of skill.dependencies) {
      assert.ok(graph.order.indexOf(dependency) < graph.order.indexOf(skill.id),
        dependency + ' must precede ' + skill.id);
    }
  }
});

test('dependency order counts distinct nodes once and still enforces the hard graph cap', () => {
  const wide = new Map();
  const leaves = Array.from({ length: 100 }, (_, index) => 'leaf_' + index);
  wide.set('root', { dependencies: leaves });
  for (const leaf of leaves) wide.set(leaf, { dependencies: [] });
  const valid = dependencyOrder('root', wide);
  assert.equal(valid.isValid, true);
  assert.equal(valid.order.length, 101);

  const oversized = new Map();
  const tooMany = Array.from({ length: 183 }, (_, index) => 'wide_leaf_' + index);
  oversized.set('root', { dependencies: tooMany });
  for (const leaf of tooMany) oversized.set(leaf, { dependencies: [] });
  const rejected = dependencyOrder('root', oversized);
  assert.equal(rejected.isValid, false);
  assert.ok(rejected.missing.includes('dependency_graph_node_limit'));
});

test('dependency engine summary reports the native catalog and real executor coverage', () => {
  const summary = summarizeBedrockOdysseyDependencyEngine();
  assert.equal(summary.skillCount, 183);
  assert.equal(summary.executorBackedCount, 104);
  assert.equal(summary.noExecutorRegisteredCount, 79);
  assert.equal(summary.sequentialExecution, true);
  assert.equal(summary.verifiedPostconditionsRequired, true);
  assert.equal(summary.failClosedOnMissingExecutor, true);
});

test('wooden-pickaxe planning exposes the actual first prerequisite and known material budget', () => {
  const world = makeWorld();
  const plan = planBedrockOdysseyDependencyWorkflow(world, 'craft_wooden_pickaxe');
  assert.equal(plan.canStart, true);
  assert.equal(plan.strategy, 'dependency_graph');
  assert.equal(plan.firstStep.skillId, 'mine_wood_log');
  assert.equal(plan.goalCanComplete, false);
  assert.ok(plan.steps.some(step => step.skillId === 'craft_wooden_planks' && step.requiredCount === 9));
  assert.ok(plan.steps.some(step => step.skillId === 'craft_crafting_table' && step.requiredCount === 1));
  assert.ok(plan.steps.some(step => step.skillId === 'craft_sticks' && step.requiredCount === 2));
  assert.ok(plan.goalBlocker);
});

test('Run requires confirmation and starts only the first verified wood dependency', () => {
  const world = makeWorld();
  const preview = startBedrockOdysseyDependencyWorkflow(world, 'craft_wooden_pickaxe', {}, {});
  assert.equal(preview.reason, 'confirmation_required');
  assert.equal(world.currentTarget, null);
  const started = startBedrockOdysseyDependencyWorkflow(world, 'craft_wooden_pickaxe', {}, { confirmed: true });
  assert.equal(started.status, 'running');
  assert.equal(started.dependencyAware, true);
  assert.equal(started.activeStep.skillId, 'mine_wood_log');
  assert.equal(world.lastResourceGather.resource, 'wood');
  assert.equal(world.currentTarget !== null, true);
  assert.equal(world.craftCalls.length, 0);
});

test('the scheduler repeats only verified wood gathers until the required quantity, then plans planks', () => {
  const world = makeWorld();
  const started = startBedrockOdysseyDependencyWorkflow(world, 'craft_wooden_pickaxe', {}, { confirmed: true });
  assert.equal(started.status, 'running');

  for (let count = 1; count <= 3; count++) {
    world.setNow(1000 + count * 1000);
    world.setInventory('minecraft:pale_oak_log', count);
    world.lastResourceGather = {
      status: 'collected', resource: 'wood',
      position: { ...world.currentTarget }, inventoryVerified: true,
      completedAt: world.clock()
    };
    const next = tickBedrockOdysseyDependencyWorkflow(world);
    if (count < 3) {
      assert.equal(next.status, 'running');
      assert.equal(next.activeStep.skillId, 'mine_wood_log');
      assert.equal(world.craftCalls.length, 0);
    } else {
      assert.equal(next.status, 'running');
      assert.equal(next.activeStep.skillId, 'craft_wooden_planks');
      assert.equal(world.craftCalls.length, 1);
      assert.equal(world.craftCalls[0].args.resultItem, 'minecraft:pale_oak_planks');
      assert.equal(world.craftCalls[0].args.timesCrafted, 3);
    }
  }
});


test('a resource target that disappears between planning and dispatch is rejected, not accepted', () => {
  const world = makeWorld();
  let observations = 0;
  world.findNearbyResourceTarget = resource => {
    if (resource !== 'wood') return null;
    observations++;
    return observations <= 2 ? { x: 2, y: 64, z: 0 } : null;
  };
  const result = startBedrockOdysseyDependencyWorkflow(
    world, 'craft_wooden_pickaxe', {}, { confirmed: true }
  );
  assert.equal(observations >= 3, true);
  assert.equal(result.status, 'blocked');
  assert.equal(result.accepted, false);
  assert.equal(world.lastResourceGather, undefined);
});

test('missing nearby resource blocks a dependency workflow without sending gameplay commands', () => {
  const world = makeWorld();
  world.findNearbyResourceTarget = () => null;
  const plan = planBedrockOdysseyDependencyWorkflow(world, 'craft_wooden_pickaxe');
  assert.equal(plan.canStart, false);
  assert.equal(plan.blockedStep, 'mine_wood_log');
  assert.equal(plan.reason, 'fresh_nearby_wood_target_required');
  assert.equal(world.currentTarget, null);
  assert.equal(world.craftCalls.length, 0);
});

test('root wood mining ignores existing planks and dispatches a real log gather', () => {
  const world = makeWorld();
  world.setInventory('minecraft:pale_oak_planks', 4);
  world.actionTimeManager = new BedrockActionTimeManager({ clock: world.clock });
  const started = startBedrockOdysseyDependencyWorkflow(
    world, 'mine_wood_log', {}, { confirmed: true }
  );
  assert.equal(started.status, 'running');
  assert.equal(started.activeStep.skillId, 'mine_wood_log');
  assert.deepEqual(started.limits, { maxGraphNodes: 183, maxStepAttempts: 8 });
  assert.ok(world.currentTarget, 'existing planks cannot satisfy a root log-mining goal');
});

test('root wood requests above the safe gather-attempt budget are blocked before dispatch', () => {
  const world = makeWorld();
  world.setInventory('minecraft:pale_oak_planks', 4);
  const plan = planBedrockOdysseyDependencyWorkflow(world, 'mine_wood_log', { count: 9 });
  assert.equal(plan.canStart, false);
  assert.equal(plan.reason, 'requested_wood_gather_exceeds_safe_attempt_budget');
  assert.equal(world.currentTarget, null);
});

test('an already-satisfied Run is persisted as the latest completed workflow', () => {
  const world = makeWorld();
  world.setInventory('minecraft:pale_oak_log', 1);
  world.actionTimeManager = new BedrockActionTimeManager({ clock: world.clock });
  const started = startBedrockOdysseyDependencyWorkflow(
    world, 'mine_wood_log', {}, { confirmed: true }
  );
  assert.equal(started.status, 'completed');
  assert.equal(started.verified, true);
  assert.equal(tickBedrockOdysseyDependencyWorkflow(world).status, 'completed');
  assert.equal(tickBedrockOdysseyDependencyWorkflow(world).reason,
    'root_goal_already_satisfied_by_authoritative_state');
});

test('dependency deadline cancels an owned crafting-table setup', () => {
  const world = makeWorld();
  world.setInventoryItems([
    { itemName: 'minecraft:crafting_table', count: 1 },
    { itemName: 'minecraft:pale_oak_planks', count: 3 },
    { itemName: 'minecraft:stick', count: 2 }
  ]);
  world.recipeCatalog.recipes.push({
    supported: true, id: 'pale_oak_wooden_pickaxe', networkId: 204,
    resultItem: 'minecraft:wooden_pickaxe', resultCount: 1,
    gridSize: 3, requiresCraftingTable: true,
    ingredients: [
      { name: 'minecraft:pale_oak_planks', count: 3 },
      { name: 'minecraft:stick', count: 2 }
    ]
  });
  let tableOpen = false;
  world.hasOpenCraftingTable = () => tableOpen;
  world.startCraftingTableSetup = confirmed => {
    assert.equal(confirmed, true);
    return { status: 'accepted', reason: 'table_setup_started' };
  };
  world.tickCraftingTableSetup = () => ({ status: 'blocked', reason: 'crafting_table_setup_timeout' });
  world.cancelCraftingTableSetup = reason => { world.cancelledSetup = reason; return true; };
  const started = startBedrockOdysseyDependencyWorkflow(
    world, 'craft_wooden_pickaxe', {}, { confirmed: true }
  );
  assert.equal(started.activeStep.skillId, 'prepare_crafting_table_session');
  world.setNow(started.startedAt + 121000);
  const ended = tickBedrockOdysseyDependencyWorkflow(world);
  assert.equal(ended.status, 'blocked');
  assert.match(world.cancelledSetup, /crafting_table_setup_timeout/);
});

test('dependency scheduler records each basic skill action through the shared time manager and waits for server verification', () => {
  const world = makeWorld();
  const manager = new BedrockActionTimeManager({ clock: world.clock });
  world.actionTimeManager = manager;
  const position = { x: 1, y: 64, z: 0 };
  world.findNearbyResourceTarget = resource => resource === 'wood' ? position : null;
  world.terrain.blockObservation = () => ({ fresh: true, name: 'minecraft:pale_oak_log' });

  const started = startBedrockOdysseyDependencyWorkflow(
    world, 'mine_wood_log', {}, { confirmed: true }
  );
  assert.equal(started.status, 'running');
  assert.equal(started.activeActionTiming.action, 'break_block');
  assert.equal(manager.snapshot().pending.length, 1);

  world.setNow(1250);
  world.setInventory('minecraft:pale_oak_log', 1);
  world.lastResourceGather = {
    status: 'collected', resource: 'wood', position: { ...position },
    inventoryVerified: true, completedAt: world.clock()
  };
  const completed = tickBedrockOdysseyDependencyWorkflow(world);
  assert.equal(completed.status, 'completed');
  assert.equal(completed.lastActionTiming.action, 'break_block');
  assert.equal(completed.lastActionTiming.serverConfirmed, true);
  assert.equal(completed.lastActionTiming.elapsedMs, 250);
  assert.equal(completed.lastActionTiming.withinTarget, true);
  assert.equal(manager.snapshot().pending.length, 0);
  assert.equal(manager.snapshot().byAction.break_block.count, 1);
});

test('cancelling a dependency workflow aborts the active wood transaction', () => {
  const world = makeWorld();
  const started = startBedrockOdysseyDependencyWorkflow(world, 'craft_wooden_pickaxe', {}, { confirmed: true });
  assert.equal(started.status, 'running');
  assert.equal(cancelBedrockOdysseyDependencyWorkflow(world, 'user_cancelled'), true);
  assert.equal(world.cancelledGather, 'user_cancelled');
  assert.equal(world.breakAborted, 'user_cancelled');
  assert.equal(tickBedrockOdysseyDependencyWorkflow(world).status, 'cancelled');
});

test('a skill without a native Bedrock executor remains blocked instead of trusting catalog metadata', () => {
  const world = makeWorld();
  const plan = planBedrockOdysseyDependencyWorkflow(world, 'kill_one_cow');
  assert.equal(plan.canStart, false);
  assert.equal(plan.reason, 'bedrock_executor_not_registered');
});


test('wooden-pickaxe plan can start verified table setup when every material prerequisite is already present', () => {
  const world = makeWorld();
  world.setInventoryItems([
    { itemName: 'minecraft:pale_oak_log', count: 3 },
    { itemName: 'minecraft:pale_oak_planks', count: 9 },
    { itemName: 'minecraft:stick', count: 2 },
    { itemName: 'minecraft:crafting_table', count: 1 }
  ]);
  world.recipeCatalog.recipes.push({
    supported: true, id: 'pale_oak_wooden_pickaxe', networkId: 204,
    resultItem: 'minecraft:wooden_pickaxe', resultCount: 1,
    gridSize: 3, requiresCraftingTable: true,
    ingredients: [{ name: 'minecraft:pale_oak_planks', count: 3 },
      { name: 'minecraft:stick', count: 2 }]
  });

  world.hasOpenCraftingTable = () => false;
  world.startCraftingTableSetup = confirmed => {
    assert.equal(confirmed, true, 'the parent workflow carries explicit user confirmation');
    return { status: 'accepted', reason: 'moving_table_to_hotbar' };
  };
  const plan = planBedrockOdysseyDependencyWorkflow(world, 'craft_wooden_pickaxe');
  assert.equal(plan.canStart, true);
  assert.equal(plan.firstStep.skillId, 'prepare_crafting_table_session');
  assert.equal(plan.goalCanComplete, false);
  assert.equal(plan.goalBlocker, 'crafting_table_session_not_open');
});

test('dependency scheduler waits for verified table placement and open before dispatching 3x3 pickaxe recipe', () => {
  const world = makeWorld();
  world.setInventoryItems([
    { itemName: 'minecraft:pale_oak_log', count: 3 },
    { itemName: 'minecraft:pale_oak_planks', count: 9 },
    { itemName: 'minecraft:stick', count: 2 },
    { itemName: 'minecraft:crafting_table', count: 1 }
  ]);
  world.recipeCatalog.recipes.push({
    supported: true, id: 'pale_oak_wooden_pickaxe', networkId: 204,
    resultItem: 'minecraft:wooden_pickaxe', resultCount: 1,
    gridSize: 3, requiresCraftingTable: true,
    ingredients: [
      { name: 'minecraft:pale_oak_planks', count: 3 },
      { name: 'minecraft:stick', count: 2 }
    ]
  });
  let tableOpen = false;
  let setupTicks = 0;
  world.hasOpenCraftingTable = () => tableOpen;
  world.startCraftingTableSetup = confirmed => {
    assert.equal(confirmed, true);
    return { status: 'accepted', reason: 'table_setup_started' };
  };
  world.tickCraftingTableSetup = () => {
    setupTicks++;
    tableOpen = true;
    return { status: 'completed', verified: true, reason: 'server_table_window_open' };
  };
  const started = startBedrockOdysseyDependencyWorkflow(
    world, 'craft_wooden_pickaxe', {}, { confirmed: true }
  );
  assert.equal(started.status, 'running');
  assert.equal(started.activeStep.skillId, 'prepare_crafting_table_session');
  assert.equal(world.craftCalls.length, 0);
  const afterSetup = tickBedrockOdysseyDependencyWorkflow(world);
  assert.equal(setupTicks, 1);
  assert.equal(tableOpen, true);
  assert.equal(world.craftCalls.length, 1);
  assert.equal(world.craftCalls[0].args.resultItem, 'minecraft:wooden_pickaxe');
  assert.equal(afterSetup.activeStep.skillId, 'craft_wooden_pickaxe');
});


test('explicit result item IDs are normalized identically for dependency planning and verification',()=>{
 const spec=outputSpecForSkill('craft_wooden_planks',{
  resultItem:' MINECRAFT:OAK_PLANKS '
 });
 assert.deepEqual(spec,{kind:'item',itemName:'minecraft:oak_planks'});
});


test('pickaxe setup uses current recipe ingredients instead of static material totals',()=>{
 const world=makeWorld();
 world.setInventoryItems([
  {itemName:'minecraft:crafting_table',count:1},
  {itemName:'minecraft:oak_planks',count:3},
  {itemName:'minecraft:stick',count:2}
 ]);
 world.recipeCatalog.recipes.push({
  supported:true,id:'oak_wooden_pickaxe',networkId:204,
  resultItem:'minecraft:wooden_pickaxe',resultCount:1,
  gridSize:3,requiresCraftingTable:true,
  ingredients:[{name:'minecraft:oak_planks',count:3},{name:'minecraft:stick',count:2}]
 });
 world.hasOpenCraftingTable=()=>false;
 world.startCraftingTableSetup=()=>({status:'accepted'});
 const plan=planBedrockOdysseyDependencyWorkflow(world,'craft_wooden_pickaxe');
 assert.equal(plan.canStart,true);
 assert.equal(plan.firstStep.skillId,'prepare_crafting_table_session');
 assert.equal(plan.reason,'observed_pickaxe_recipe_and_all_ingredients_ready_for_table_setup');
});

test('crafting-table setup runs before static materials and skips already satisfied recipe ingredients', () => {
  const world = makeWorld();
  world.setInventoryItems([
    { itemName: 'minecraft:crafting_table', count: 1 },
    { itemName: 'minecraft:pale_oak_planks', count: 3 },
    { itemName: 'minecraft:stick', count: 2 }
  ]);
  world.recipeCatalog.recipes.push({
    supported: true, id: 'pale_oak_wooden_pickaxe', networkId: 204,
    resultItem: 'minecraft:wooden_pickaxe', resultCount: 1,
    gridSize: 3, requiresCraftingTable: true,
    ingredients: [
      { name: 'minecraft:pale_oak_planks', count: 3 },
      { name: 'minecraft:stick', count: 2 }
    ]
  });
  let tableOpen = false;
  let setupTicks = 0;
  world.hasOpenCraftingTable = () => tableOpen;
  world.startCraftingTableSetup = confirmed => {
    assert.equal(confirmed, true);
    return { status: 'accepted', reason: 'table_setup_started' };
  };
  world.tickCraftingTableSetup = () => {
    setupTicks++;
    tableOpen = true;
    return { status: 'completed', verified: true, reason: 'server_table_window_open' };
  };

  const started = startBedrockOdysseyDependencyWorkflow(
    world, 'craft_wooden_pickaxe', {}, { confirmed: true }
  );
  assert.equal(started.status, 'running');
  assert.equal(started.activeStep.skillId, 'prepare_crafting_table_session');
  assert.equal(world.currentTarget, null, 'static wood gathering must not run before table setup');
  assert.equal(world.craftCalls.length, 0);

  const afterSetup = tickBedrockOdysseyDependencyWorkflow(world);
  assert.equal(setupTicks, 1);
  assert.equal(tableOpen, true);
  assert.equal(world.currentTarget, null, 'already-present recipe ingredients must skip static material steps');
  assert.equal(world.craftCalls.length, 1);
  assert.equal(world.craftCalls[0].args.resultItem, 'minecraft:wooden_pickaxe');
  assert.equal(afterSetup.activeStep.skillId, 'craft_wooden_pickaxe');
});

test('after table setup only a recipe ingredient that became missing is scheduled', () => {
  const world = makeWorld();
  world.setInventoryItems([
    { itemName: 'minecraft:crafting_table', count: 1 },
    { itemName: 'minecraft:pale_oak_planks', count: 3 },
    { itemName: 'minecraft:stick', count: 2 },
    { itemName: 'minecraft:pale_oak_log', count: 1 }
  ]);
  world.recipeCatalog.recipes.push({
    supported: true, id: 'pale_oak_wooden_pickaxe', networkId: 204,
    resultItem: 'minecraft:wooden_pickaxe', resultCount: 1,
    gridSize: 3, requiresCraftingTable: true,
    ingredients: [
      { name: 'minecraft:pale_oak_planks', count: 3 },
      { name: 'minecraft:stick', count: 2 }
    ]
  });
  let tableOpen = false;
  world.hasOpenCraftingTable = () => tableOpen;
  world.startCraftingTableSetup = confirmed => {
    assert.equal(confirmed, true);
    return { status: 'accepted', reason: 'table_setup_started' };
  };
  world.tickCraftingTableSetup = () => {
    tableOpen = true;
    world.setInventoryItems([
      { itemName: 'minecraft:crafting_table', count: 1 },
      { itemName: 'minecraft:pale_oak_planks', count: 2 },
      { itemName: 'minecraft:stick', count: 2 },
      { itemName: 'minecraft:pale_oak_log', count: 1 }
    ]);
    return { status: 'completed', verified: true, reason: 'server_table_window_open' };
  };

  const started = startBedrockOdysseyDependencyWorkflow(
    world, 'craft_wooden_pickaxe', {}, { confirmed: true }
  );
  assert.equal(started.activeStep.skillId, 'prepare_crafting_table_session');
  const afterSetup = tickBedrockOdysseyDependencyWorkflow(world);
  assert.equal(afterSetup.status, 'running');
  assert.equal(afterSetup.activeStep.skillId, 'craft_wooden_planks');
  assert.equal(world.currentTarget, null, 'available log stock should avoid a wood-gather dependency');
  assert.equal(world.craftCalls[0].args.resultItem, 'minecraft:pale_oak_planks');
  assert.equal(world.craftCalls[0].args.timesCrafted, 1);
});

test('crafting-table setup stays blocked without an observed supported pickaxe recipe',()=>{
 const world=makeWorld();
 world.setInventoryItems([
  {itemName:'minecraft:crafting_table',count:1},
  {itemName:'minecraft:oak_planks',count:3},
  {itemName:'minecraft:stick',count:2}
 ]);
 world.hasOpenCraftingTable=()=>false;
 world.startCraftingTableSetup=()=>({status:'accepted'});
 const plan=planBedrockOdysseyDependencyWorkflow(world,'craft_wooden_pickaxe');
 assert.notEqual(plan.firstStep?.skillId,'prepare_crafting_table_session',
  'an unsupported pickaxe recipe must not trigger crafting-table placement');
});
