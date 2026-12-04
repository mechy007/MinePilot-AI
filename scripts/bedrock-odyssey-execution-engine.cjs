'use strict';

const { randomUUID } = require('node:crypto');

// One MinePilot-owned dispatcher for every ODYSSEY composition. An entry is
// dispatchable only when a concrete Bedrock executor is registered; it is
// runnable only when its live plan also passes current world preconditions.
// No upstream ODYSSEY/Mineflayer executable code is imported or evaluated.

const { CATALOG } = require('./bedrock-odyssey-skill-library.cjs');
const {
  buildCraftPlan,
  startBedrockOdysseyCraftWorkflow,
  tickBedrockOdysseyCraftWorkflow,
  cancelBedrockOdysseyCraftWorkflow,
  snapshotBedrockOdysseyCraftWorkflow
} = require('./bedrock-odyssey-craft-workflow.cjs');

const BY_ID = new Map(CATALOG.compositions.map(skill => [skill.id, skill]));
const RUNS = new WeakMap();
const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted']);
const EQUIP_SKILLS = Object.freeze({
  equip_axe_or_craft_one: 'equipAxe',
  equip_hoe_or_craft_one: 'equipHoe',
  equip_pickaxe_or_craft_one: 'equipPickaxe',
  equip_sword_or_craft_one: 'equipSword'
});
const STONE_SKILLS = new Set(['mine_cobblestone', 'collect_cobblestone']);
const WOOD_SKILLS = new Set(['mine_wood_log']);
const STONE_BLOCKS = new Set([
  'minecraft:stone', 'minecraft:deepslate', 'minecraft:cobblestone',
  'minecraft:cobbled_deepslate', 'minecraft:granite', 'minecraft:diorite',
  'minecraft:andesite', 'minecraft:tuff'
]);
const TOOL_SUFFIX = Object.freeze({
  equipAxe: '_axe', equipHoe: '_hoe', equipPickaxe: '_pickaxe', equipSword: '_sword'
});
const MAX_OBSERVATION_AGE_MS = 5000;

function normalizeId(value) {
  return typeof value === 'string' && value.startsWith('odyssey_')
    ? value.slice('odyssey_'.length) : value;
}
function nowOf(world) {
  return typeof world?.clock === 'function' ? world.clock() : Date.now();
}
function isFresh(at, now, maxAge = 10000) {
  return Number.isFinite(at) && now >= at && now - at <= maxAge;
}
function findSkill(skillId) {
  return BY_ID.get(normalizeId(skillId)) ?? null;
}
function handlerFor(skill) {
  if (!skill) return null;
  if (skill.family === 'craft' || skill.family === 'make') return 'verified_craft_workflow';
  if (EQUIP_SKILLS[skill.id]) return 'verified_hotbar_equipment';
  if (WOOD_SKILLS.has(skill.id)) return 'verified_wood_gather_transaction';
  if (STONE_SKILLS.has(skill.id)) return 'verified_stone_gather_transaction';
  return null;
}
function blocked(skill, reason, extra = {}) {
  return {
    status: 'blocked', canStart: false, executable: false,
    skillId: skill?.id ?? null, family: skill?.family ?? null,
    reason, ...extra
  };
}
function planBedrockOdysseyExecution(world, skillId, args = {}) {
  const skill = findSkill(skillId);
  if (!skill) return blocked(null, 'unknown_odyssey_skill', { skillId: normalizeId(skillId) });
  if (args.count !== undefined &&
      (!Number.isInteger(args.count) || args.count < 1 || args.count > 64))
    return blocked(skill, 'invalid_requested_item_count', { requestedCount: args.count });
  const handler = handlerFor(skill);
  if (!handler) return blocked(skill, 'bedrock_executor_not_registered', {
    executor: null, requiredCapabilities: [...(skill.requiredCapabilities ?? [])]
  });
  if (!world || world.closed || world.spawned !== true)
    return blocked(skill, 'authenticated_bedrock_world_required', { executor: handler });
  if (RUNS.get(world)?.status === 'running' || snapshotBedrockOdysseyCraftWorkflow(world).status === 'running')
    return blocked(skill, 'another_odyssey_workflow_is_running', { executor: handler });

  if (handler === 'verified_craft_workflow') {
    const craftPlan = buildCraftPlan(skill.id, world, args);
    if (craftPlan.status === 'ready') return {
      status: 'ready', canStart: true, executable: true, executor: handler,
      skillId: skill.id, family: skill.family, reason: 'exact_bedrock_recipe_plan_available',
      craftPlan
    };
    const missingWood = /^minecraft:[a-z0-9_]+_(?:log|wood|stem|hyphae)$/.test(craftPlan.missingItem ?? '');
    const needsWoodVariant = craftPlan.reason === 'matching_log_or_explicit_plank_variant_required';
    const preferredBlockName = missingWood ? craftPlan.missingItem :
      (typeof args.blockName === 'string' ? args.blockName : null);
    const nearbyWood = (missingWood || needsWoodVariant)
      ? world.findNearbyResourceTarget?.('wood',
        preferredBlockName ? { blockName: preferredBlockName } : {}) : null;
    if (nearbyWood) return {
      status: 'ready', canStart: true, executable: true, executor: handler,
      skillId: skill.id, family: skill.family,
      reason: 'verified_nearby_wood_can_satisfy_recipe_dependency',
      resourceTarget: nearbyWood, craftPlan
    };
    return blocked(skill, craftPlan.reason ?? 'bedrock_recipe_plan_unavailable', {
      executor: handler, craftPlan
    });
  }

  const now = nowOf(world);
  const hotbar = world.layerThree?.hotbarItems?.();
  const hotbarReady = hotbar?.known === true && Array.isArray(hotbar.slots) &&
    isFresh(hotbar.observedAt, now);
  if (handler === 'verified_hotbar_equipment') {
    const primitive = EQUIP_SKILLS[skill.id];
    const suffix = TOOL_SUFFIX[primitive];
    const candidate = hotbarReady
      ? hotbar.slots.find(item => item?.count > 0 && typeof item.itemName === 'string' &&
          item.itemName.endsWith(suffix)) : null;
    if (!candidate) return blocked(skill, hotbarReady
      ? 'matching_tool_must_be_in_hotbar' : 'fresh_server_hotbar_required', {
      executor: handler, primitive
    });
    return {
      status: 'ready', canStart: true, executable: true, executor: handler,
      skillId: skill.id, family: skill.family, primitive,
      itemName: candidate.itemName, slot: candidate.slot,
      reason: 'matching_tool_observed_in_server_hotbar'
    };
  }

  if (handler === 'verified_wood_gather_transaction') {
    const p = args.position && ['x', 'y', 'z'].every(k => Number.isInteger(args.position[k]))
      ? args.position : world.findNearbyResourceTarget?.('wood',
        typeof args.blockName === 'string' ? { blockName: args.blockName } : {});
    if (!p || !['x', 'y', 'z'].every(k => Number.isInteger(p[k])))
      return blocked(skill, 'fresh_nearby_wood_target_required', { executor: handler });
    if (typeof world.terrain?.blockObservation !== 'function' || !Number.isInteger(world.dimension))
      return blocked(skill, 'decoded_bedrock_terrain_required', { executor: handler });
    const observation = world.terrain.blockObservation(
      world.dimension, p.x, p.y, p.z, MAX_OBSERVATION_AGE_MS
    );
    const normalizedWoodName = typeof observation?.name === 'string'
      ? observation.name.replace(/^minecraft:stripped_/, 'minecraft:') : null;
    if (observation?.fresh !== true ||
        !/^minecraft:[a-z0-9_]+_(?:log|wood|stem|hyphae)$/.test(normalizedWoodName ?? '') ||
        (typeof args.blockName === 'string' && observation.name !== args.blockName))
      return blocked(skill, 'fresh_supported_wood_block_required', {
        executor: handler, observedBlock: observation?.name ?? null
      });
    if (!world.position || world.positionUsable?.() !== true)
      return blocked(skill, 'fresh_server_position_required', { executor: handler });
    const distance = Math.hypot(
      p.x + 0.5 - world.position.x, p.y + 0.5 - world.position.y,
      p.z + 0.5 - world.position.z
    );
    if (!Number.isFinite(distance) || distance > 4.5)
      return blocked(skill, 'wood_target_out_of_interaction_range', { executor: handler, distance });
    if (typeof world.startResourceGather !== 'function')
      return blocked(skill, 'verified_resource_gather_executor_unavailable', { executor: handler });
    return {
      status: 'ready', canStart: true, executable: true, executor: handler,
      skillId: skill.id, family: skill.family, resource: 'wood',
      position: { ...p }, observedBlock: observation.name,
      reason: 'fresh_nearby_wood_and_server_position_verified'
    };
  }

  if (handler === 'verified_stone_gather_transaction') {
    const p = args.position && ['x', 'y', 'z'].every(k => Number.isInteger(args.position[k]))
      ? args.position : world.findNearbyResourceTarget?.('stone');
    if (!p || !['x', 'y', 'z'].every(k => Number.isInteger(p[k])))
      return blocked(skill, 'fresh_nearby_stone_target_required', { executor: handler });
    if (typeof world.terrain?.blockObservation !== 'function' || !Number.isInteger(world.dimension))
      return blocked(skill, 'decoded_bedrock_terrain_required', { executor: handler });
    const observation = world.terrain.blockObservation(
      world.dimension, p.x, p.y, p.z, MAX_OBSERVATION_AGE_MS
    );
    if (observation?.fresh !== true || !STONE_BLOCKS.has(observation.name))
      return blocked(skill, 'fresh_supported_stone_block_required', {
        executor: handler, observedBlock: observation?.name ?? null
      });
    if (!hotbarReady || !hotbar.slots.some(item =>
      item?.count > 0 && typeof item.itemName === 'string' && item.itemName.endsWith('_pickaxe')))
      return blocked(skill, 'server_observed_pickaxe_in_hotbar_required', {
        executor: handler, position: { ...p }, observedBlock: observation.name
      });
    if (!world.position || world.positionUsable?.() !== true)
      return blocked(skill, 'fresh_server_position_required', { executor: handler });
    const distance = Math.hypot(
      p.x + 0.5 - world.position.x, p.y + 0.5 - world.position.y,
      p.z + 0.5 - world.position.z
    );
    if (!Number.isFinite(distance) || distance > 4.5)
      return blocked(skill, 'stone_target_out_of_interaction_range', { executor: handler, distance });
    if (typeof world.startResourceGather !== 'function')
      return blocked(skill, 'verified_resource_gather_executor_unavailable', { executor: handler });
    return {
      status: 'ready', canStart: true, executable: true, executor: handler,
      skillId: skill.id, family: skill.family, resource: 'stone',
      position: { ...p }, observedBlock: observation.name,
      reason: 'fresh_stone_target_and_pickaxe_observed'
    };
  }
  return blocked(skill, 'executor_preflight_not_implemented', { executor: handler });
}

function snapshotBedrockOdysseyExecution(world) {
  const state = world && RUNS.get(world);
  if (!state) return snapshotBedrockOdysseyCraftWorkflow(world);
  if (state.mode === 'craft') {
    const craft = snapshotBedrockOdysseyCraftWorkflow(world);
    return {
      ...craft, skillId: state.skillId, executor: state.executor,
      phase: craft.phase ?? state.phase ?? 'crafting',
      verified: craft.status === 'completed'
    };
  }
  return {
    status: state.status, workflowId: state.workflowId, skillId: state.skillId,
    family: state.family, executor: state.executor, phase: state.phase,
    stepIndex: state.status === 'completed' ? 1 : 0, stepCount: 1,
    reason: state.reason, startedAt: state.startedAt, completedAt: state.completedAt,
    target: state.position ? { ...state.position } : null,
    verified: state.verified === true
  };
}

function startBedrockOdysseyExecution(world, skillId, args = {}, options = {}) {
  if (options.confirmed !== true)
    return { status: 'rejected', accepted: false, reason: 'confirmation_required' };
  const skill = findSkill(skillId);
  if (!skill) return { status: 'rejected', accepted: false, reason: 'unknown_odyssey_skill' };
  if (RUNS.get(world)?.status === 'running' ||
      snapshotBedrockOdysseyCraftWorkflow(world).status === 'running')
    return { status: 'rejected', accepted: false, reason: 'another_odyssey_workflow_is_running' };
  const plan = planBedrockOdysseyExecution(world, skill.id, args);
  if (plan.canStart !== true)
    return { ...plan, accepted: false, status: plan.status === 'blocked' ? 'blocked' : 'rejected' };

  const now = nowOf(world);
  if (plan.executor === 'verified_craft_workflow') {
    const result = startBedrockOdysseyCraftWorkflow(world, skill.id, args, { confirmed: true });
    if (result.accepted !== true) return { ...result, accepted: false, executable: false };
    // The craft workflow can report accepted:true after its synchronous first
    // dispatch failed. Do not install that terminal child as a running executor.
    if (['failed', 'rejected', 'blocked', 'interrupted', 'cancelled'].includes(result.status))
      return { ...result, accepted: false, executable: false };
    const state = {
      mode: 'craft', executor: plan.executor, skillId: skill.id, family: skill.family,
      status: result.status === 'completed' ? 'completed' : 'running',
      phase: result.phase ?? 'crafting', workflowId: result.workflowId,
      reason: result.reason ?? 'craft_workflow_started', startedAt: now,
      completedAt: result.status === 'completed' ? now : null
    };
    RUNS.set(world, state);
    return { ...result, executor: plan.executor, skillId: skill.id, accepted: true, executable: true };
  }

  if (plan.executor === 'verified_hotbar_equipment') {
    const result = world.selectHotbarTool?.(plan.primitive) ??
      { status: 'blocked', reason: 'hotbar_selection_executor_unavailable' };
    if (result.status === 'ok') {
      const completed = {
        mode: 'equip', executor: plan.executor, skillId: skill.id, family: skill.family,
        workflowId: 'odyssey-exec-' + randomUUID(),
        status: 'completed', phase: 'verified', reason: result.reason,
        expectedItemName: result.itemName ?? plan.itemName, startedAt: now,
        completedAt: now, verified: true
      };
      RUNS.set(world, completed);
      return { status: 'completed', accepted: true, executable: true,
        skillId: skill.id, executor: plan.executor, itemName: completed.expectedItemName,
        verified: true, reason: result.reason };
    }
    if (result.status !== 'accepted')
      return { ...result, accepted: false, executable: false, skillId: skill.id };
    const state = {
      mode: 'equip', executor: plan.executor, skillId: skill.id, family: skill.family,
      workflowId: 'odyssey-exec-' + randomUUID(),
      status: 'running', phase: 'awaiting_server_equipment',
      reason: 'hotbar_selection_sent_waiting_for_server_confirmation',
      expectedItemName: result.itemName ?? plan.itemName,
      expectedSlot: result.selectedSlot ?? plan.slot,
      startedAt: now, completedAt: null, verified: false
    };
    RUNS.set(world, state);
    return { status: 'accepted', accepted: true, executable: true,
      skillId: skill.id, executor: plan.executor, phase: state.phase,
      itemName: state.expectedItemName, selectedSlot: state.expectedSlot,
      awaitingServerConfirmation: true, reason: state.reason };
  }

  if (plan.executor === 'verified_wood_gather_transaction') {
    const result = world.startResourceGather('wood_gathering', plan.position, true);
    if (result.status !== 'accepted')
      return { ...result, accepted: false, executable: false, skillId: skill.id };
    const state = {
      mode: 'wood', executor: plan.executor, skillId: skill.id, family: skill.family,
      workflowId: 'odyssey-exec-' + randomUUID(),
      status: 'running', phase: 'gathering', reason: result.reason,
      position: { ...plan.position }, blockName: plan.observedBlock,
      startedAt: now, completedAt: null, verified: false
    };
    RUNS.set(world, state);
    return { ...result, accepted: true, executable: true, skillId: skill.id, executor: plan.executor,
      observedBlock: plan.observedBlock };
  }

  if (plan.executor === 'verified_stone_gather_transaction') {
    const result = world.startResourceGather('stone_gathering', plan.position, true);
    if (result.status === 'blocked' && result.toolSelection?.status === 'accepted') {
      const state = {
        mode: 'stone', executor: plan.executor, skillId: skill.id, family: skill.family,
        workflowId: 'odyssey-exec-' + randomUUID(),
        status: 'running', phase: 'awaiting_server_pickaxe_selection',
        reason: 'pickaxe_selection_sent_waiting_for_server_confirmation',
        position: { ...plan.position }, startedAt: now, completedAt: null, verified: false
      };
      RUNS.set(world, state);
      return { status: 'accepted', accepted: true, executable: true,
        skillId: skill.id, executor: plan.executor, phase: state.phase,
        awaitingServerConfirmation: true, reason: state.reason };
    }
    if (result.status !== 'accepted')
      return { ...result, accepted: false, executable: false, skillId: skill.id };
    const state = {
      mode: 'stone', executor: plan.executor, skillId: skill.id, family: skill.family,
      workflowId: 'odyssey-exec-' + randomUUID(),
      status: 'running', phase: 'gathering', reason: result.reason,
      position: { ...plan.position }, startedAt: now, completedAt: null, verified: false
    };
    RUNS.set(world, state);
    return { ...result, accepted: true, executable: true, skillId: skill.id, executor: plan.executor };
  }
  return { status: 'blocked', accepted: false, executable: false, reason: 'executor_dispatch_not_implemented' };
}

function tickBedrockOdysseyExecution(world) {
  const state = world && RUNS.get(world);
  if (!state || TERMINAL.has(state.status)) return snapshotBedrockOdysseyExecution(world);
  if (world.closed || world.spawned !== true) {
    state.status = 'interrupted';
    state.phase = 'interrupted';
    state.reason = 'bedrock_world_session_unavailable';
    state.completedAt = nowOf(world);
    if (state.mode === 'stone' || state.mode === 'wood') world.cancelResourceGather?.(state.reason);
    if (state.mode === 'craft') cancelBedrockOdysseyCraftWorkflow(world, state.reason);
    return snapshotBedrockOdysseyExecution(world);
  }

  if (state.mode === 'craft') {
    const craft = tickBedrockOdysseyCraftWorkflow(world);
    state.status = craft.status;
    state.phase = craft.phase ?? state.phase;
    state.reason = craft.reason ?? state.reason;
    if (TERMINAL.has(state.status)) state.completedAt = craft.completedAt ?? nowOf(world);
    return snapshotBedrockOdysseyExecution(world);
  }

  if (state.mode === 'equip') {
    const selection = world.hotbarSelectionSnapshot?.().last;
    if (selection?.status === 'verified' &&
        selection.itemName === state.expectedItemName &&
        selection.slot === state.expectedSlot) {
      state.status = 'completed';
      state.phase = 'verified';
      state.reason = 'server_equipment_packet_confirmed_tool_selection';
      state.verified = true;
      state.completedAt = nowOf(world);
    } else if (['timed_out', 'invalidated'].includes(selection?.status) &&
        selection.itemName === state.expectedItemName) {
      state.status = 'failed';
      state.phase = 'failed';
      state.reason = selection.reason ?? 'server_equipment_confirmation_failed';
      state.completedAt = nowOf(world);
    }
    return snapshotBedrockOdysseyExecution(world);
  }

  if (state.mode === 'wood') {
    const gather = world.lastResourceGather;
    if (gather?.resource === 'wood' && gather.position &&
        ['x', 'y', 'z'].every(k => gather.position[k] === state.position[k])) {
      if (gather.status === 'collected' && gather.inventoryVerified === true) {
        state.status = 'completed';
        state.phase = 'verified';
        state.reason = 'server_block_change_and_wood_inventory_increase_verified';
        state.verified = true;
        state.completedAt = gather.completedAt ?? nowOf(world);
      } else if (['incomplete', 'stopped', 'rejected'].includes(gather.status)) {
        state.status = 'failed';
        state.phase = 'failed';
        state.reason = gather.reason ?? 'wood_resource_gather_failed';
        state.completedAt = nowOf(world);
      }
    }
    return snapshotBedrockOdysseyExecution(world);
  }

  if (state.mode === 'stone') {
    if (state.phase === 'awaiting_server_pickaxe_selection') {
      const selection = world.hotbarSelectionSnapshot?.().last;
      if (selection?.status === 'verified' && /_pickaxe$/.test(selection.itemName ?? '')) {
        const result = world.startResourceGather?.('stone_gathering', state.position, true);
        if (result?.status === 'accepted') {
          state.phase = 'gathering';
          state.reason = 'pickaxe_verified_resource_gather_started';
        } else {
          state.status = 'failed';
          state.phase = 'failed';
          state.reason = result?.reason ?? 'resource_gather_restart_failed_after_pickaxe_selection';
          state.completedAt = nowOf(world);
        }
      } else if (['timed_out', 'invalidated'].includes(selection?.status)) {
        state.status = 'failed';
        state.phase = 'failed';
        state.reason = selection.reason ?? 'pickaxe_selection_failed';
        state.completedAt = nowOf(world);
      }
      return snapshotBedrockOdysseyExecution(world);
    }
    const gather = world.lastResourceGather;
    if (gather?.resource === 'stone' && gather.position &&
        ['x', 'y', 'z'].every(k => gather.position[k] === state.position[k])) {
      if (gather.status === 'collected' && gather.inventoryVerified === true) {
        state.status = 'completed';
        state.phase = 'verified';
        state.reason = 'server_block_change_and_inventory_increase_verified';
        state.verified = true;
        state.completedAt = gather.completedAt ?? nowOf(world);
      } else if (['incomplete', 'stopped', 'rejected'].includes(gather.status)) {
        state.status = 'failed';
        state.phase = 'failed';
        state.reason = gather.reason ?? 'stone_resource_gather_failed';
        state.completedAt = nowOf(world);
      }
    }
    return snapshotBedrockOdysseyExecution(world);
  }
  state.status = 'failed';
  state.reason = 'unknown_execution_mode';
  state.completedAt = nowOf(world);
  return snapshotBedrockOdysseyExecution(world);
}

function cancelBedrockOdysseyExecution(world, reason = 'user_cancelled') {
  const state = world && RUNS.get(world);
  if (!state || TERMINAL.has(state.status)) return false;
  if (state.mode === 'craft') cancelBedrockOdysseyCraftWorkflow(world, reason);
  if (state.mode === 'stone' || state.mode === 'wood') {
    world.cancelResourceGather?.(reason);
    world.blockBreaker?.abort?.(reason);
  }
  state.status = 'cancelled';
  state.phase = 'cancelled';
  state.reason = reason;
  state.completedAt = nowOf(world);
  return true;
}

function summarizeBedrockOdysseyExecution() {
  const familyCounts = {};
  const handlerCounts = {};
  let executorBackedCount = 0;
  for (const skill of CATALOG.compositions) {
    const handler = handlerFor(skill);
    familyCounts[skill.family] = (familyCounts[skill.family] ?? 0) + 1;
    if (handler) {
      executorBackedCount++;
      handlerCounts[handler] = (handlerCounts[handler] ?? 0) + 1;
    }
  }
  return {
    version: 'minepilot.odyssey-execution.v1',
    total: CATALOG.compositions.length,
    executorBackedCount,
    noExecutorRegisteredCount: CATALOG.compositions.length - executorBackedCount,
    registeredHandlerCoverage: executorBackedCount,
    // Handler counts are not a claim that skills can run in every world.
    // Use planBedrockOdysseyExecution for live preconditions.
    handlerCounts, familyCounts,
    arbitraryCodeExecution: false,
    verifiedPostconditionsRequired: true,
    unsupportedActionsFailClosed: true
  };
}

module.exports = {
  EQUIP_SKILLS, STONE_SKILLS, WOOD_SKILLS,
  handlerFor,
  planBedrockOdysseyExecution,
  startBedrockOdysseyExecution,
  tickBedrockOdysseyExecution,
  cancelBedrockOdysseyExecution,
  snapshotBedrockOdysseyExecution,
  summarizeBedrockOdysseyExecution
};
