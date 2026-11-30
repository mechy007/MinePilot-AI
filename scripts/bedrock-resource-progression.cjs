'use strict';

// Dependency-aware Bedrock resource progression preview.
// It joins mining, authoritative inventory, recipe knowledge and the shared
// skill coordinator. It deliberately does not dispatch actions.
const { getBedrockSkillCoordinator } = require('./bedrock-skill-coordinator.cjs');

const GOALS = Object.freeze({
  mine_wood_log: { target: 'wood', count: 1, pickaxe: false },
  mine_cobblestone: { target: 'stone', count: 1, pickaxe: true },
  mine_coal_ore: { target: 'coal_ore', count: 1, pickaxe: true },
  mine_five_coal_ores: { target: 'coal_ore', count: 5, pickaxe: true }
});
const PICKAXES = Object.freeze([
  'minecraft:wooden_pickaxe', 'minecraft:stone_pickaxe',
  'minecraft:iron_pickaxe', 'minecraft:golden_pickaxe',
  'minecraft:diamond_pickaxe', 'minecraft:netherite_pickaxe'
]);
const LOGS = /^minecraft:(?:[a-z0-9_]+_log|[a-z0-9_]+_wood|[a-z0-9_]+_stem|[a-z0-9_]+_hyphae)$/;
const PLANKS = /^minecraft:[a-z0-9_]+_planks$/;

function inventoryCounts(inventory) {
  const counts = Object.create(null);
  for (const item of inventory?.items ?? []) {
    if (item?.empty || typeof item.itemName !== 'string' || !Number.isInteger(item.count)) continue;
    counts[item.itemName] = (counts[item.itemName] ?? 0) + item.count;
  }
  return counts;
}
function totalMatching(counts, pattern) {
  return Object.entries(counts).reduce((sum, [name, count]) => sum + (pattern.test(name) ? count : 0), 0);
}
function recipeFor(catalog, resultItem, counts, now, maxAgeMs, requiredOutput = 1) {
  if (!catalog || !Number.isFinite(catalog.observedAt) || now - catalog.observedAt < 0 ||
      now - catalog.observedAt > maxAgeMs) return null;
  const candidates = (catalog.recipes ?? []).filter(r => r?.supported === true && r.resultItem === resultItem);
  if (candidates.length !== 1) return null;
  const recipe = candidates[0];
  const crafts = Math.ceil(requiredOutput / recipe.resultCount);
  const missing = (recipe.ingredients ?? []).filter(i => (counts[i.name] ?? 0) < i.count * crafts);
  return missing.length ? null : { recipe, missing, crafts };
}
function recipeForMatching(catalog, predicate, counts, now, maxAgeMs, requiredOutput) {
  if (!catalog || !Number.isFinite(catalog.observedAt) || now - catalog.observedAt < 0 ||
      now - catalog.observedAt > maxAgeMs) return null;
  const candidates = (catalog.recipes ?? []).filter(r => r?.supported === true && predicate(r));
  const ready = candidates.map(recipe => ({ recipe, crafts: Math.ceil(requiredOutput / recipe.resultCount) }))
    .filter(entry => entry.recipe.ingredients.every(i => (counts[i.name] ?? 0) >= i.count * entry.crafts));
  return ready.length === 1 ? ready[0] : null;
}
function applyRecipe(counts, recipe, crafts = 1) {
  for (const ingredient of recipe.ingredients ?? [])
    counts[ingredient.name] = Math.max(0, (counts[ingredient.name] ?? 0) - ingredient.count * crafts);
  counts[recipe.resultItem] = (counts[recipe.resultItem] ?? 0) + recipe.resultCount * crafts;
}
function step(type, status, detail = {}) {
  return { type, status, ...detail, serverVerified: false };
}

function planBedrockResourceProgression(bridge, goalId, options = {}) {
  const goal = GOALS[goalId];
  const blocked = (reason, steps = []) => ({
    status: 'blocked', reason, goalId, executable: false, steps, crossSkill: true
  });
  if (!goal) return { status: 'rejected', reason: 'unknown_resource_progression_goal', executable: false };
  if (!bridge || bridge.closed || bridge.spawned !== true || bridge.dimension == null)
    return blocked('authenticated_spawned_bedrock_world_required');

  const now = typeof bridge.clock === 'function' ? bridge.clock() : Date.now();
  const maxAgeMs = Number.isFinite(options.maxAgeMs) ? Math.max(1000, Math.min(30000, options.maxAgeMs)) : 10000;
  const inventory = bridge.inventoryLedger?.playerInventory?.({ maxAgeMs });
  const inventoryAge = now - inventory?.observedAt;
  if (!inventory?.known || !inventory.fresh || !inventory.fullSnapshotFresh ||
      !inventory.registryKnown || inventory.unresolvedItemCount !== 0 ||
      !Array.isArray(inventory.items) || !Number.isFinite(inventoryAge) ||
      inventoryAge < 0 || inventoryAge > maxAgeMs)
    return blocked('fresh_resolved_server_inventory_required');
  const counts = inventoryCounts(inventory);
  const steps = [];
  const coordinator = getBedrockSkillCoordinator(bridge);
  const publish = (status, reason) => {
    const evidence = {
      goalId, status, reason, inventoryRevision: inventory.revision,
      inventoryGeneration: inventory.generation, dimension: bridge.dimension,
      observedAt: inventory.observedAt
    };
    coordinator.publish('resource.progression', evidence,
      { dimension: bridge.dimension, observedAt: now, ttlMs: 10000, source: 'resource_progression_planner' });
    coordinator.emit('skill.progression.planned', evidence);
    return { ...evidence, executable: false, crossSkill: true };
  };

  const pickaxe = PICKAXES.find(name => (counts[name] ?? 0) > 0) ?? null;
  if (goal.pickaxe && !pickaxe) {
    const logs = totalMatching(counts, LOGS);
    const planks = totalMatching(counts, PLANKS);
    const sticks = counts['minecraft:stick'] ?? 0;
    const tables = counts['minecraft:crafting_table'] ?? 0;
    // 3 planks for the pickaxe + 4 for the table + 2 for two sticks.
    const plankRequirement = (tables > 0 ? 0 : 4) + (sticks >= 2 ? 0 : 2) + 3;
    const plankDeficit = Math.max(0, plankRequirement - planks);
    const requiredLogs = Math.ceil(plankDeficit / 4);
    if (logs < requiredLogs) steps.push(step('gather_wood', 'requires_target',
      { requiredLogs: requiredLogs - logs, reason: 'logs_can_be_broken_by_hand', targetSource: 'fresh_decoded_terrain' }));
    const projected = { ...counts };
    if (plankDeficit > 0) {
      const catalog = bridge.recipeCatalog?.snapshot?.(256);
      const plankPlan = recipeForMatching(catalog, r => PLANKS.test(r.resultItem), counts, now, maxAgeMs, plankDeficit);
      const plankRecipe = plankPlan?.recipe ?? null;
      const crafts = plankPlan?.crafts ?? 0;
      steps.push(step('craft_planks', plankRecipe ? 'preview_ready' : 'blocked',
        { reason: plankRecipe ? 'server_recipe_available' : 'matching_plank_recipe_or_inventory_missing',
          requiredPlanks: plankRequirement, availablePlanks: planks, crafts,
          recipeId: plankRecipe?.id ?? null }));
      if (plankRecipe) applyRecipe(projected, plankRecipe, crafts);
    }
    if (sticks < 2) {
      const recipe = recipeFor(bridge.recipeCatalog?.snapshot?.(256), 'minecraft:stick', projected, now, maxAgeMs, 2);
      steps.push(step('craft_sticks', recipe ? 'preview_ready' : 'blocked',
        { requiredSticks: 2, availableSticks: sticks, recipeId: recipe?.recipe?.id ?? null }));
      if (recipe) applyRecipe(projected, recipe.recipe, recipe.crafts);
    }
    if (tables < 1) {
      const recipe = recipeFor(bridge.recipeCatalog?.snapshot?.(256), 'minecraft:crafting_table', projected, now, maxAgeMs, 1);
      steps.push(step('craft_crafting_table', recipe ? 'preview_ready' : 'blocked',
        { requiredPlanks: 4, availablePlanks: planks, recipeId: recipe?.recipe?.id ?? null }));
    }
    steps.push(step('place_crafting_table', 'blocked',
      { reason: 'bedrock_table_placement_and_container_open_executor_missing' }));
    steps.push(step('craft_wooden_pickaxe', 'blocked',
      { reason: 'three_by_three_crafting_table_transaction_executor_missing',
        required: { planks: 3, sticks: 2, station: 'crafting_table' } }));
    const result = publish('blocked', 'wooden_pickaxe_prerequisite_chain_not_executable');
    return { ...blocked(result.reason, steps), evidence: result, inventoryRevision: inventory.revision };
  }

  if (goal.pickaxe) {
    steps.push(step('select_pickaxe', 'requires_confirmation',
      { item: pickaxe, reason: 'server_confirmed_hotbar_equipment_required' }));
  }
  steps.push(step('approach_target', 'requires_target',
    { target: goal.target, reason: 'pathfinding_must_use_fresh_decoded_terrain' }));
  steps.push(step('mine_target', 'manual_experimental',
    { target: goal.target, count: goal.count, reason: 'bounded_break_and_inventory_delta_verification_required' }));
  const result = publish('planned', 'prerequisites_observed_or_explicitly_gated');
  return {
    status: 'preview', reason: 'dependency_aware_plan_requires_action_verification',
    goalId, target: goal.target, count: goal.count, pickaxe, steps,
    inventoryRevision: inventory.revision, inventoryGeneration: inventory.generation,
    evidence: result, executable: false, crossSkill: true
  };
}

module.exports = { GOALS, PICKAXES, planBedrockResourceProgression, recipeFor, recipeForMatching };
