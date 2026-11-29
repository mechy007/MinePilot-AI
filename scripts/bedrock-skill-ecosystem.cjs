'use strict';

// Shared Bedrock skill dependency graph and bounded multi-skill mission runner.
// Workflows reuse the existing single-owner learning/gameplay agent. This module
// never emits packets, controls movement directly, or invents an action executor.

const { SKILLS, getSkillProgression } = require('./bedrock-skill-progression.cjs');
const { COMPOSITE_SKILLS, taskPreflight } = require('./bedrock-open-world-skills.cjs');

const VERSION = 'minepilot.bedrock-skill-ecosystem.v1';

const EDGES = Object.freeze([
  ['world_inspection', 'inventory_observation', 'world_inventory_context'],
  ['world_inspection', 'terrain_awareness', 'decoded_world_terrain'],
  ['world_inspection', 'layered_world_analysis', 'shared_observation_generation'],
  ['world_inspection', 'entity_awareness', 'world_entity_context'],
  ['world_inspection', 'observation_freshness', 'observation_timestamp_context'],
  ['world_inspection', 'inspect_block_above', 'player_position_and_dimension_context'],
  ['world_inspection', 'inspect_blocks_around', 'bounded_world_observation_context'],
  ['world_inspection', 'find_safe_position', 'player_position_and_collision_context'],
  ['inspect_block_above', 'terrain_awareness', 'vertical_block_observation'],
  ['inspect_blocks_around', 'terrain_awareness', 'bounded_nearby_block_observations'],
  ['find_safe_position', 'pathfinding', 'verified_safe_position_candidate'],
  ['terrain_awareness', 'obstacle_avoidance', 'collision_classification'],
  ['obstacle_avoidance', 'pathfinding', 'hazard_free_route_constraints'],
  ['layered_world_analysis', 'entity_awareness', 'consistent_spatial_entity_snapshot'],
  ['observation_freshness', 'entity_awareness', 'fresh_entity_records'],
  ['observation_freshness', 'survival_safety', 'fresh_survival_observations'],
  ['entity_awareness', 'player_follow', 'selected_player_observation'],
  ['entity_awareness', 'observed_drop_retrieval', 'observed_item_entity'],
  ['inventory_observation', 'count_logs', 'resolved_log_inventory'],
  ['world_inspection', 'wood_gathering', 'fresh_position_and_loaded_terrain'],
  ['world_inspection', 'stone_gathering', 'fresh_position_and_loaded_terrain'],
  ['terrain_awareness', 'wood_gathering', 'verified_log_target'],
  ['terrain_awareness', 'stone_gathering', 'verified_stone_target'],
  ['inventory_observation', 'wood_gathering', 'pre_mining_inventory_baseline'],
  ['inventory_observation', 'stone_gathering', 'pre_mining_inventory_baseline'],
  ['inventory_observation', 'recipe_knowledge', 'resolved_inventory_for_recipe_planning'],
  ['recipe_knowledge', 'wood_gathering', 'wood_to_planks_progression'],
  ['recipe_knowledge', 'stone_gathering', 'cobblestone_to_stone_tool_progression'],
  ['wood_gathering', 'inventory_observation', 'verified_wood_inventory_delta'],
  ['stone_gathering', 'inventory_observation', 'verified_stone_inventory_delta'],
  ['recipe_knowledge', 'single_recipe_crafting', 'recipe_layout_and_station_requirements'],
  ['inventory_observation', 'count_planks', 'resolved_plank_inventory'],
  ['inventory_observation', 'observed_drop_retrieval', 'authoritative_inventory_baseline'],
  ['inventory_observation', 'single_block_mining', 'tool_and_resource_inventory'],
  ['terrain_awareness', 'single_block_mining', 'observed_mining_target'],
  ['count_logs', 'single_recipe_crafting', 'verified_log_material_count'],
  ['count_planks', 'single_recipe_crafting', 'verified_plank_material_count'],
  ['inventory_observation', 'single_recipe_crafting', 'authoritative_crafting_inventory'],
  ['terrain_awareness', 'single_block_placement', 'verified_air_target'],
  ['inventory_observation', 'single_block_placement', 'placement_item_stack'],
  ['survival_safety', 'pathfinding', 'safety_constrained_navigation'],
  ['pathfinding', 'return_home', 'same_dimension_home_route'],
  ['pathfinding', 'player_follow', 'verified_player_approach_route'],
  ['pathfinding', 'observed_drop_retrieval', 'verified_drop_approach_route'],
  ['pathfinding', 'automated_jump', 'verified_step_up_waypoint'],
  ['pathfinding', 'automated_sprint', 'verified_flat_corridor'],
  ['world_inspection', 'movement_priority', 'authenticated_session_control_context'],
  ['movement_priority', 'manual_movement', 'manual_control_ownership'],
  ['manual_movement', 'movement_priority', 'manual_preemption_and_release'],
  ['automated_jump', 'pathfinding', 'verified_jump_outcome'],
  ['automated_sprint', 'pathfinding', 'verified_sprint_outcome'],
  ['single_block_mining', 'inventory_observation', 'server_confirmed_mining_inventory_delta'],
  ['single_recipe_crafting', 'inventory_observation', 'server_confirmed_crafting_inventory_delta'],
  ['single_block_placement', 'world_inspection', 'server_confirmed_block_update'],
  ['survival_safety', 'guardian_companion', 'survival_gate_for_guardian_mission'],
  ['player_follow', 'guardian_companion', 'selected_player_for_guardian_mission'],
  ['return_home', 'guardian_companion', 'verified_home_completion'],
  ['pathfinding', 'scout_and_return', 'safe_scout_route'],
  ['return_home', 'scout_and_return', 'return_route'],
  ['observed_drop_retrieval', 'collect_and_return', 'server_confirmed_resource_pickup'],
  ['return_home', 'collect_and_return', 'return_route_after_collection'],
  ['player_follow', 'escort_and_return', 'selected_player_escort'],
  ['return_home', 'escort_and_return', 'home_route_after_escort']
].map(([from, to, artifact]) => Object.freeze({ from, to, artifact })));

const WORKFLOWS = Object.freeze([
  Object.freeze({
    id: 'guardian_companion',
    title: 'Guardian companion mission',
    description: 'Run the existing survival patrol, escort the already-selected player, then return to the marked home.',
    taskIds: Object.freeze(['survival_patrol', 'escort_selected_player', 'return_home'])
  }),
  Object.freeze({
    id: 'scout_and_return',
    title: 'Safe scout and return',
    description: 'Explore verified terrain within the existing movement budget, then return to the marked home.',
    taskIds: Object.freeze(['safe_exploration', 'return_home'])
  }),
  Object.freeze({
    id: 'collect_and_return',
    title: 'Retrieve resource and return',
    description: 'Retrieve an already-observed selected drop, require the authoritative inventory delta, then return home.',
    taskIds: Object.freeze(['retrieve_selected_drop', 'return_home'])
  }),
  Object.freeze({
    id: 'escort_and_return',
    title: 'Player escort and return',
    description: 'Escort the already-selected visible player, then return to the marked home.',
    taskIds: Object.freeze(['escort_selected_player', 'return_home'])
  })
]);

const TASK_BY_ID = new Map(COMPOSITE_SKILLS.map(task => [task.id, task]));
const WORKFLOW_BY_ID = new Map(WORKFLOWS.map(workflow => [workflow.id, workflow]));
const activeWorkflows = new WeakMap();

function workflowSnapshotFor(state) {
  if (!state) return { status: 'idle', workflowId: null, stageIndex: 0, stageCount: 0, verifiedStages: [] };
  const workflow = WORKFLOW_BY_ID.get(state.workflowId);
  return {
    status: state.status,
    workflowId: state.workflowId,
    title: workflow?.title ?? state.workflowId,
    stageIndex: state.stageIndex,
    stageCount: workflow?.taskIds.length ?? 0,
    currentTaskId: workflow?.taskIds[state.stageIndex] ?? null,
    verifiedStages: state.verifiedStages.map(item => ({ ...item })),
    reason: state.reason,
    startedAt: state.startedAt,
    updatedAt: state.updatedAt
  };
}

function evaluateBedrockSkillWorkflow(world, manifest, workflowId, engine = null) {
  const workflow = WORKFLOW_BY_ID.get(workflowId);
  if (!workflow) return { status: 'blocked', reason: 'unknown_skill_workflow', canStart: false };
  if (!world || world.closed || !manifest?.worldReady)
    return { status: 'blocked', reason: 'authenticated_bedrock_world_required', canStart: false };
  if (engine?.autopilotEnabled)
    return { status: 'blocked', reason: 'learning_autopilot_owns_task_selection', canStart: false };
  if (engine?.activeRun || world.gameplayAgent?.snapshot?.()?.active)
    return { status: 'blocked', reason: 'gameplay_agent_busy', canStart: false };

  const stages = workflow.taskIds.map(taskId => {
    const task = TASK_BY_ID.get(taskId);
    if (!task) return { taskId, status: 'blocked', reason: 'workflow_task_not_registered' };
    const reason = taskPreflight(world, manifest, task);
    return { taskId, status: reason ? 'blocked' : 'ready', reason };
  });
  const blocker = stages.find(stage => stage.status !== 'ready');
  if (blocker) {
    return {
      status: 'blocked',
      reason: blocker.reason,
      blockedStage: blocker.taskId,
      stages,
      canStart: false
    };
  }
  return {
    status: 'ready',
    reason: 'all_workflow_stages_passed_bedrock_preflight',
    stages,
    stageCount: stages.length,
    canStart: true,
    confirmationRequired: true
  };
}

function startBedrockSkillWorkflow(world, manifest, engine, workflowId, options = {}) {
  if (options.confirmed !== true)
    return { status: 'rejected', reason: 'confirmation_required' };
  if (!world || typeof world !== 'object' || !engine ||
      typeof engine.start !== 'function' || typeof engine.buildPlan !== 'function')
    return { status: 'rejected', reason: 'bedrock_learning_engine_unavailable' };
  const existing = activeWorkflows.get(world);
  if (existing?.status === 'running')
    return { status: 'rejected', reason: 'skill_workflow_already_active' };

  const evaluation = evaluateBedrockSkillWorkflow(world, manifest, workflowId, engine);
  if (!evaluation.canStart)
    return { status: 'rejected', reason: evaluation.reason, blockedStage: evaluation.blockedStage, stages: evaluation.stages };

  const workflow = WORKFLOW_BY_ID.get(workflowId);
  const firstTaskId = workflow.taskIds[0];
  const plan = engine.buildPlan(world, manifest, firstTaskId);
  if (plan?.status !== 'ready')
    return { status: 'rejected', reason: plan?.reason ?? 'workflow_first_stage_preflight_failed', blockedStage: firstTaskId };

  const started = engine.start(world, manifest, firstTaskId, { confirmed: true, owner: 'workflow' });
  if (started?.status !== 'accepted')
    return started ?? { status: 'rejected', reason: 'workflow_first_stage_start_failed' };

  const state = {
    workflowId,
    status: 'running',
    stageIndex: 0,
    startedAt: typeof world.clock === 'function' ? world.clock() : Date.now(),
    updatedAt: typeof world.clock === 'function' ? world.clock() : Date.now(),
    reason: 'workflow_started',
    verifiedStages: [],
    seenRuns: new Set(Array.isArray(engine.recentRuns) ? engine.recentRuns : [])
  };
  activeWorkflows.set(world, state);
  return {
    status: 'accepted',
    reason: 'bedrock_skill_workflow_started',
    workflowId,
    taskId: firstTaskId,
    stageCount: workflow.taskIds.length,
    plan,
    confirmationRequired: true
  };
}

function tickBedrockSkillWorkflow(world, manifest, engine) {
  const state = world && activeWorkflows.get(world);
  if (!state || state.status !== 'running') return workflowSnapshotFor(state);
  const workflow = WORKFLOW_BY_ID.get(state.workflowId);
  if (!workflow || !engine) {
    state.status = 'blocked';
    state.reason = 'workflow_runtime_unavailable';
    return workflowSnapshotFor(state);
  }
  if (world.closed) {
    state.status = 'interrupted';
    state.reason = 'session_closed';
    state.updatedAt = typeof world.clock === 'function' ? world.clock() : Date.now();
    return workflowSnapshotFor(state);
  }

  const expectedTaskId = workflow.taskIds[state.stageIndex];
  if (engine.activeRun) {
    if (engine.activeRun.taskId !== expectedTaskId) {
      state.status = 'blocked';
      state.reason = 'workflow_lost_single_task_ownership';
      state.updatedAt = typeof world.clock === 'function' ? world.clock() : Date.now();
    }
    return workflowSnapshotFor(state);
  }
  if (world.gameplayAgent?.snapshot?.()?.active) return workflowSnapshotFor(state);

  const recentRuns = Array.isArray(engine.recentRuns) ? engine.recentRuns : [];
  const result = recentRuns.find(run => run && !state.seenRuns.has(run) && run.taskId === expectedTaskId);
  if (!result) {
    state.status = 'blocked';
    state.reason = 'workflow_stage_result_not_observed';
    state.updatedAt = typeof world.clock === 'function' ? world.clock() : Date.now();
    return workflowSnapshotFor(state);
  }
  state.seenRuns.add(result);
  state.updatedAt = typeof world.clock === 'function' ? world.clock() : Date.now();
  if (result.outcome !== 'verified') {
    state.status = result.outcome === 'interrupted' ? 'interrupted' : 'failed';
    state.reason = result.reason ?? 'workflow_stage_not_verified';
    return workflowSnapshotFor(state);
  }

  state.verifiedStages.push({
    taskId: expectedTaskId,
    reason: result.reason ?? 'server_verified',
    verifiedSteps: Number.isSafeInteger(result.verifiedSteps) ? result.verifiedSteps : 0
  });
  if (state.stageIndex + 1 >= workflow.taskIds.length) {
    state.status = 'completed';
    state.reason = 'all_workflow_stages_server_verified';
    return workflowSnapshotFor(state);
  }

  const nextIndex = state.stageIndex + 1;
  const nextTaskId = workflow.taskIds[nextIndex];
  const nextPlan = engine.buildPlan(world, manifest, nextTaskId);
  if (nextPlan?.status !== 'ready') {
    state.status = 'blocked';
    state.reason = nextPlan?.reason ?? 'workflow_next_stage_preflight_failed';
    return workflowSnapshotFor(state);
  }
  const started = engine.start(world, manifest, nextTaskId, { confirmed: true, owner: 'workflow' });
  if (started?.status !== 'accepted') {
    state.status = 'blocked';
    state.reason = started?.reason ?? 'workflow_next_stage_start_failed';
    return workflowSnapshotFor(state);
  }
  state.stageIndex = nextIndex;
  state.seenRuns = new Set(Array.isArray(engine.recentRuns) ? engine.recentRuns : []);
  state.reason = 'next_workflow_stage_started';
  return workflowSnapshotFor(state);
}

function skillWorkflowSnapshot(world) {
  return workflowSnapshotFor(world && activeWorkflows.get(world));
}

function buildBedrockSkillEcosystem(world, manifest, engine = null) {
  const nodeIds = new Set(SKILLS.map(skill => skill.id));
  const edges = EDGES.filter(edge => nodeIds.has(edge.from) && nodeIds.has(edge.to))
    .map(edge => ({ ...edge }));
  const adjacency = new Map(SKILLS.map(skill => [skill.id, new Set()]));
  const incoming = new Map(SKILLS.map(skill => [skill.id, 0]));
  const outgoing = new Map(SKILLS.map(skill => [skill.id, 0]));
  for (const edge of edges) {
    adjacency.get(edge.from).add(edge.to);
    outgoing.set(edge.from, outgoing.get(edge.from) + 1);
    incoming.set(edge.to, incoming.get(edge.to) + 1);
  }
  const visited = new Set();
  const queue = nodeIds.has('world_inspection') ? ['world_inspection'] : [];
  while (queue.length) {
    const current = queue.shift();
    if (visited.has(current)) continue;
    visited.add(current);
    for (const neighbour of adjacency.get(current) ?? []) {
      if (!visited.has(neighbour)) queue.push(neighbour);
    }
  }
  const nodes = SKILLS.map(skill => {
    const progression = getSkillProgression(skill.id);
    return {
      id: skill.id,
      title: skill.title,
      family: skill.family,
      level: progression?.level ?? (skill.level ?? 2),
      connected: (incoming.get(skill.id) + outgoing.get(skill.id)) > 0,
      reachableFromWorldInspection: visited.has(skill.id),
      inputs: [...(incoming.get(skill.id) > 0 ? edges.filter(edge => edge.to === skill.id).map(edge => edge.artifact) : [])],
      outputs: [...(outgoing.get(skill.id) > 0 ? edges.filter(edge => edge.from === skill.id).map(edge => edge.artifact) : [])]
    };
  });
  const workflows = WORKFLOWS.map(workflow => ({
    id: workflow.id,
    title: workflow.title,
    description: workflow.description,
    taskIds: [...workflow.taskIds],
    status: evaluateBedrockSkillWorkflow(world, manifest, workflow.id, engine).status
  }));
  return {
    version: VERSION,
    edition: 'minecraft_bedrock',
    architecture: 'shared_observation_artifacts_and_verified_workflow_handoffs',
    nodeCount: nodes.length,
    edgeCount: edges.length,
    connected: nodes.every(node => node.connected && node.reachableFromWorldInspection),
    disconnectedSkillIds: nodes.filter(node => !node.connected || !node.reachableFromWorldInspection).map(node => node.id),
    nodes,
    edges,
    workflows,
    activeWorkflow: skillWorkflowSnapshot(world),
    policy: {
      oneGameplayMovementOwner: true,
      workflowsReuseExistingBedrockTasks: true,
      requireFreshServerEvidenceBetweenStages: true,
      advanceOnlyAfterVerifiedStage: true,
      unknownTerrainRemainsUnsafe: true,
      readOnlySkillsNeverWriteGameplay: true,
      unsupportedExecutorsRemainBlocked: true,
      arbitraryCodeExecution: false
    }
  };
}

module.exports = {
  VERSION,
  EDGES,
  WORKFLOWS,
  evaluateBedrockSkillWorkflow,
  startBedrockSkillWorkflow,
  tickBedrockSkillWorkflow,
  skillWorkflowSnapshot,
  buildBedrockSkillEcosystem
};
