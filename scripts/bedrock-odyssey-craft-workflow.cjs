'use strict';

const { randomUUID } = require('node:crypto');
const { CATALOG } = require('./bedrock-odyssey-skill-library.cjs');
const { validateInventory } = require('./bedrock-recipe-catalog.cjs');

const MAX_DEPTH = 8;
const MAX_STEPS = 32;
const MAX_CRAFT_BATCH = 8;
const ITEM_ID = /^minecraft:[a-z0-9_./-]{1,80}$/;
const RUNS = new WeakMap();
const SKILLS = new Map(CATALOG.compositions.map(skill => [skill.id, skill]));

const ITEM_ALIASES = Object.freeze({
  golden_pick_axe: 'golden_pickaxe',
  goldenchestplate: 'golden_chestplate',
  ladders: 'ladder',
  sticks: 'stick',
  torches: 'torch',
  cookies: 'cookie'
});

function normalizeSkillId(value) {
  if (typeof value !== 'string') return null;
  return value.startsWith('odyssey_') ? value.slice('odyssey_'.length) : value;
}

function inventoryCounts(inventory) {
  const counts = new Map();
  for (const entry of inventory.items) {
    if (!entry || entry.empty === true || typeof entry.itemName !== 'string' ||
        !Number.isInteger(entry.count) || entry.count < 1) continue;
    counts.set(entry.itemName, (counts.get(entry.itemName) ?? 0) + entry.count);
  }
  return counts;
}

function targetForSkill(skill, inventory, args = {}) {
  if (typeof args.resultItem === 'string') {
    const resultItem = args.resultItem.trim().toLowerCase();
    return ITEM_ID.test(resultItem) ? resultItem : null;
  }

  if (skill.id === 'craft_wooden_planks') {
    const counts = inventoryCounts(inventory);
    const existingPlanks = [...counts.entries()]
      .filter(([name, count]) => count > 0 && /^minecraft:[a-z0-9_]+_planks$/.test(name))
      .sort(([a], [b]) => a.localeCompare(b))[0];
    if (existingPlanks) return existingPlanks[0];
    const logs = [...counts.entries()]
      .filter(([name, count]) => count > 0 &&
        /^minecraft:[a-z0-9_]+_(?:log|wood|stem|hyphae)$/.test(name))
      .sort(([a], [b]) => a.localeCompare(b));
    if (!logs.length) return null;
    const matchingLog = logs[0][0].replace(/^minecraft:stripped_/, 'minecraft:');
    return matchingLog.replace(/_(?:log|wood|stem|hyphae)$/, '_planks');
  }

  let item = skill.id.replace(/^craft_/, '').replace(/^make_/, '');
  item = ITEM_ALIASES[item] ?? item;
  if (skill.id === 'make_bread') item = 'bread';
  if (skill.id === 'make_cookies') item = 'cookie';
  if (skill.id === 'make_sugar') item = 'sugar';
  const result = 'minecraft:' + item;
  return ITEM_ID.test(result) ? result : null;
}

function buildCraftPlan(skillId, world, args = {}) {
  const id = normalizeSkillId(skillId);
  const skill = SKILLS.get(id);
  if (!skill) return { status: 'rejected', reason: 'unknown_odyssey_skill', steps: [] };
  if (!['craft', 'make'].includes(skill.family))
    return { status: 'blocked', reason: 'skill_family_requires_a_non_crafting_executor', steps: [] };

  if (!world || world.closed || world.spawned !== true)
    return { status: 'blocked', reason: 'authenticated_bedrock_world_required', steps: [] };
  if (world.itemStackNetManager !== true)
    return { status: 'blocked', reason: 'server_authoritative_inventory_not_negotiated', steps: [] };

  const inventory = world.inventoryLedger?.playerInventory?.({ maxAgeMs: 10000 }) ?? null;
  if (!validateInventory(inventory))
    return { status: 'blocked', reason: 'fresh_resolved_server_inventory_required', steps: [] };

  const recipes = world.recipeCatalog?.recipes;
  if (!Array.isArray(recipes) || recipes.length === 0)
    return { status: 'blocked', reason: 'server_crafting_data_not_observed', steps: [] };

  const resultItem = targetForSkill(skill, inventory, args);
  if (!resultItem)
    return { status: 'blocked', reason: 'matching_log_or_explicit_plank_variant_required', steps: [] };

  const requestedCount = args.count === undefined ? 1 : args.count;
  if (!Number.isInteger(requestedCount) || requestedCount < 1 || requestedCount > 64)
    return { status: 'rejected', reason: 'requested_count_must_be_between_1_and_64', steps: [] };

  const available = inventoryCounts(inventory);
  const steps = [];
  const visiting = new Set();
  const canSupplyIngredient = ingredient => {
    const have = available.get(ingredient.name) ?? 0;
    if (have >= ingredient.count) return true;
    if (/^minecraft:[a-z0-9_]+_planks$/.test(ingredient.name)) {
      const stem = ingredient.name.slice('minecraft:'.length, -'_planks'.length);
      const rawNames = ['_log', '_wood', '_stem', '_hyphae'].map(suffix =>
        'minecraft:' + stem + suffix);
      return have > 0 || rawNames.some(name => (available.get(name) ?? 0) > 0);
    }
    if (ingredient.name === 'minecraft:stick') {
      const plankCount = [...available.entries()].reduce((sum, [name, count]) =>
        sum + (/^minecraft:[a-z0-9_]+_planks$/.test(name) ? count : 0), 0);
      const rawCount = [...available.entries()].reduce((sum, [name, count]) =>
        sum + (/^minecraft:[a-z0-9_]+_(?:log|wood|stem|hyphae)$/.test(name) ? count * 2 : 0), 0);
      return plankCount > 0 || rawCount > 0;
    }
    return false;
  };
  const craftingTableOpen = world.hasOpenCraftingTable?.() === true;
  const recipeFor = itemName => {
    const allMatches = recipes.filter(recipe => recipe?.supported === true &&
      recipe.resultItem === itemName &&
      Number.isInteger(recipe.resultCount) && recipe.resultCount > 0 &&
      Number.isInteger(recipe.networkId) && typeof recipe.id === 'string' &&
      Array.isArray(recipe.ingredients) && recipe.ingredients.length > 0 &&
      recipe.ingredients.every(ingredient => ITEM_ID.test(ingredient?.name) &&
        Number.isInteger(ingredient?.count) && ingredient.count > 0));
    const tableMatches = allMatches.filter(recipe => recipe.requiresCraftingTable === true ||
      recipe.gridSize > 2);
    if (allMatches.length > 0 && tableMatches.length === allMatches.length && !craftingTableOpen)
      return { reason: 'crafting_table_session_required' };
    const matches = allMatches.filter(recipe =>
      (recipe.requiresCraftingTable !== true && !(recipe.gridSize > 2)) || craftingTableOpen);
    if (matches.length === 1) return { recipe: matches[0] };
    if (matches.length > 1) {
      const compatible = matches.filter(recipe => recipe.ingredients.every(canSupplyIngredient));
      if (compatible.length === 1) return { recipe: compatible[0] };
      return { reason: 'multiple_server_recipes_require_explicit_recipe_id' };
    }
    return { reason: 'no_supported_server_recipe_for_result_item' };
  };

  function ensure(itemName, requiredCount, depth = 0) {
    if (!ITEM_ID.test(itemName)) return { ok: false, reason: 'invalid_recipe_item_id' };
    if (depth > MAX_DEPTH) return { ok: false, reason: 'craft_dependency_depth_limit' };
    const have = available.get(itemName) ?? 0;
    if (have >= requiredCount) return { ok: true };

    if (visiting.has(itemName)) return { ok: false, reason: 'craft_recipe_dependency_cycle' };
    const selected = recipeFor(itemName);
    if (!selected.recipe) return { ok: false, reason: selected.reason, missingItem: itemName };

    visiting.add(itemName);
    const recipe = selected.recipe;
    const shortage = Math.max(0, requiredCount - have);
    const craftsNeeded = Math.ceil(shortage / recipe.resultCount);
    if (craftsNeeded > 64) {
      visiting.delete(itemName);
      return { ok: false, reason: 'craft_dependency_quantity_limit', missingItem: itemName };
    }

    for (const ingredient of recipe.ingredients) {
      const consumed = ingredient.count * craftsNeeded;
      const dependency = ensure(ingredient.name, consumed, depth + 1);
      if (!dependency.ok) {
        visiting.delete(itemName);
        return dependency;
      }
      // Reserve this ingredient before planning the next one. Later ingredients
      // may depend on the same stock (for example planks used for both sticks
      // and a table), so planning them against unreserved stock overcommits it.
      const current = available.get(ingredient.name) ?? 0;
      if (current < consumed) {
        visiting.delete(itemName);
        return { ok: false, reason: 'craft_plan_inventory_reconciliation_failed',
          missingItem: ingredient.name };
      }
      available.set(ingredient.name, current - consumed);
    }
    available.set(itemName, (available.get(itemName) ?? 0) + recipe.resultCount * craftsNeeded);

    let remaining = craftsNeeded;
    while (remaining > 0) {
      const batch = Math.min(MAX_CRAFT_BATCH, remaining);
      steps.push({
        resultItem: itemName,
        recipeId: recipe.id,
        recipeNetworkId: recipe.networkId,
        timesCrafted: batch,
        outputExpected: recipe.resultCount * batch
      });
      remaining -= batch;
      if (steps.length > MAX_STEPS) {
        visiting.delete(itemName);
        return { ok: false, reason: 'craft_workflow_step_limit' };
      }
    }
    visiting.delete(itemName);
    return { ok: true };
  }

  const planned = ensure(resultItem, requestedCount);
  if (!planned.ok) {
    return { status: 'blocked', reason: planned.reason,
      ...(planned.missingItem ? { missingItem: planned.missingItem } : {}),
      resultItem, steps: [] };
  }

  return {
    status: 'ready',
    skillId: id,
    family: skill.family,
    resultItem,
    requestedCount,
    inventoryRevision: inventory.revision,
    inventoryGeneration: inventory.generation,
    steps,
    estimatedCraftTransactions: steps.length,
    alreadySatisfied: steps.length === 0
  };
}

function snapshot(world) {
  const state = world && RUNS.get(world);
  if (!state) return { status: 'idle', workflowId: null, stepIndex: 0, stepCount: 0 };
  return {
    status: state.status,
    phase: state.phase ?? 'crafting',
    workflowId: state.workflowId,
    skillId: state.skillId,
    resourceTarget: state.resourceTarget ? { ...state.resourceTarget } : null,
    resultItem: state.resultItem,
    stepIndex: state.stepIndex,
    stepCount: state.steps.length,
    waitingRequestId: state.waitingRequestId,
    reason: state.reason,
    startedAt: state.startedAt,
    completedAt: state.completedAt
  };
}

function dispatchNext(world, state) {
  if (state.status !== 'running') return snapshot(world);
  if (state.stepIndex >= state.steps.length) {
    state.status = 'completed';
    state.reason = 'all_recipe_transactions_server_acknowledged_and_inventory_verified';
    state.completedAt = world.clock();
    state.waitingRequestId = null;
    return snapshot(world);
  }

  const step = state.steps[state.stepIndex];
  const requestId = 'odyssey_' + randomUUID().replace(/-/g, '').slice(0, 28);
  state.waitingRequestId = requestId;
  const result = world.startCraftRecipe?.(
    { requestId },
    { resultItem: step.resultItem, recipeId: step.recipeId, timesCrafted: step.timesCrafted }
  );
  if (result?.status !== 'accepted') {
    state.status = 'failed';
    state.reason = result?.reason ?? 'craft_executor_unavailable';
    state.completedAt = world.clock();
    state.waitingRequestId = null;
    return snapshot(world);
  }
  state.lastDispatch = {
    requestId,
    resultItem: step.resultItem,
    recipeId: step.recipeId,
    timesCrafted: step.timesCrafted,
    dispatchedAt: world.clock()
  };
  return snapshot(world);
}

function startBedrockOdysseyCraftWorkflow(world, skillId, args = {}, options = {}) {
  if (options.confirmed !== true)
    return { status: 'rejected', reason: 'confirmation_required' };
  if (!world || typeof world !== 'object' || world.closed || world.spawned !== true)
    return { status: 'rejected', reason: 'authenticated_bedrock_world_required' };

  const current = RUNS.get(world);
  if (current?.status === 'running') return { status: 'rejected', reason: 'odyssey_workflow_already_running' };
  if (world.pendingCraft || world.stackRequests?.snapshot?.().pending)
    return { status: 'rejected', reason: 'craft_transaction_busy' };

  let plan = buildCraftPlan(skillId, world, args);
  let phase = 'crafting';
  let resourceTarget = null;
  if (plan.status !== 'ready') {
    const missingRawWood = /^minecraft:[a-z0-9_]+_(?:log|wood|stem|hyphae)$/.test(plan.missingItem ?? '');
    const needsWoodVariant = plan.reason === 'matching_log_or_explicit_plank_variant_required';
    const canAcquireWood = ['craft', 'make'].includes(SKILLS.get(normalizeSkillId(skillId))?.family) &&
      (missingRawWood || needsWoodVariant) &&
      typeof world.findNearbyResourceTarget === 'function' &&
      typeof world.startResourceGather === 'function';
    if (!canAcquireWood) return { ...plan, executable: false };
    const preferredBlockName = missingRawWood ? plan.missingItem :
      (typeof args.blockName === 'string' ? args.blockName : null);
    resourceTarget = world.findNearbyResourceTarget('wood',
      preferredBlockName ? { blockName: preferredBlockName } : {});
    if (!resourceTarget)
      return { ...plan, status: 'blocked', reason: 'no_fresh_verified_wood_log_within_interaction_range',
        executable: false };
    const gathering = world.startResourceGather('wood_gathering', resourceTarget, true);
    if (gathering?.status !== 'accepted')
      return { ...plan, status: 'blocked',
        reason: gathering?.reason ?? 'verified_wood_gather_executor_unavailable',
        gatherResult: gathering ?? null, executable: false };
    phase = 'gathering';
  }
  const now = typeof world.clock === 'function' ? world.clock() : Date.now();
  const state = {
    workflowId: 'odyssey-craft-' + randomUUID(),
    skillId: plan.skillId ?? normalizeSkillId(skillId),
    resultItem: plan.resultItem ?? null,
    steps: plan.steps ?? [],
    stepIndex: 0,
    waitingRequestId: null,
    phase,
    resourceTarget,
    gatherCount: phase === 'gathering' ? 1 : 0,
    args: { ...args },
    status: phase === 'gathering' ? 'running' : (plan.alreadySatisfied ? 'completed' : 'running'),
    reason: phase === 'gathering' ? 'waiting_for_server_verified_wood_gather' :
      (plan.alreadySatisfied ? 'requested_item_already_present_in_verified_inventory' : 'craft_workflow_started'),
    startedAt: now,
    completedAt: phase === 'crafting' && plan.alreadySatisfied ? now : null
  };
  RUNS.set(world, state);
  if (phase === 'crafting' && state.status === 'running') dispatchNext(world, state);
  return { ...snapshot(world), executable: true, accepted: true,
    plan: { resultItem: state.resultItem, steps: state.steps.map(step => ({ ...step })) },
    gatherResult: phase === 'gathering' ? { status: 'accepted', target: resourceTarget } : null };
}

function tickBedrockOdysseyCraftWorkflow(world) {
  const state = world && RUNS.get(world);
  if (!state || state.status !== 'running') return snapshot(world);
  if (world.closed || world.spawned !== true) {
    state.status = 'interrupted';
    state.reason = 'bedrock_world_session_unavailable';
    state.completedAt = world.clock();
    state.waitingRequestId = null;
    return snapshot(world);
  }

  if (state.phase === 'gathering') {
    const gather = world.lastResourceGather;
    if (gather?.status === 'collected' && gather.inventoryVerified === true) {
      const plan = buildCraftPlan(state.skillId, world, state.args);
      if (plan.status !== 'ready') {
        const needsAnotherLog = /^minecraft:[a-z0-9_]+_(?:log|wood|stem|hyphae)$/.test(plan.missingItem ?? '');
        if (needsAnotherLog && state.gatherCount < 4) {
          const nextTarget = world.findNearbyResourceTarget?.('wood',
            { blockName: plan.missingItem });
          if (nextTarget) {
            const gathering = world.startResourceGather?.('wood_gathering', nextTarget, true);
            if (gathering?.status === 'accepted') {
              state.gatherCount++;
              state.resourceTarget = nextTarget;
              state.reason = 'additional_verified_wood_required_for_dependency_plan';
              return snapshot(world);
            }
          }
        }
        state.status = 'failed';
        state.reason = 'resource_gather_verified_but_dependency_plan_still_blocked:' + plan.reason;
        state.completedAt = world.clock();
        return snapshot(world);
      }
      state.phase = 'crafting';
      state.resourceTarget = null;
      state.resultItem = plan.resultItem;
      state.steps = plan.steps;
      state.stepIndex = 0;
      state.reason = 'resource_inventory_verified_dependency_plan_rebuilt';
      if (plan.alreadySatisfied) {
        state.status = 'completed';
        state.reason = 'requested_item_already_present_after_verified_gather';
        state.completedAt = world.clock();
        return snapshot(world);
      }
      return dispatchNext(world, state);
    }
    if (gather && ['incomplete', 'stopped', 'rejected'].includes(gather.status)) {
      state.status = 'failed';
      state.reason = gather.reason ?? 'wood_gather_failed';
      state.completedAt = world.clock();
    }
    return snapshot(world);
  }

  const receipt = world.lastCraft;
  if (receipt?.requestId !== state.waitingRequestId) return snapshot(world);
  if (receipt.status === 'ok' && receipt.serverAcknowledged === true && receipt.inventoryVerified === true) {
    state.stepIndex += 1;
    state.waitingRequestId = null;
    return dispatchNext(world, state);
  }
  if (receipt.status === 'rejected') {
    state.status = 'failed';
    state.reason = receipt.reason ?? 'server_craft_transaction_failed';
    state.completedAt = world.clock();
    state.waitingRequestId = null;
  }
  return snapshot(world);
}

function cancelBedrockOdysseyCraftWorkflow(world, reason = 'user_cancelled') {
  const state = world && RUNS.get(world);
  if (!state || state.status !== 'running') return false;
  state.status = 'cancelled';
  state.reason = reason;
  state.completedAt = world.clock();
  state.waitingRequestId = null;
  if (state.phase === 'gathering') world.cancelResourceGather?.(reason);
  if (world.pendingCraft) world.cancelPendingCraft?.(reason);
  return true;
}

module.exports = {
  MAX_DEPTH, MAX_STEPS, MAX_CRAFT_BATCH,
  buildCraftPlan,
  startBedrockOdysseyCraftWorkflow,
  tickBedrockOdysseyCraftWorkflow,
  cancelBedrockOdysseyCraftWorkflow,
  snapshotBedrockOdysseyCraftWorkflow: snapshot
};
