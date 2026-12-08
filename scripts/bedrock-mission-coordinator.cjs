'use strict';

const { randomUUID } = require('node:crypto');
const { startLearningTask, stopLearningTask, gameplaySkillManifest, learningEngineFor } = require('./bedrock-skill-manifest.cjs');
const {
  planBedrockOdysseyDependencyWorkflow,
  startBedrockOdysseyDependencyWorkflow,
  cancelBedrockOdysseyDependencyWorkflow,
  snapshotBedrockOdysseyDependencyWorkflow
} = require('./bedrock-odyssey-dependency-engine.cjs');

const MAX_OBSERVATION_AGE_MS = 10000;
const MAX_PLACEMENT_REACH = 4.75;
const WALL_STEPS = 14;
const VALID_MISSIONS = new Set([
  'guardian_escort', 'survival_patrol', 'safe_exploration',
  'return_home', 'retrieve_selected_drop', 'voyager_skill', 'odyssey_skill', 'builder_shelter_walls'
]);

function finitePosition(value) {
  return value && typeof value === 'object' &&
    ['x', 'y', 'z'].every(key => Number.isFinite(value[key]) && Math.abs(value[key]) <= 30000000);
}

function observationAge(terrain, dimension, position) {
  try {
    const age = terrain?.observationAge?.(dimension, position.x, position.y, position.z);
    return Number.isFinite(age) && age >= 0 ? age : null;
  } catch {
    return null;
  }
}

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function ringOffsets() {
  return [
    [-1, -1], [0, -1], [1, -1], [1, 0],
    [1, 1], [0, 1], [-1, 1], [-1, 0]
  ];
}

function playerInventoryAndHeldBlock(world, material = null) {
  const ledger = world?.inventoryLedger;
  if (!ledger || typeof ledger.playerInventory !== 'function' ||
      typeof ledger.containerSnapshot !== 'function') {
    return { ok: false, reason: 'server_inventory_ledger_unavailable' };
  }
  const inventory = ledger.playerInventory({ maxAgeMs: MAX_OBSERVATION_AGE_MS });
  const selected = world.selectedHotbarSlot;
  if (!inventory.known || !inventory.fresh || !inventory.fullSnapshotFresh ||
      !inventory.registryKnown || inventory.unresolvedItemCount !== 0 ||
      inventory.container?.container_id !== 'hotbar_and_inventory') {
    return { ok: false, reason: inventory.reason ?? 'fresh_resolved_player_inventory_required' };
  }
  if (!Number.isInteger(selected) || selected < 0 || selected > 8 ||
      world.lastEquipmentSlot !== selected ||
      !Number.isFinite(world.lastEquipmentAt) ||
      world.clock() < world.lastEquipmentAt ||
      world.clock() - world.lastEquipmentAt > MAX_OBSERVATION_AGE_MS ||
      !Number.isInteger(world.lastEquipmentNetworkId)) {
    return { ok: false, reason: 'fresh_server_confirmed_held_block_required' };
  }
  const window = ledger.containerSnapshot({
    window_id: 0, container: { container_id: 'hotbar_and_inventory' }
  }, { maxAgeMs: MAX_OBSERVATION_AGE_MS });
  const held = window.slots?.[selected];
  if (!window.known || !window.fresh || !window.fullSnapshotFresh ||
      window.unresolvedItemCount !== 0 || !held || held.empty ||
      held.fresh !== true || held.networkId !== world.lastEquipmentNetworkId ||
      !Number.isInteger(held.count) || held.count < WALL_STEPS ||
      typeof held.itemName !== 'string' ||
      !/^minecraft:[a-z0-9_./-]{1,80}$/.test(held.itemName) ||
      held.itemName.endsWith('_slab') || held.itemName.endsWith('_stairs') ||
      held.itemName.endsWith('_fence') || held.itemName.endsWith('_wall')) {
    return { ok: false, reason: '14_server_verified_full_blocks_must_be_held_in_selected_hotbar_slot' };
  }
  if (material && material !== held.itemName)
    return { ok: false, reason: 'selected_held_block_does_not_match_requested_material',
      requestedMaterial: material, heldMaterial: held.itemName };
  const total = inventory.items.reduce((sum, item) =>
    sum + (item?.empty !== true && item.itemName === held.itemName && Number.isInteger(item.count)
      ? item.count : 0), 0);
  if (total < WALL_STEPS)
    return { ok: false, reason: 'insufficient_verified_block_count',
      itemName: held.itemName, required: WALL_STEPS, available: total };
  return { ok: true, itemName: held.itemName, available: total, selectedSlot: selected, inventory };
}

/**
 * A deliberately small, bounded builder. It places one full-block 3x3
 * perimeter wall two blocks high, leaving a two-block-high doorway. Every block is
 * sent through BedrockSurvivalPlacement and the next block is not attempted
 * until both a matching server block update and exact held-stack decrement
 * have been observed. It does not build a roof or claim to create a complete
 * house.
 */
class BedrockVerifiedBlueprintBuilder {
  constructor(options = {}) {
    this.clock = options.clock ?? Date.now;
    this.active = null;
    this.last = { status: 'idle', reason: 'no_blueprint_run' };
  }

  plan(world, options = {}) {
    const blocked = reason => ({ status: 'blocked', reason, executable: false });
    if (!world || world.closed || world.spawned !== true) return blocked('authenticated_bedrock_world_required');
    if (!finitePosition(world.position) || world.positionUsable?.() !== true)
      return blocked('fresh_server_position_required');
    if (!Number.isInteger(world.dimension) || !world.terrain ||
        typeof world.terrain.observationAge !== 'function' ||
        typeof world.terrain.blockName !== 'function' ||
        typeof world.terrain.kind !== 'function') return blocked('verified_terrain_unavailable');
    if (world.gameplayWorld?.().safetyHold || world.respawnRecovery?.state !== 'alive')
      return blocked('survival_safety_gate_active');
    if (world.movement?.capability?.(world) !== 'ready')
      return blocked('physics_movement_capability_not_ready');
    if (world.playerGameMode !== 'survival') return blocked('survival_game_mode_required');
    if (world.itemStackNetManager !== true) return blocked('server_authoritative_inventory_not_negotiated');
    if (!world.survivalPlacement || typeof world.survivalPlacement.start !== 'function')
      return blocked('server_verified_survival_placement_executor_unavailable');
    if (world.manualInputState?.active === true ||
        world.movement?.snapshot?.()?.manualOverrideActive === true)
      return blocked('manual_control_has_priority');
    if (world.gameplayAgent?.snapshot?.()?.active || world.autonomy?.snapshot?.()?.active ||
        world.blockBreaker?.snapshot?.()?.active || world.pendingCraft || world.pendingResourceGather ||
        world.gameplayTransactions?.snapshot?.()?.pending ||
        world.survivalPlacement?.snapshot?.()?.pending) {
      return blocked('another_gameplay_action_owns_the_world');
    }

    const held = playerInventoryAndHeldBlock(world, options.material ?? null);
    if (!held.ok) return blocked(held.reason);

    const feetY = Math.floor(world.position.y - 1.62 + 0.01);
    const playerX = Math.floor(world.position.x);
    const playerZ = Math.floor(world.position.z);
    const candidates = [
      { dx: 3, dz: 0 }, { dx: -3, dz: 0 },
      { dx: 0, dz: 3 }, { dx: 0, dz: -3 }
    ];
    let selected = null;
    const failures = [];

    for (const direction of candidates) {
      const centerX = playerX + direction.dx;
      const centerZ = playerZ + direction.dz;
      const offsets = ringOffsets();
      const doorway = { x: centerX - Math.sign(direction.dx), z: centerZ - Math.sign(direction.dz) };
      // For a north/south approach, the doorway is centered on the near edge.
      if (direction.dx === 0) {
        doorway.x = centerX;
        doorway.z = centerZ - Math.sign(direction.dz);
      }
      const bottom = offsets
        .map(([dx, dz]) => ({ x: centerX + dx, y: feetY + 1, z: centerZ + dz }))
        .filter(position => !(position.x === doorway.x && position.z === doorway.z));
      const top = offsets
        .map(([dx, dz]) => ({ x: centerX + dx, y: feetY + 2, z: centerZ + dz }))
        .filter(position => !(position.x === doorway.x && position.z === doorway.z));
      const targets = [...bottom, ...top];
      let reason = null;
      for (const target of targets) {
        if (distance(world.position, { x: target.x + 0.5, y: target.y + 0.5, z: target.z + 0.5 }) >
            MAX_PLACEMENT_REACH) {
          reason = 'blueprint_outside_survival_placement_reach';
          break;
        }
        const targetAge = observationAge(world.terrain, world.dimension, target);
        if (targetAge === null || targetAge > MAX_OBSERVATION_AGE_MS) {
          reason = 'blueprint_target_observation_missing_or_stale';
          break;
        }
        if (world.terrain.blockName(world.dimension, target.x, target.y, target.z) !== 'minecraft:air') {
          reason = 'blueprint_target_not_verified_air';
          break;
        }
        if (world.terrain.kind(world.dimension, target.x, target.y, target.z) === 'hazard') {
          reason = 'blueprint_target_is_hazardous';
          break;
        }
      }
      if (reason) {
        failures.push(reason);
        continue;
      }
      for (const target of bottom) {
        const support = { x: target.x, y: target.y - 1, z: target.z };
        const age = observationAge(world.terrain, world.dimension, support);
        if (age === null || age > MAX_OBSERVATION_AGE_MS ||
            world.terrain.kind(world.dimension, support.x, support.y, support.z) !== 'solid') {
          reason = 'shelter_foundation_requires_fresh_solid_ground';
          break;
        }
      }
      if (reason) {
        failures.push(reason);
        continue;
      }
      selected = { center: { x: centerX, y: feetY + 1, z: centerZ },
        doorway, bottom, top, direction };
      break;
    }
    if (!selected) return blocked(failures[0] ?? 'no_safe_blueprint_site_found');

    const life = world.lifeSenses?.snapshot?.({
      position: world.position, dimension: world.dimension, spawned: world.spawned,
      closed: world.closed, respawnState: world.respawnRecovery?.state, terrain: world.terrain
    });
    const entities = Array.isArray(life?.nearbyEntities) ? life.nearbyEntities : [];
    for (const target of [...selected.bottom, ...selected.top]) {
      const occupied = entities.find(entity => entity?.position && Number.isFinite(entity.distance) &&
        Math.hypot(entity.position.x - (target.x + 0.5), entity.position.y - (target.y + 0.5),
          entity.position.z - (target.z + 0.5)) < 1.1);
      if (occupied) return blocked('nearby_entity_occupies_blueprint_cell');
    }

    const steps = [
      ...selected.bottom.map(target => ({ target, support: { x: target.x, y: target.y - 1, z: target.z } })),
      ...selected.top.map(target => ({ target, support: { x: target.x, y: target.y - 1, z: target.z } }))
    ];
    return {
      status: 'ready',
      reason: 'fresh_terrain_inventory_and_survival_placement_preflight_passed',
      executable: true,
      blueprint: 'shelter_perimeter_walls_3x3_two_high',
      description: '14 full blocks · 3×3 perimeter · two blocks high · two-block-high doorway · no roof',
      material: held.itemName,
      requiredBlocks: WALL_STEPS,
      availableBlocks: held.available,
      selectedSlot: held.selectedSlot,
      center: selected.center,
      doorway: selected.doorway,
      steps
    };
  }

  start(world, options = {}) {
    if (this.active) return { status: 'rejected', reason: 'blueprint_builder_busy' };
    if (options.confirmed !== true) return { status: 'rejected', reason: 'confirmation_required' };
    const plan = this.plan(world, options);
    if (plan.status !== 'ready') return plan;
    this.active = {
      plan,
      dimension: world.dimension,
      index: 0,
      pendingRequestId: null,
      completed: [],
      startedAt: this.clock(),
      status: 'running',
      reason: 'waiting_for_first_server_verified_placement'
    };
    this.last = this.snapshot();
    const result = this.dispatchNext(world);
    if (result.status !== 'accepted') {
      this.active = null;
      this.last = { ...result, status: 'failed', blueprint: plan.blueprint,
        completedBlocks: 0, totalBlocks: plan.steps.length };
      return result;
    }
    return { status: 'accepted', reason: 'blueprint_started_waiting_for_server_block_and_inventory_verification',
      blueprint: plan.blueprint, material: plan.material, totalBlocks: plan.steps.length,
      center: plan.center, doorway: plan.doorway, awaitingServerConfirmation: true };
  }

  dispatchNext(world) {
    const run = this.active;
    if (!run || run.status !== 'running') return { status: 'rejected', reason: 'blueprint_not_running' };
    if (run.index >= run.plan.steps.length) {
      run.status = 'completed';
      run.reason = 'all_14_blocks_server_verified';
      run.completedAt = this.clock();
      this.last = this.snapshot();
      this.active = null;
      return { status: 'ok', reason: run.reason };
    }
    const step = run.plan.steps[run.index];
    const targetAge = observationAge(world.terrain, world.dimension, step.target);
    const supportAge = observationAge(world.terrain, world.dimension, step.support);
    if (targetAge === null || supportAge === null ||
        targetAge > MAX_OBSERVATION_AGE_MS || supportAge > MAX_OBSERVATION_AGE_MS ||
        world.terrain.blockName(world.dimension, step.target.x, step.target.y, step.target.z) !== 'minecraft:air' ||
        world.terrain.kind(world.dimension, step.support.x, step.support.y, step.support.z) !== 'solid') {
      return { status: 'blocked', reason: 'next_blueprint_step_requires_fresh_air_target_and_solid_support' };
    }
    if (world.manualInputState?.active === true ||
        world.movement?.snapshot?.()?.manualOverrideActive === true ||
        world.gameplayWorld?.().safetyHold) {
      return { status: 'blocked', reason: 'manual_or_survival_safety_preempted_blueprint' };
    }
    const requestId = 'blueprint_' + randomUUID().replace(/-/g, '').slice(0, 24);
    const result = world.survivalPlacement.start(
      requestId, step.support, 1, true, run.plan.material
    );
    if (result?.status !== 'accepted') return result ?? { status: 'blocked', reason: 'placement_executor_returned_no_result' };
    run.pendingRequestId = requestId;
    run.reason = 'placement_dispatched_waiting_for_server_block_and_inventory';
    this.last = this.snapshot();
    return result;
  }

  tick(world) {
    const run = this.active;
    if (!run) return this.last;
    if (world.closed || !world.spawned || world.dimension !== run.dimension) {
      return this.fail(world, 'world_or_dimension_changed');
    }
    if (world.manualInputState?.active === true ||
        world.movement?.snapshot?.()?.manualOverrideActive === true) {
      return this.fail(world, 'manual_control_preempted_blueprint');
    }
    if (world.gameplayWorld?.().safetyHold || world.respawnRecovery?.state !== 'alive') {
      return this.fail(world, 'survival_safety_preempted_blueprint');
    }
    const pending = world.survivalPlacement?.snapshot?.()?.pending;
    if (pending?.requestId === run.pendingRequestId) return this.snapshot();
    const placement = world.survivalPlacement?.snapshot?.()?.last;
    if (!placement || placement.requestId !== run.pendingRequestId) return this.snapshot();
    if (placement.status !== 'ok' || placement.postconditionVerified !== true ||
        placement.serverBlockVerified !== true || placement.serverInventoryVerified !== true) {
      return this.fail(world, placement.reason ?? 'server_placement_postcondition_not_verified');
    }
    run.completed.push({ ...run.plan.steps[run.index].target, requestId: run.pendingRequestId,
      serverVerifiedAt: placement.completedAt ?? this.clock() });
    run.index++;
    run.pendingRequestId = null;
    if (run.index >= run.plan.steps.length) {
      run.status = 'completed';
      run.reason = 'all_14_blocks_server_verified';
      run.completedAt = this.clock();
      this.active = null;
      this.last = this.snapshotRun(run);
      return this.last;
    }
    const dispatched = this.dispatchNext(world);
    if (dispatched.status !== 'accepted') return this.fail(world, dispatched.reason ?? 'next_blueprint_step_not_accepted');
    return this.snapshot();
  }

  fail(world, reason) {
    const run = this.active;
    if (!run) return this.last;
    if (world.survivalPlacement?.snapshot?.()?.pending)
      world.survivalPlacement.cancel(reason);
    run.status = reason.includes('preempted') ? 'paused' : 'failed';
    run.reason = String(reason).slice(0, 120);
    run.completedAt = this.clock();
    this.active = null;
    this.last = this.snapshotRun(run);
    return this.last;
  }

  stop(world, reason = 'user_stopped') {
    if (!this.active) return { status: 'ok', reason: 'no_active_blueprint' };
    return this.fail(world, reason);
  }

  snapshotRun(run) {
    return {
      status: run.status, reason: run.reason,
      blueprint: run.plan.blueprint, description: run.plan.description,
      material: run.plan.material, completedBlocks: run.completed.length,
      totalBlocks: run.plan.steps.length, remainingBlocks: Math.max(0, run.plan.steps.length - run.completed.length),
      center: { ...run.plan.center }, doorway: { ...run.plan.doorway },
      active: run.status === 'running', startedAt: run.startedAt, completedAt: run.completedAt ?? null,
      lastVerifiedBlock: run.completed.length ? { ...run.completed[run.completed.length - 1] } : null,
      verifiedBlocks: run.completed.map(item => ({ ...item }))
    };
  }

  snapshot() {
    if (this.active) return this.snapshotRun(this.active);
    return { ...this.last };
  }
}

class BedrockMissionCoordinator {
  constructor(options = {}) {
    this.clock = options.clock ?? Date.now;
    this.builder = options.builder ?? new BedrockVerifiedBlueprintBuilder({ clock: this.clock });
    this.odyssey = options.odyssey ?? {
      plan: planBedrockOdysseyDependencyWorkflow,
      start: startBedrockOdysseyDependencyWorkflow,
      cancel: cancelBedrockOdysseyDependencyWorkflow,
      snapshot: snapshotBedrockOdysseyDependencyWorkflow
    };
    this.active = null;
    this.last = { status: 'idle', reason: 'no_active_mission' };
    this.lastPreview = null;
    this.generation = 0;
  }

  preflight(world, missionId, args = {}) {
    if (!VALID_MISSIONS.has(missionId)) return { status: 'rejected', reason: 'unsupported_mission' };
    if (!world || world.closed || world.spawned !== true) return { status: 'blocked', reason: 'authenticated_bedrock_world_required' };
    if (world.respawnRecovery?.state !== 'alive') return { status: 'blocked', reason: 'respawn_recovery_not_ready' };
    if (world.manualInputState?.active === true ||
        world.movement?.snapshot?.()?.manualOverrideActive === true) return { status: 'blocked', reason: 'manual_control_has_priority' };
    if (world.gameplayWorld?.().safetyHold) return { status: 'blocked', reason: 'survival_safety_hold' };
    const movementRequired = [
      'guardian_escort', 'survival_patrol', 'safe_exploration',
      'return_home', 'retrieve_selected_drop', 'builder_shelter_walls'
    ].includes(missionId);
    const freshPosition = world.positionUsable?.() === true;
    const movementReady = world.movement?.capability?.(world) === 'ready';
    if (movementRequired && !freshPosition)
      return { status: 'blocked', reason: 'fresh_server_position_required' };
    if (movementRequired && !movementReady)
      return { status: 'blocked', reason: 'verified_physics_movement_unavailable' };
    if (world.gameplayAgent?.snapshot?.()?.active || world.autonomy?.snapshot?.()?.active)
      return { status: 'blocked', reason: 'another_navigation_executor_is_active' };
    if (world.blockBreaker?.snapshot?.()?.active || world.pendingCraft || world.pendingResourceGather ||
        world.pendingBlockPlacement || world.gameplayTransactions?.snapshot?.()?.pending ||
        world.survivalPlacement?.snapshot?.()?.pending)
      return { status: 'blocked', reason: 'another_bedrock_interaction_owns_the_world' };
    if (this.active) return { status: 'blocked', reason: 'another_mission_is_active' };

    const envelope = world.runtimeExtensions?.envelope?.evaluate?.('execute_skill', {
      confirmed: args.confirmed === true || args.previewOnly === true,
      worldReady: world.spawned === true,
      sessionClosed: world.closed === true,
      freshPosition: !movementRequired || freshPosition,
      // Voyager and ODYSSEY executors perform their own exact per-action
      // observation/inventory/recipe preflights. Only movement missions need
      // the shared bridge position-age gate here.
      freshObservation: !movementRequired || (world.lastServerPositionAt != null &&
        this.clock() >= world.lastServerPositionAt &&
        this.clock() - world.lastServerPositionAt <= MAX_OBSERVATION_AGE_MS),
      safetyHold: world.gameplayWorld?.().safetyHold === true,
      controllerBusy: false,
      executorAvailable: missionId === 'builder_shelter_walls'
        ? typeof world.survivalPlacement?.start === 'function'
        : missionId === 'voyager_skill'
          ? typeof startLearningTask === 'function'
          : missionId === 'odyssey_skill'
            ? typeof this.odyssey?.start === 'function'
            : typeof world.gameplayAgent?.start === 'function',
      capabilityAvailable: !movementRequired || movementReady
    });
    if (envelope && envelope.allowed !== true)
      return { status: 'blocked', reason: envelope.reason ?? 'shared_action_envelope_blocked' };

    if (missionId === 'guardian_escort') {
      if (typeof args.playerName !== 'string' || !/^[a-zA-Z0-9_ #.-]{1,32}$/.test(args.playerName))
        return { status: 'rejected', reason: 'selected_player_name_required' };
      const visibleNames = world.layerTwo?.knownPlayers?.(world.gameplayWorld()) ??
        world.layerTwo?.snapshot?.(world.gameplayWorld())?.visiblePlayerNames ?? [];
      if (!visibleNames.includes(args.playerName)) return { status: 'blocked', reason: 'guardian_target_must_be_visible_in_current_world' };
      return { status: 'ready', executor: 'existing_bedrock_gameplay_agent',
        behavior: 'follow_selected_player_and_retreat_from_recognized_hostiles_no_combat' };
    }
    if (missionId === 'survival_patrol' || missionId === 'safe_exploration' ||
        missionId === 'return_home' || missionId === 'retrieve_selected_drop') {
      if (!world.gameplayAgent || typeof world.gameplayAgent.start !== 'function')
        return { status: 'blocked', reason: 'existing_bedrock_gameplay_agent_unavailable' };
      if (!world.lifeSenses || !world.intelligence) return { status: 'blocked', reason: 'structured_life_perception_unavailable' };
      const goal = {
        survival_patrol: 'auto', safe_exploration: 'explore',
        return_home: 'return_home', retrieve_selected_drop: 'gather'
      }[missionId];
      const blocker = world.gameplayAgent.readiness?.(world);
      if (blocker) return { status: 'blocked', reason: blocker };
      if (goal === 'return_home' && world.layerTwo?.preview?.(world.gameplayWorld())?.goal !== 'return')
        return { status: 'blocked', reason: 'mark_home_and_select_return_plan_first' };
      if (goal === 'gather' && !world.layerThree?.preview?.(world.gameplayWorld())?.itemName)
        return { status: 'blocked', reason: 'select_observed_drop_first' };
      return { status: 'ready', executor: 'existing_bedrock-gameplay-agent', goal };
    }
    if (missionId === 'voyager_skill') {
      const taskId = args.taskId;
      if (typeof taskId !== 'string' || !/^[a-z][a-z0-9_]{2,47}$/.test(taskId))
        return { status: 'rejected', reason: 'valid_voyager_task_id_required' };
      const state = gameplaySkillManifest(world).learning;
      if (!state || state.status === 'unavailable') return { status: 'blocked', reason: 'voyager_learning_engine_unavailable' };
      return { status: 'ready', executor: 'persistent_voyager_bedrock_learning_engine', taskId };
    }
    if (missionId === 'odyssey_skill') {
      const taskId = args.taskId;
      if (typeof taskId !== 'string' || !/^[a-z][a-z0-9_]{2,47}$/.test(taskId))
        return { status: 'rejected', reason: 'valid_odyssey_skill_id_required' };
      const taskArgs = args.args && typeof args.args === 'object' && !Array.isArray(args.args) ? args.args : {};
      const plan = this.odyssey.plan(world, taskId, taskArgs);
      return plan.canStart === true
        ? { status: 'ready', executor: 'existing_bedrock_odyssey_dependency_engine', taskId, plan }
        : { status: 'blocked', reason: plan.reason ?? 'odyssey_dependency_preflight_failed', plan };
    }
    if (missionId === 'builder_shelter_walls') {
      const plan = this.builder.plan(world, { material: args.material ?? null });
      return plan.status === 'ready' ? { ...plan, executor: 'verified_survival_placement' } : plan;
    }
    return { status: 'rejected', reason: 'unsupported_mission' };
  }

  preview(world, missionId, args = {}) {
    const result = this.preflight(world, missionId, { ...args, previewOnly: true });
    this.lastPreview = { ...result, missionId, previewedAt: this.clock(), previewOnly: true, dispatchAllowed: false };
    return this.lastPreview;
  }

  start(world, missionId, options = {}) {
    if (options.confirmed !== true) return { status: 'rejected', reason: 'confirmation_required' };
    const preflight = this.preflight(world, missionId, options);
    if (preflight.status !== 'ready') return preflight;
    let result;
    const context = { missionId, startedAt: this.clock(), generation: ++this.generation };
    if (missionId === 'guardian_escort') {
      result = world.gameplayAgent.start(world, {
        confirmed: true, goal: 'follow', playerName: options.playerName
      });
      context.owner = 'gameplay_agent';
      context.goal = 'follow';
    } else if (missionId === 'survival_patrol' || missionId === 'safe_exploration' ||
        missionId === 'return_home' || missionId === 'retrieve_selected_drop') {
      const goal = preflight.goal;
      result = world.gameplayAgent.start(world, { confirmed: true, goal });
      context.owner = 'gameplay_agent';
      context.goal = goal;
    } else if (missionId === 'voyager_skill') {
      result = startLearningTask(world, options.taskId, { confirmed: true });
      context.owner = 'voyager';
      context.taskId = options.taskId;
    } else if (missionId === 'odyssey_skill') {
      result = this.odyssey.start(world, options.taskId,
        options.args && typeof options.args === 'object' ? options.args : {}, { confirmed: true });
      context.owner = 'odyssey';
      context.taskId = options.taskId;
    } else if (missionId === 'builder_shelter_walls') {
      result = this.builder.start(world, { confirmed: true, material: options.material ?? null });
      context.owner = 'builder';
    }
    const accepted = result?.accepted === true || ['accepted', 'running', 'completed'].includes(result?.status);
    if (!accepted) return result ?? { status: 'rejected', reason: 'mission_executor_unavailable' };
    if (context.owner === 'odyssey' && result?.status === 'completed') {
      if (result.verified !== true)
        return { status: 'rejected', reason: 'odyssey_terminal_state_not_server_verified' };
      this.last = { status: 'completed', reason: result.reason ?? 'odyssey_postcondition_already_satisfied',
        missionId, owner: context.owner, executor: preflight.executor,
        completedAt: this.clock(), serverVerified: true, verifiedSteps: 0, detail: result };
      return { status: 'accepted', reason: 'mission_already_satisfied_by_authoritative_state',
        missionId, executor: preflight.executor, serverVerified: true, completed: true, detail: result };
    }
    this.active = context;
    this.last = { status: 'active', reason: result.reason ?? 'mission_accepted',
      missionId, owner: context.owner, executor: preflight.executor,
      acceptedAt: context.startedAt, serverVerified: false, verifiedSteps: 0,
      detail: result };
    const startStatus = context.owner === 'odyssey' && result.status === 'running'
      ? 'running' : 'accepted';
    return { ...result, status: startStatus, accepted: true,
      reason: result.reason ?? 'mission_started_waiting_for_server_verified_progress',
      missionId, executor: preflight.executor, serverVerified: false, detail: result };
  }

  tick(world) {
    if (!this.active) return this.last;
    const context = this.active;
    if (context.owner === 'builder') {
      const result = this.builder.tick(world);
      if (result.status === 'completed' || result.status === 'failed' || result.status === 'paused') {
        this.last = { ...result, missionId: context.missionId, owner: context.owner,
          serverVerified: result.status === 'completed', verifiedSteps: result.completedBlocks ?? 0 };
        this.active = null;
      } else {
        this.last = { ...result, status: 'active', missionId: context.missionId,
          owner: context.owner, serverVerified: false, verifiedSteps: result.completedBlocks ?? 0 };
      }
      return this.last;
    }
    if (context.owner === 'gameplay_agent') {
      const agent = world.gameplayAgent?.snapshot?.() ?? {};
      if (agent.active) {
        this.last = { ...this.last, status: 'active', reason: agent.reason,
          verifiedSteps: agent.serverVerifiedSteps ?? 0, serverVerified: agent.serverVerified === true,
          agent: { active: true, goal: agent.goal, phase: agent.phase, reason: agent.reason,
            verifiedSteps: agent.serverVerifiedSteps ?? 0 } };
        return this.last;
      }
      const success = ['target_reached', 'server_confirmed_item_pickup'].includes(agent.reason);
      this.last = { ...this.last, status: success ? 'completed' : 'paused',
        reason: agent.reason ?? 'gameplay_agent_stopped',
        completedAt: this.clock(), verifiedSteps: agent.serverVerifiedSteps ?? 0,
        serverVerified: success };
      this.active = null;
      return this.last;
    }
    if (context.owner === 'voyager') {
      const learning = gameplaySkillManifest(world).learning ?? {};
      const activeTask = learning.activeTask;
      if (activeTask?.id === context.taskId) {
        this.last = { ...this.last, status: 'active', reason: activeTask.reason ?? 'learning_task_active',
          verifiedSteps: activeTask.verifiedSteps ?? 0, serverVerified: false };
        return this.last;
      }
      const engine = learningEngineFor(world);
      const completed = [...(engine?.recentRuns ?? [])].reverse().find(run =>
        run?.taskId === context.taskId && Number.isFinite(run.at) && run.at >= context.startedAt);
      const verified = completed?.outcome === 'verified';
      this.last = { ...this.last,
        status: verified ? 'completed' : completed?.outcome === 'failed' ? 'failed' : 'paused',
        reason: String(completed?.reason ?? 'voyager_task_no_longer_active_verify_learning_outcome').slice(0, 120),
        completedAt: this.clock(),
        verifiedSteps: Number.isInteger(completed?.verifiedSteps) ? completed.verifiedSteps : 0,
        serverVerified: verified };
      this.active = null;
      return this.last;
    }
    if (context.owner === 'odyssey') {
      const workflow = this.odyssey.snapshot(world) ?? {};
      if (workflow.status === 'running') {
        this.last = { ...this.last, status: 'active',
          reason: workflow.reason ?? 'odyssey_dependency_workflow_running',
          verifiedSteps: Math.max(0, Math.min(100000, workflow.dependenciesCompleted ?? 0)),
          serverVerified: false,
          odyssey: { status: workflow.status, phase: workflow.phase,
            stepIndex: workflow.stepIndex, totalSteps: workflow.steps?.length ?? 0 } };
        return this.last;
      }
      const verified = workflow.status === 'completed' && (workflow.verified === true ||
        ['goal_and_all_dependency_postconditions_verified', 'authoritative_postcondition_already_met',
          'root_goal_already_satisfied_by_authoritative_state']
          .includes(workflow.reason));
      this.last = { ...this.last,
        status: verified ? 'completed' :
          ['failed', 'interrupted', 'cancelled'].includes(workflow.status) ? 'failed' : 'paused',
        reason: String(workflow.reason ?? 'odyssey_workflow_ended_without_verified_terminal_state').slice(0, 120),
        completedAt: this.clock(), serverVerified: verified,
        verifiedSteps: Number.isInteger(workflow.dependenciesCompleted) ? workflow.dependenciesCompleted : 0,
        odyssey: { status: workflow.status ?? 'unknown', phase: workflow.phase ?? 'unknown',
          stepIndex: workflow.stepIndex ?? 0, totalSteps: workflow.steps?.length ?? 0 } };
      this.active = null;
      return this.last;
    }
    return this.last;
  }

  stop(world, reason = 'user_stopped') {
    if (!this.active) return { status: 'ok', reason: 'no_active_mission' };
    const context = this.active;
    if (context.owner === 'builder') this.builder.stop(world, reason);
    else if (context.owner === 'gameplay_agent') world.gameplayAgent?.stop?.(reason);
    else if (context.owner === 'voyager') stopLearningTask(world, reason);
    else if (context.owner === 'odyssey') this.odyssey.cancel(world, reason);
    this.active = null;
    this.last = { ...this.last, status: 'paused', reason, stoppedAt: this.clock(), serverVerified: false };
    return { status: 'ok', reason: 'mission_stopped', missionId: context.missionId };
  }

  snapshot() {
    return {
      active: this.active ? { ...this.active } : null,
      last: { ...this.last },
      preview: this.lastPreview ? { ...this.lastPreview } : null,
      builder: this.builder.snapshot(),
      availableMissions: [...VALID_MISSIONS]
    };
  }

  reset(world, reason = 'world_reset') {
    this.stop(world, reason);
    this.builder.stop(world, reason);
    this.active = null;
    this.last = { status: 'idle', reason };
    this.lastPreview = null;
    this.generation++;
  }
}

module.exports = {
  BedrockMissionCoordinator,
  BedrockVerifiedBlueprintBuilder,
  VALID_MISSIONS,
  playerInventoryAndHeldBlock
};
