'use strict';

const { randomUUID } = require('node:crypto');
const { CATALOG } = require('./bedrock-odyssey-skill-library.cjs');
const {
  handlerFor,
  planBedrockOdysseyExecution,
  startBedrockOdysseyExecution,
  tickBedrockOdysseyExecution,
  cancelBedrockOdysseyExecution,
  snapshotBedrockOdysseyExecution,
  summarizeBedrockOdysseyExecution
} = require('./bedrock-odyssey-execution-engine.cjs');
const { validateInventory } = require('./bedrock-recipe-catalog.cjs');

const BY_ID = new Map(CATALOG.compositions.map(skill => [skill.id, skill]));
const RUNS = new WeakMap();
const TERMINAL = new Set(['completed', 'blocked', 'failed', 'cancelled', 'interrupted']);
const MAX_GRAPH_NODES = 183;
const MAX_RUN_MS = 180000;
const MAX_STEP_ATTEMPTS = 8;
const ITEM_ID = /^minecraft:[a-z0-9_./-]{1,80}$/;
const LOG_ITEM = /^minecraft:(?:stripped_)?[a-z0-9_]+_(?:log|wood|stem|hyphae)$/;
const PLANK_ITEM = /^minecraft:[a-z0-9_]+_planks$/;

const ITEM_ALIASES = Object.freeze({
  golden_pick_axe: 'golden_pickaxe',
  goldenchestplate: 'golden_chestplate',
  ladders: 'ladder',
  sticks: 'stick',
  torches: 'torch',
  cookies: 'cookie'
});

const SKILL_OUTPUTS = Object.freeze({
  mine_cobblestone: 'minecraft:cobblestone',
  collect_cobblestone: 'minecraft:cobblestone',
  mine_coal_ore: 'minecraft:coal',
  mine_five_coal_ores: 'minecraft:coal',
  mine_iron_ore: 'minecraft:raw_iron',
  mine_five_iron_ores: 'minecraft:raw_iron',
  mine_copper_ore: 'minecraft:raw_copper',
  mine_gold_ore: 'minecraft:raw_gold',
  mine_diamond: 'minecraft:diamond',
  mine_emerald: 'minecraft:emerald',
  mine_redstone_ore: 'minecraft:redstone',
  mine_lapis_lazuli_ore: 'minecraft:lapis_lazuli',
  mine_amethyst_cluster: 'minecraft:amethyst_shard',
  mine_flint: 'minecraft:flint',
  collect_bamboo: 'minecraft:bamboo',
  collect_beetroots: 'minecraft:beetroot',
  collect_cactus_blocks: 'minecraft:cactus',
  collect_carrots: 'minecraft:carrot',
  collect_cocoa_beans: 'minecraft:cocoa_beans',
  collect_dirt: 'minecraft:dirt',
  collect_flowers: 'minecraft:poppy',
  collect_melon: 'minecraft:melon',
  collect_melon_seeds: 'minecraft:melon_seeds',
  collect_potatoes: 'minecraft:potato',
  collect_pumpkin: 'minecraft:pumpkin',
  collect_pumpkin_seeds: 'minecraft:pumpkin_seeds',
  collect_sand: 'minecraft:sand',
  collect_sandstone: 'minecraft:sandstone',
  collect_sugar_cane: 'minecraft:sugar_cane',
  collect_wheat: 'minecraft:wheat',
  collect_wheat_seeds: 'minecraft:wheat_seeds',
  kill_one_cow: 'minecraft:beef',
  kill_one_chicken: 'minecraft:chicken',
  kill_one_pig: 'minecraft:porkchop',
  kill_one_sheep: 'minecraft:mutton',
  kill_one_creeper: 'minecraft:gunpowder',
  kill_one_skeleton: 'minecraft:bone',
  kill_one_spider: 'minecraft:string',
  kill_one_zombie: 'minecraft:rotten_flesh',
  kill_one_slime: 'minecraft:slime_ball',
  smelt_all_raw_iron: 'minecraft:iron_ingot',
  smelt_five_raw_iron: 'minecraft:iron_ingot',
  smelt_all_raw_copper: 'minecraft:copper_ingot',
  smelt_all_raw_gold: 'minecraft:gold_ingot',
  smelt_cactus_into_green_dye: 'minecraft:green_dye',
  smelt_sand_into_glass: 'minecraft:glass',
  cook_beef: 'minecraft:cooked_beef',
  cook_chicken: 'minecraft:cooked_chicken',
  cook_mutton: 'minecraft:cooked_mutton',
  cook_porkchop: 'minecraft:cooked_porkchop'
});

// These quantities are the known starter-survival recipe chain, not guesses
// applied to every skill. They include the 4 planks for a table, 2 for sticks,
// and 3 for the wooden pickaxe itself.
const GOAL_REQUIREMENTS = Object.freeze({
  craft_wooden_planks: Object.freeze({ mine_wood_log: 1 }),
  craft_crafting_table: Object.freeze({ mine_wood_log: 1, craft_wooden_planks: 4 }),
  craft_sticks: Object.freeze({ mine_wood_log: 1, craft_wooden_planks: 2 }),
  craft_wooden_pickaxe: Object.freeze({
    mine_wood_log: 3, craft_wooden_planks: 9,
    craft_crafting_table: 1, craft_sticks: 2
  }),
  mine_cobblestone: Object.freeze({
    mine_wood_log: 3, craft_wooden_planks: 9,
    craft_crafting_table: 1, craft_sticks: 2,
    craft_wooden_pickaxe: 1, equip_pickaxe_or_craft_one: 1
  }),
  collect_cobblestone: Object.freeze({
    mine_wood_log: 3, craft_wooden_planks: 9,
    craft_crafting_table: 1, craft_sticks: 2,
    craft_wooden_pickaxe: 1, equip_pickaxe_or_craft_one: 1
  }),
  craft_stone_pickaxe: Object.freeze({
    mine_wood_log: 3, craft_wooden_planks: 9,
    craft_crafting_table: 1, craft_sticks: 2,
    craft_wooden_pickaxe: 1, equip_pickaxe_or_craft_one: 1,
    mine_cobblestone: 3
  })
});

function normalizeId(value) {
  return typeof value === 'string' && value.startsWith('odyssey_')
    ? value.slice('odyssey_'.length) : value;
}
function clockOf(world) {
  return typeof world?.clock === 'function' ? world.clock() : Date.now();
}
function inventoryOf(world) {
  const inventory = world?.inventoryLedger?.playerInventory?.({ maxAgeMs: 10000 });
  return validateInventory(inventory) ? inventory : null;
}
function inventoryCounts(inventory) {
  const counts = new Map();
  for (const item of inventory?.items ?? []) {
    if (!item || item.empty === true || typeof item.itemName !== 'string' ||
        !Number.isInteger(item.count) || item.count < 1) continue;
    counts.set(item.itemName, (counts.get(item.itemName) ?? 0) + item.count);
  }
  return counts;
}
function sumMatching(counts, pattern) {
  let total = 0;
  for (const [name, count] of counts) if (pattern.test(name)) total += count;
  return total;
}
function resultItemForSkill(skillId, args = {}) {
  const requestedItem = typeof args.resultItem === 'string'
    ? args.resultItem.trim().toLowerCase() : '';
  if (ITEM_ID.test(requestedItem)) return requestedItem;
  if (skillId === 'craft_wooden_planks') return null;
  if (SKILL_OUTPUTS[skillId]) return SKILL_OUTPUTS[skillId];
  const skill = BY_ID.get(skillId);
  if (!skill || !['craft', 'make'].includes(skill.family)) return null;
  let item = skillId.replace(/^craft_/, '').replace(/^make_/, '');
  item = ITEM_ALIASES[item] ?? item;
  if (skillId === 'make_bread') item = 'bread';
  if (skillId === 'make_cookies') item = 'cookie';
  if (skillId === 'make_sugar') item = 'sugar';
  const result = 'minecraft:' + item;
  return ITEM_ID.test(result) ? result : null;
}
function outputSpecForSkill(skillId, args = {}) {
  if (skillId === 'mine_wood_log') return { kind: 'wood', blockName: args.blockName ?? null };
  if (skillId === 'craft_wooden_planks' && !args.resultItem)
    return { kind: 'pattern', pattern: PLANK_ITEM };
  if (skillId.startsWith('equip_')) {
    const suffix = skillId.includes('pickaxe') ? '_pickaxe'
      : skillId.includes('axe') ? '_axe'
        : skillId.includes('hoe') ? '_hoe'
          : skillId.includes('sword') ? '_sword' : null;
    return suffix ? { kind: 'verified_hotbar', suffix } : null;
  }
  const itemName = resultItemForSkill(skillId, args);
  return itemName ? { kind: 'item', itemName } : null;
}
function outputCount(world, skillId, args = {}) {
  const spec = outputSpecForSkill(skillId, args);
  if (!spec) return null;
  // Equipment postconditions are proven by the fresh hotbar plus the matching
  // server equipment event; they must not depend on a full inventory snapshot.
  if (spec.kind === 'verified_hotbar') {
    const hotbar = world.layerThree?.hotbarItems?.();
    const now = clockOf(world);
    if (hotbar?.known !== true || !Array.isArray(hotbar.slots) ||
        !Number.isFinite(hotbar.observedAt) || now < hotbar.observedAt ||
        now - hotbar.observedAt > 10000) return 0;
    const selection = world.hotbarSelectionSnapshot?.().last;
    return selection?.status === 'verified' &&
      typeof selection.itemName === 'string' && selection.itemName.endsWith(spec.suffix) ? 1 : 0;
  }
  const inventory = inventoryOf(world);
  if (!inventory) return null;
  const counts = inventoryCounts(inventory);
  if (spec.kind === 'item') return counts.get(spec.itemName) ?? 0;
  if (spec.kind === 'pattern') return sumMatching(counts, spec.pattern);
  if (spec.kind === 'wood') {
    if (args.requireLogsOnly === true) {
      return spec.blockName ? (counts.get(spec.blockName) ?? 0) : sumMatching(counts, LOG_ITEM);
    }
    if (spec.blockName) {
      const exact = counts.get(spec.blockName) ?? 0;
      const base = spec.blockName.replace(/^minecraft:stripped_/, 'minecraft:');
      const planks = base.replace(/_(?:log|wood|stem|hyphae)$/, '_planks');
      return exact + Math.floor((counts.get(planks) ?? 0) / 4);
    }
    const logs = sumMatching(counts, LOG_ITEM);
    const planks = sumMatching(counts, PLANK_ITEM);
    return logs + Math.floor(planks / 4);
  }
  return null;
}
function isSatisfied(world, skillId, requiredCount = 1, args = {}) {
  const count = outputCount(world, skillId, args);
  return count !== null && count >= requiredCount;
}
function dependencyOrder(skillId, catalog = BY_ID) {
  const order = [], missing = [], cycles = [];
  const marks = new Map();
  function visit(id) {
    if (marks.get(id) === 2) return;
    if (marks.get(id) === 1) { cycles.push(id); return; }
    const skill = catalog?.get?.(id);
    if (!skill) { missing.push(id); return; }
    if (marks.size >= MAX_GRAPH_NODES) {
      missing.push('dependency_graph_node_limit');
      return;
    }
    marks.set(id, 1);
    for (const dependency of skill.dependencies ?? []) visit(dependency);
    marks.set(id, 2);
    order.push(id);
  }
  visit(skillId);
  return {
    order, missing: [...new Set(missing)], cycles: [...new Set(cycles)],
    isValid: missing.length === 0 && cycles.length === 0 && order.includes(skillId)
  };
}
function requiredCountsFor(rootSkillId, rootCount = 1) {
  const counts = new Map([[rootSkillId, rootCount]]);
  for (const [skillId, count] of Object.entries(GOAL_REQUIREMENTS[rootSkillId] ?? {}))
    counts.set(skillId, count);
  return counts;
}
function childArgs(skillId, requiredCount, rootSkillId, rootArgs, preferredWoodBlock) {
  if (skillId === rootSkillId) return { ...rootArgs };
  const family = BY_ID.get(skillId)?.family;
  const args = {};
  if (['craft', 'make'].includes(family)) args.count = requiredCount;
  if (skillId === 'mine_wood_log' && preferredWoodBlock) args.blockName = preferredWoodBlock;
  return args;
}
function snapshot(world) {
  const state = world && RUNS.get(world);
  if (!state) return snapshotBedrockOdysseyExecution(world);
  return {
    status: state.status,
    verified: state.status === 'completed',
    phase: state.phase,
    workflowId: state.workflowId,
    skillId: state.skillId,
    resultItem: state.resultItem,
    stepIndex: state.stepIndex,
    stepCount: state.steps.length,
    reason: state.reason,
    executor: state.activeExecutor ?? state.lastExecutor ?? 'dependency_orchestrator',
    activeStep: state.activeStep ? { ...state.activeStep } : null,
    dependenciesCompleted: state.dependenciesCompleted,
    dependenciesSkipped: state.dependenciesSkipped,
    goalCanComplete: state.goalCanComplete,
    goalBlocker: state.goalBlocker ?? null,
    activeActionTiming: state.activeTimingRequestId ? {
      requestId: state.activeTimingRequestId, action: state.activeTimingAction
    } : null,
    lastActionTiming: state.lastActionTiming ?? null,
    startedAt: state.startedAt,
    completedAt: state.completedAt,
    limits: { maxGraphNodes: MAX_GRAPH_NODES, maxStepAttempts: MAX_STEP_ATTEMPTS },
    steps: state.steps.slice(0, MAX_GRAPH_NODES).map(step => ({
      skillId: step.skillId, requiredCount: step.requiredCount,
      status: step.status, attempts: step.attempts,
      reason: step.reason ?? null
    }))
  };
}
function planBedrockOdysseyDependencyWorkflow(world, skillId, args = {}) {
  const id = normalizeId(skillId);
  const skill = BY_ID.get(id);
  if (!skill) return { status: 'blocked', canStart: false, skillId: id, reason: 'unknown_odyssey_skill' };
  if (!world || world.closed || world.spawned !== true)
    return { status: 'blocked', canStart: false, skillId: id, reason: 'authenticated_bedrock_world_required' };
  if (args.count !== undefined &&
      (!Number.isInteger(args.count) || args.count < 1 || args.count > 64))
    return { status: 'blocked', canStart: false, skillId: id, reason: 'invalid_requested_item_count' };
  const rootCount = args.count ?? 1;
  const rootArgs = id === 'mine_wood_log' ? { ...args, requireLogsOnly: true } : args;
  const rootOutputCount = outputCount(world, id, rootArgs);
  if (rootOutputCount !== null && rootOutputCount >= rootCount) {
    return {
      status: 'ready', canStart: true, strategy: 'already_satisfied',
      dependencyAware: true, skillId: id,
      steps: [{ skillId: id, requiredCount: rootCount, status: 'satisfied' }],
      goalCanComplete: true, reason: 'root_goal_already_satisfied_by_authoritative_state'
    };
  }
  if (id === 'mine_wood_log' && rootOutputCount !== null &&
      rootCount - rootOutputCount > MAX_STEP_ATTEMPTS) {
    return {
      status: 'blocked', canStart: false, skillId: id,
      reason: 'requested_wood_gather_exceeds_safe_attempt_budget',
      requiredCount: rootCount, observedCount: rootOutputCount,
      maximumAdditionalGathers: MAX_STEP_ATTEMPTS
    };
  }
  const rootPlan = planBedrockOdysseyExecution(world, id, rootArgs);
  const repeatedNonCraft = rootCount > 1 && !['craft', 'make'].includes(skill.family);
  if (rootPlan.canStart === true && !repeatedNonCraft) {
    return {
      status: 'ready', canStart: true, strategy: 'verified_single_skill_executor',
      dependencyAware: true, skillId: id, executor: rootPlan.executor,
      rootPlan, steps: [{ skillId: id, requiredCount: rootCount, status: 'ready' }],
      goalCanComplete: true, reason: 'root_skill_executor_is_ready'
    };
  }
  const graph = dependencyOrder(id);
  if (!graph.isValid) return {
    status: 'blocked', canStart: false, strategy: 'dependency_graph',
    skillId: id, dependencyOrder: graph.order, missingDependencies: graph.missing,
    dependencyCycles: graph.cycles, reason: 'dependency_graph_invalid'
  };
  if (!graph.order.length) return {
    status: 'blocked', canStart: false, skillId: id,
    reason: rootPlan.reason ?? 'skill_has_no_executable_dependency_path'
  };
  if (graph.order.length === 1 && !repeatedNonCraft) return {
    status: 'blocked', canStart: false, strategy: 'dependency_graph',
    skillId: id, rootPlan, reason: rootPlan.reason ?? 'root_executor_not_ready'
  };

  const requiredCounts = requiredCountsFor(id, rootCount);
  const inventory = inventoryOf(world);
  if (!inventory) return {
    status: 'blocked', canStart: false, strategy: 'dependency_graph',
    skillId: id, reason: 'fresh_resolved_server_inventory_required'
  };
  const steps = graph.order.map(nodeId => {
    const requiredCount = requiredCounts.get(nodeId) ?? 1;
    const nodeArgs = childArgs(nodeId, requiredCount, id, rootArgs);
    const satisfied = isSatisfied(world, nodeId, requiredCount, nodeArgs);
    return {
      skillId: nodeId, requiredCount, args: nodeArgs,
      status: satisfied ? 'satisfied' : 'pending',
      attempts: 0, reason: satisfied ? 'authoritative_inventory_or_equipment_already_satisfies_dependency' : null,
      root: nodeId === id
    };
  });
  // A closed table hides 3x3 recipes from the ordinary craft planner. If
  // the server has advertised exactly one supported wooden-pickaxe recipe and
  // the exact ingredients are already in inventory, set up the owned table
  // first instead of gathering materials from the static dependency estimate.
  if (id === 'craft_wooden_pickaxe' &&
      (inventoryCounts(inventory).get('minecraft:crafting_table') ?? 0) > 0 &&
      world.hasOpenCraftingTable?.() !== true &&
      typeof world.startCraftingTableSetup === 'function') {
    const recipes = (world.recipeCatalog?.recipes ?? []).filter(recipe =>
      recipe?.supported === true && recipe.resultItem === 'minecraft:wooden_pickaxe' &&
      (recipe.requiresCraftingTable === true || recipe.gridSize > 2) &&
      Array.isArray(recipe.ingredients));
    if (recipes.length === 1 && recipes[0].ingredients.every(ingredient =>
      typeof ingredient?.name === 'string' && Number.isInteger(ingredient.count) &&
      ingredient.count > 0 &&
      (inventoryCounts(inventory).get(ingredient.name) ?? 0) >= ingredient.count)) {
      return {
        status: 'ready', canStart: true, strategy: 'dependency_graph',
        dependencyAware: true, skillId: id, rootPlan,
        steps: steps.map(step => ({ skillId: step.skillId, requiredCount: step.requiredCount,
          status: step.status === 'satisfied' ? 'satisfied' : 'ready' })),
        firstStep: { skillId: 'prepare_crafting_table_session', requiredCount: 1 },
        goalCanComplete: false, goalBlocker: 'crafting_table_session_not_open',
        reason: 'observed_pickaxe_recipe_and_all_ingredients_ready_for_table_setup'
      };
    }
  }
  const first = steps.find(step => step.status !== 'satisfied');
  if (!first) return {
    status: 'ready', canStart: true, strategy: 'already_satisfied',
    dependencyAware: true, skillId: id, rootPlan,
    steps: steps.map(step => ({ skillId: step.skillId, requiredCount: step.requiredCount, status: step.status })),
    goalCanComplete: true, reason: 'goal_and_all_dependencies_already_satisfied'
  };
  if (first.root && rootPlan.canStart === true && repeatedNonCraft) {
    return {
      status: 'ready', canStart: true, strategy: 'dependency_graph',
      dependencyAware: true, skillId: id, rootPlan,
      steps: steps.map(step => ({ skillId: step.skillId, requiredCount: step.requiredCount,
        status: step.status === 'satisfied' ? 'satisfied' : 'ready' })),
      goalCanComplete: true, reason: 'repeatable_root_executor_is_ready'
    };
  }
  if (first.root) return {
    status: 'blocked', canStart: false, strategy: 'dependency_graph',
    dependencyAware: true, skillId: id, rootPlan,
    steps: steps.map(step => ({ skillId: step.skillId, requiredCount: step.requiredCount, status: step.status })),
    goalCanComplete: false, goalBlocker: rootPlan.reason ?? 'root_executor_not_ready',
    reason: rootPlan.reason ?? 'all_dependencies_satisfied_but_goal_executor_not_ready'
  };
  const firstPlan = planBedrockOdysseyExecution(world, first.skillId, first.args);
  if (firstPlan.canStart !== true) return {
    status: 'blocked', canStart: false, strategy: 'dependency_graph',
    dependencyAware: true, skillId: id, rootPlan,
    steps: steps.map((step, index) => ({
      skillId: step.skillId, requiredCount: step.requiredCount,
      status: step === first ? 'blocked' : step.status === 'satisfied' ? 'satisfied' : 'deferred'
    })),
    blockedStep: first.skillId,
    reason: firstPlan.reason ?? 'first_unsatisfied_dependency_not_executable',
    executionPlan: firstPlan
  };
  if (first.skillId === 'mine_wood_log' && typeof firstPlan.observedBlock === 'string') {
    first.args.blockName = firstPlan.observedBlock;
    first.preferredWoodBlock = firstPlan.observedBlock;
  }
  return {
    status: 'ready', canStart: true, strategy: 'dependency_graph',
    dependencyAware: true, skillId: id, rootPlan,
    steps: steps.map((step, index) => ({
      skillId: step.skillId, requiredCount: step.requiredCount,
      status: step.status === 'satisfied' ? 'satisfied'
        : step === first ? 'ready' : 'deferred',
      ...(step.preferredWoodBlock ? { blockName: step.preferredWoodBlock } : {})
    })),
    firstStep: { skillId: first.skillId, requiredCount: first.requiredCount },
    goalCanComplete: rootPlan.canStart === true,
    goalBlocker: rootPlan.canStart === true ? null : rootPlan.reason,
    reason: 'dependency_chain_has_a_verified_first_step'
  };
}

function timingActionForSkill(skillId) {
  const family = BY_ID.get(skillId)?.family;
  if (family === 'mine' || skillId === 'mine_wood_log') return 'break_block';
  if (family === 'collect') return 'collect_item';
  if (['craft', 'make', 'smelt', 'cook'].includes(family)) return 'craft_recipe';
  if (family === 'equip') return 'equip_item';
  if (family === 'kill') return 'attack';
  if (family === 'place' || family === 'plant') return 'place_block';
  if (family === 'hoe' || family === 'breed' || family === 'shear') return 'interact_with_block';
  if (family === 'deposit' || family === 'takeAndMove') return 'transfer_item';
  if (skillId.startsWith('eat_')) return 'eat_food';
  if (skillId.startsWith('open_')) return 'open_container';
  // Multi-stage activities such as fishing remain unbudgeted as parent workflows;
  // their primitive actions are measured individually by the shared bridge.
  return 'workflow';
}
function beginStepTiming(world, state, step) {
  const manager = world?.actionTimeManager;
  if (!manager || typeof manager.begin !== 'function' ||
      typeof manager.markDispatched !== 'function') return null;
  const requestId = 'dep_' + randomUUID().replace(/-/g, '').slice(0, 32);
  const action = timingActionForSkill(step.skillId);
  manager.begin(requestId, action);
  manager.markDispatched(requestId);
  state.activeTimingRequestId = requestId;
  state.activeTimingAction = action;
  return requestId;
}
function completeStepTiming(world, state, outcome = {}) {
  const requestId = state?.activeTimingRequestId;
  if (!requestId) return null;
  const result = world?.actionTimeManager?.complete?.(requestId, {
    status: outcome.status ?? 'completed',
    serverConfirmed: outcome.serverConfirmed === true,
    completedAt: Number.isFinite(outcome.completedAt) ? outcome.completedAt : clockOf(world)
  }) ?? null;
  state.lastActionTiming = result;
  state.activeTimingRequestId = null;
  state.activeTimingAction = null;
  return result;
}
function finish(world, state, status, reason) {
  const setupOwned = state.activeExecutor === 'verified_crafting_table_setup' ||
    state.steps?.[state.stepIndex]?.skillId === 'prepare_crafting_table_session';
  if (setupOwned) {
    try { world.cancelCraftingTableSetup?.(reason ?? 'dependency_workflow_ended'); } catch {}
  }
  if (state.activeTimingRequestId) completeStepTiming(world, state, {
    status, serverConfirmed: false, completedAt: clockOf(world)
  });
  state.status = status;
  state.phase = status;
  state.reason = typeof reason === 'string' ? reason.slice(0, 120) : 'workflow_ended';
  state.completedAt = clockOf(world);
  state.activeStep = null;
  state.activeExecutor = null;
  return snapshot(world);
}

function observedWoodenPickaxeRecipe(world) {
  const recipes = (world?.recipeCatalog?.recipes ?? []).filter(recipe =>
    recipe?.supported === true && recipe.resultItem === 'minecraft:wooden_pickaxe' &&
    (recipe.requiresCraftingTable === true || recipe.gridSize > 2) &&
    Array.isArray(recipe.ingredients));
  return recipes.length === 1 ? recipes[0] : null;
}
function recipeProducerForItem(itemName) {
  if (PLANK_ITEM.test(itemName)) return 'craft_wooden_planks';
  if (itemName === 'minecraft:stick') return 'craft_sticks';
  for (const skill of CATALOG.compositions) {
    if (['craft', 'make'].includes(skill.family) &&
        resultItemForSkill(skill.id) === itemName) return skill.id;
  }
  for (const [skillId, output] of Object.entries(SKILL_OUTPUTS)) {
    if (output === itemName) return skillId;
  }
  return null;
}
function preparePostSetupPickaxeSteps(world, state, setupStep) {
  const recipe = observedWoodenPickaxeRecipe(world);
  const inventory = inventoryOf(world);
  if (!recipe || !inventory)
    return { ok: false, reason: 'fresh_observed_pickaxe_recipe_and_inventory_required' };

  const requiredByItem = new Map();
  for (const ingredient of recipe.ingredients) {
    if (!ITEM_ID.test(ingredient?.name ?? '') ||
        !Number.isInteger(ingredient.count) || ingredient.count < 1 || ingredient.count > 64)
      return { ok: false, reason: 'observed_pickaxe_recipe_ingredient_invalid' };
    requiredByItem.set(ingredient.name,
      (requiredByItem.get(ingredient.name) ?? 0) + ingredient.count);
  }

  const counts = inventoryCounts(inventory);
  const missingSteps = [];
  for (const [itemName, required] of requiredByItem) {
    const current = counts.get(itemName) ?? 0;
    const deficit = Math.max(0, required - current);
    if (deficit === 0) continue;

    const producer = recipeProducerForItem(itemName);
    if (!producer)
      return { ok: false, reason: 'missing_recipe_ingredient_executor_unavailable:' + itemName };
    const producerArgs = childArgs(producer, deficit, state.skillId, state.rootArgs ?? {});
    // Craft workflows interpret count as the total target stack size, not
    // an incremental delta. Keep the dependency postcondition and recipe plan
    // aligned so a partially stocked ingredient is actually topped up.
    producerArgs.count = required;
    producerArgs.resultItem = itemName;
    const plan = planBedrockOdysseyExecution(world, producer, producerArgs);
    if (plan.canStart !== true)
      return { ok: false, reason: 'missing_recipe_ingredient_not_executable:' + itemName + ':' +
        (plan.reason ?? 'producer_not_ready') };
    missingSteps.push({
      skillId: producer, requiredCount: required, args: producerArgs,
      status: 'pending', attempts: 0, reason: 'recipe_ingredient_deficit_rechecked_after_table_setup',
      root: false
    });
  }

  setupStep.status = 'completed';
  setupStep.reason = 'server_crafting_table_session_verified';
  const rootCount = Number.isInteger(state.rootCount) ? state.rootCount : 1;
  const rootArgs = { ...(state.rootArgs ?? {}) };
  state.steps = [setupStep, ...missingSteps, {
    skillId: state.skillId, requiredCount: rootCount, args: rootArgs,
    status: 'pending', attempts: 0, reason: null, root: true
  }];
  state.stepIndex = 1;
  state.activeStep = null;
  state.activeExecutor = null;
  state.goalCanComplete = true;
  state.goalBlocker = null;
  state.reason = 'crafting_table_session_verified_recipe_ingredients_rechecked';
  return { ok: true, missingIngredients: missingSteps.length };
}

function dispatchNext(world, state) {
  if (state.status !== 'running') return snapshot(world);
  if (world.closed || world.spawned !== true)
    return finish(world, state, 'interrupted', 'bedrock_world_session_unavailable');
  if (clockOf(world) - state.startedAt > MAX_RUN_MS)
    return finish(world, state, 'failed', 'dependency_workflow_time_budget_exceeded');

  while (state.stepIndex < state.steps.length) {
    const step = state.steps[state.stepIndex];
    if (step.skillId === 'prepare_crafting_table_session') {
      if (world.hasOpenCraftingTable?.() === true) {
        const prepared = preparePostSetupPickaxeSteps(world, state, step);
        if (!prepared.ok)
          return finish(world, state, 'blocked', 'crafting_table_setup_recheck_failed:' + prepared.reason);
        continue;
      }
      // The parent dependency workflow is user-confirmed at start; carry that
      // authorization into this deferred server-verified table setup step.
      const setup = world.startCraftingTableSetup?.(true) ??
        { status: 'blocked', reason: 'verified_crafting_table_setup_executor_unavailable' };
      if (setup.status === 'completed' && setup.verified === true &&
          world.hasOpenCraftingTable?.() === true) {
        const prepared = preparePostSetupPickaxeSteps(world, state, step);
        if (!prepared.ok)
          return finish(world, state, 'blocked', 'crafting_table_setup_recheck_failed:' + prepared.reason);
        continue;
      }
      if (setup.status === 'accepted' || setup.status === 'running') {
        state.activeStep = { skillId: 'prepare_crafting_table_session', requiredCount: 1, attempts: 1 };
        state.activeExecutor = 'verified_crafting_table_setup';
        state.phase = 'preparing_crafting_table_session';
        state.reason = setup.reason ?? 'crafting_table_setup_running';
        return snapshot(world);
      }
      step.status = 'blocked';
      step.reason = setup.reason ?? 'crafting_table_setup_blocked';
      state.goalBlocker = step.reason;
      state.goalCanComplete = false;
      return finish(world, state, 'blocked', 'crafting_table_setup_failed:' + step.reason);
    }
    if (isSatisfied(world, step.skillId, step.requiredCount, step.args)) {
      step.status = 'satisfied';
      step.reason = 'authoritative_postcondition_already_met';
      if (!step.root) state.dependenciesSkipped++;
      state.stepIndex++;
      continue;
    }
    if (step.skillId === 'craft_wooden_pickaxe' &&
        typeof world.hasOpenCraftingTable === 'function' && !world.hasOpenCraftingTable()) {
      // The parent dependency workflow is user-confirmed at start; carry that
      // authorization into this deferred server-verified table setup step.
      const setup = world.startCraftingTableSetup?.(true) ??
        { status: 'blocked', reason: 'verified_crafting_table_setup_executor_unavailable' };
      if (setup.status === 'completed' && setup.verified === true && world.hasOpenCraftingTable()) {
        step.reason = 'crafting_table_session_already_verified';
      } else if (setup.status === 'accepted' || setup.status === 'running') {
        state.activeStep = { skillId: 'prepare_crafting_table_session', requiredCount: 1, attempts: 1 };
        state.activeExecutor = 'verified_crafting_table_setup';
        state.phase = 'preparing_crafting_table_session';
        state.reason = setup.reason ?? 'crafting_table_setup_running';
        return snapshot(world);
      } else {
        step.status = 'blocked'; step.reason = setup.reason ?? 'crafting_table_setup_blocked';
        state.goalBlocker = step.reason; state.goalCanComplete = false;
        return finish(world, state, 'blocked', 'crafting_table_setup_failed:' + step.reason);
      }
    }
    const plan = planBedrockOdysseyExecution(world, step.skillId, step.args);
    if (plan.canStart !== true) {
      if (step.root) {
        state.goalBlocker = plan.reason ?? 'goal_executor_not_ready';
        state.goalCanComplete = false;
        return finish(world, state, 'blocked', state.goalBlocker);
      }
      step.status = 'blocked';
      step.reason = plan.reason ?? 'dependency_executor_not_ready';
      return finish(world, state, 'blocked', 'dependency_blocked:' + step.skillId + ':' + step.reason);
    }
    if (step.skillId === 'mine_wood_log' && typeof plan.observedBlock === 'string' && !step.args.blockName)
      step.args.blockName = plan.observedBlock;

    step.attempts++;
    if (step.attempts > MAX_STEP_ATTEMPTS)
      return finish(world, state, 'failed', 'dependency_step_attempt_limit:' + step.skillId);
    beginStepTiming(world, state, step);
    const result = startBedrockOdysseyExecution(world, step.skillId, step.args, { confirmed: true });
    state.initialExecutorStatus ??= result.status;
    state.initialExecutorAwaitingServerConfirmation ??= result.awaitingServerConfirmation === true;
    if (result.status === 'completed' && result.verified === true) {
      completeStepTiming(world, state, { status: 'completed', serverConfirmed: true });
      if (!isSatisfied(world, step.skillId, step.requiredCount, step.args))
        return finish(world, state, 'failed', 'executor_completed_without_required_dependency_output:' + step.skillId);
      step.status = 'completed';
      step.reason = result.reason ?? 'server_verified';
      if (!step.root) state.dependenciesCompleted++;
      state.lastExecutor = result.executor ?? plan.executor;
      state.stepIndex++;
      continue;
    }
    if (result.accepted === true || result.status === 'accepted' || result.status === 'running') {
      step.status = 'running';
      step.reason = result.reason ?? 'awaiting_server_verification';
      state.activeStep = { skillId: step.skillId, requiredCount: step.requiredCount, attempts: step.attempts };
      state.activeExecutor = result.executor ?? plan.executor;
      state.phase = step.root ? 'executing_goal' : 'executing_dependency';
      state.reason = 'running_dependency_step:' + step.skillId;
      return snapshot(world);
    }
    completeStepTiming(world, state, { status: result.status ?? 'blocked', serverConfirmed: false });
    step.status = 'blocked';
    step.reason = result.reason ?? plan.reason ?? 'dependency_start_rejected';
    return finish(world, state, result.status === 'failed' ? 'failed' : 'blocked',
      'dependency_start_failed:' + step.skillId + ':' + step.reason);
  }
  return finish(world, state, 'completed', 'goal_and_all_dependency_postconditions_verified');
}

function startBedrockOdysseyDependencyWorkflow(world, skillId, args = {}, options = {}) {
  if (options.confirmed !== true)
    return { status: 'rejected', accepted: false, reason: 'confirmation_required' };
  if (RUNS.get(world)?.status === 'running')
    return { status: 'rejected', accepted: false, reason: 'dependency_workflow_already_running' };
  const id = normalizeId(skillId);
  const rootArgs = id === 'mine_wood_log' ? { ...args, requireLogsOnly: true } : { ...args };
  const plan = planBedrockOdysseyDependencyWorkflow(world, id, rootArgs);
  if (plan.canStart !== true)
    return { ...plan, accepted: false };
  if (plan.strategy === 'already_satisfied') {
    const now = clockOf(world);
    const completedSteps = (plan.steps ?? []).map(step => ({
      skillId: step.skillId, requiredCount: step.requiredCount ?? 1, args: { ...rootArgs },
      status: 'satisfied', attempts: 0, reason: 'authoritative_postcondition_already_met',
      root: step.skillId === id
    }));
    RUNS.set(world, {
      workflowId: 'odyssey-dependency-' + randomUUID(), skillId: id,
      resultItem: resultItemForSkill(id, rootArgs), steps: completedSteps,
      stepIndex: completedSteps.length, activeStep: null, activeExecutor: null,
      status: 'completed', phase: 'completed', reason: plan.reason,
      startedAt: now, completedAt: now, dependenciesCompleted: 0,
      dependenciesSkipped: completedSteps.filter(step => !step.root).length,
      goalCanComplete: true, goalBlocker: null, activeTimingRequestId: null,
      activeTimingAction: null, lastActionTiming: null
    });
    return snapshot(world);
  }
  if (plan.strategy === 'verified_single_skill_executor' && !world.actionTimeManager)
    return startBedrockOdysseyExecution(world, id, rootArgs, { confirmed: true });
  // A ready native executor owns its own internal workflow (notably recursive
  // crafting). Keep it as a single scheduler step so timing instrumentation
  // does not expand and re-run its catalog prerequisites as separate skills.
  const graph = plan.strategy === 'verified_single_skill_executor'
    ? { order: [normalizeId(skillId)] }
    : dependencyOrder(normalizeId(skillId));
  const requiredCounts = requiredCountsFor(id, rootArgs.count ?? 1);
  const tableSetupFirst = plan.firstStep?.skillId === 'prepare_crafting_table_session';
  const steps = tableSetupFirst ? [{
    skillId: 'prepare_crafting_table_session', requiredCount: 1, args: {},
    status: 'pending', attempts: 0, reason: null, root: false
  }] : graph.order.map(nodeId => ({
    skillId: nodeId,
    requiredCount: requiredCounts.get(nodeId) ?? 1,
    args: childArgs(nodeId, requiredCounts.get(nodeId) ?? 1, id, rootArgs,
      nodeId === 'mine_wood_log' ? plan.steps?.find(item => item.skillId === nodeId)?.blockName : null),
    status: 'pending', attempts: 0, reason: null, root: nodeId === normalizeId(skillId)
  }));
  const state = {
    status: 'running', phase: 'dependency_planning',
    workflowId: 'odyssey-dependency-' + randomUUID(),
    skillId: id,
    resultItem: resultItemForSkill(id, rootArgs),
    rootArgs: { ...rootArgs },
    rootCount: rootArgs.count ?? 1,
    steps, stepIndex: 0, activeStep: null, activeExecutor: null,
    lastExecutor: null, dependenciesCompleted: 0, dependenciesSkipped: 0,
    goalCanComplete: plan.goalCanComplete === true,
    goalBlocker: plan.goalBlocker ?? null,
    startedAt: clockOf(world), completedAt: null,
    reason: 'dependency_workflow_started'
  };
  RUNS.set(world, state);
  const initial = dispatchNext(world, state);
  return { ...initial,
    ...(plan.strategy === 'verified_single_skill_executor' && initial.status === 'running' &&
        state.initialExecutorStatus === 'accepted' &&
        state.initialExecutorAwaitingServerConfirmation === true ? { status: 'accepted', workflowStatus: 'running', awaitingServerConfirmation: true } : {}),
    accepted: initial.status === 'running' || initial.status === 'completed', dependencyAware: true };
}

function tickBedrockOdysseyDependencyWorkflow(world) {
  const state = world && RUNS.get(world);
  if (!state || state.status !== 'running') return state ? snapshot(world) : tickBedrockOdysseyExecution(world);
  if (world.closed || world.spawned !== true) {
    cancelBedrockOdysseyExecution(world, 'bedrock_world_session_unavailable');
    return finish(world, state, 'interrupted', 'bedrock_world_session_unavailable');
  }
  if (clockOf(world) - state.startedAt > MAX_RUN_MS) {
    cancelBedrockOdysseyExecution(world, 'dependency_workflow_time_budget_exceeded');
    return finish(world, state, 'failed', 'dependency_workflow_time_budget_exceeded');
  }
  if (state.activeStep?.skillId === 'prepare_crafting_table_session') {
    const setup = world.tickCraftingTableSetup?.() ??
      { status: 'blocked', reason: 'verified_crafting_table_setup_executor_unavailable' };
    if (setup.status === 'running' || setup.status === 'accepted') {
      state.phase = 'preparing_crafting_table_session'; state.reason = setup.reason ?? 'crafting_table_setup_running';
      return snapshot(world);
    }
    if (setup.status === 'completed' && setup.verified === true && world.hasOpenCraftingTable?.() === true) {
      const setupStep = state.steps[state.stepIndex];
      if (!setupStep || setupStep.skillId !== 'prepare_crafting_table_session')
        return finish(world, state, 'failed', 'crafting_table_setup_step_state_missing');
      const prepared = preparePostSetupPickaxeSteps(world, state, setupStep);
      if (!prepared.ok)
        return finish(world, state, 'blocked', 'crafting_table_setup_recheck_failed:' + prepared.reason);
      return dispatchNext(world, state);
    }
    return finish(world, state, 'blocked', 'crafting_table_setup_failed:' +
      (setup.reason ?? 'server_open_crafting_table_not_verified'));
  }
  const child = tickBedrockOdysseyExecution(world);
  const step = state.steps[state.stepIndex];  if (!step) return dispatchNext(world, state);
  if (child.status === 'running' || child.status === 'accepted') {
    state.phase = step.root ? 'executing_goal' : 'executing_dependency';
    state.reason = child.reason ?? 'awaiting_server_confirmation';
    return snapshot(world);
  }
  if (child.status === 'completed' && child.verified === true) {
    completeStepTiming(world, state, {
      status: 'completed', serverConfirmed: true,
      completedAt: child.completedAt
    });
    if (!isSatisfied(world, step.skillId, step.requiredCount, step.args)) {
      if (step.attempts < MAX_STEP_ATTEMPTS) {
        step.status = 'pending';
        step.reason = 'verified_unit_collected_more_output_required';
        state.activeStep = null;
        state.activeExecutor = null;
        state.reason = 'repeating_dependency_for_required_quantity:' + step.skillId;
        return dispatchNext(world, state);
      }
      return finish(world, state, 'failed', 'dependency_output_quantity_not_met:' + step.skillId);
    }
    step.status = 'completed';
    step.reason = child.reason ?? 'server_postcondition_verified';
    if (!step.root) state.dependenciesCompleted++;
    state.lastExecutor = child.executor ?? state.activeExecutor;
    state.activeStep = null;
    state.activeExecutor = null;
    state.stepIndex++;
    return dispatchNext(world, state);
  }
  if (['failed', 'blocked', 'cancelled', 'interrupted', 'rejected'].includes(child.status)) {
    completeStepTiming(world, state, {
      status: child.status, serverConfirmed: false,
      completedAt: child.completedAt
    });
    step.status = child.status === 'rejected' ? 'blocked' : child.status;
    step.reason = child.reason ?? 'dependency_executor_terminal';
    return finish(world, state, child.status === 'interrupted' ? 'interrupted'
      : child.status === 'cancelled' ? 'cancelled'
        : child.status === 'failed' ? 'failed' : 'blocked',
      'dependency_executor_' + step.status + ':' + step.skillId + ':' + step.reason);
  }
  return snapshot(world);
}

function cancelBedrockOdysseyDependencyWorkflow(world, reason = 'user_cancelled') {
  const state = world && RUNS.get(world);
  if (!state || state.status !== 'running') return false;
  world.cancelCraftingTableSetup?.(reason);
  cancelBedrockOdysseyExecution(world, reason);
  finish(world, state, 'cancelled', reason);
  return true;
}
function summarizeBedrockOdysseyDependencyEngine() {
  const base = summarizeBedrockOdysseyExecution();
  let edges = 0, rootsWithDependencies = 0, maxDependencies = 0;
  for (const skill of CATALOG.compositions) {
    const count = (skill.dependencies ?? []).length;
    edges += count;
    if (count) rootsWithDependencies++;
    maxDependencies = Math.max(maxDependencies, count);
  }
  return {
    version: 'minepilot.odyssey-dependency-engine.v1',
    skillCount: CATALOG.compositions.length,
    dependencyEdges: edges,
    skillsWithDependencies: rootsWithDependencies,
    maxDirectDependencies: maxDependencies,
    executorBackedCount: base.executorBackedCount,
    noExecutorRegisteredCount: base.noExecutorRegisteredCount,
    verifiedPostconditionsRequired: true,
    sequentialExecution: true,
    failClosedOnMissingExecutor: true,
    arbitraryCodeExecution: false
  };
}

module.exports = {
  GOAL_REQUIREMENTS,
  dependencyOrder,
  outputSpecForSkill,
  outputCount,
  isSatisfied,
  planBedrockOdysseyDependencyWorkflow,
  startBedrockOdysseyDependencyWorkflow,
  tickBedrockOdysseyDependencyWorkflow,
  cancelBedrockOdysseyDependencyWorkflow,
  snapshotBedrockOdysseyDependencyWorkflow: snapshot,
  summarizeBedrockOdysseyDependencyEngine
};
