'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { SKILLS } = require('./bedrock-skill-progression.cjs');
const { COMPOSITE_SKILLS, taskPreflight } = require('./bedrock-open-world-skills.cjs');
const {
  WORKFLOWS, CAPABILITY_SOLUTIONS, buildBedrockSkillEcosystem,
  evaluateBedrockSkillWorkflow, startBedrockSkillWorkflow,
  tickBedrockSkillWorkflow, skillWorkflowSnapshot
} = require('./bedrock-skill-ecosystem.cjs');

function fixture() {
  let now = 1000;
  const world = {
    closed: false,
    clock: () => now,
    gameplayWorld: () => ({ safetyHold: false }),
    gameplayAgent: { snapshot: () => ({ active: false }), start: () => ({ status: 'accepted' }), stop: () => ({ status: 'ok' }) },
    lifeSenses: {},
    intelligence: {},
    layerTwo: { snapshot: () => ({ homeKnown: true, preview: { goal: 'follow' } }) },
    layerThree: {
      snapshot: () => ({ inventoryKnown: true, nearbyItemNames: ['minecraft:oak_log'] }),
      preview: () => ({ status: 'ready' })
    }
  };
  const manifest = {
    worldReady: true,
    localNavigationReady: true,
    skills: [
      { name: 'explore', state: 'experimental' },
      { name: 'follow_player', state: 'experimental' },
      { name: 'return_home', state: 'experimental' },
      { name: 'collect_observed_drops', state: 'experimental' }
    ]
  };
  const engine = {
    activeRun: null,
    autopilotEnabled: false,
    recentRuns: [],
    buildPlan(candidateWorld, candidateManifest, taskId) {
      const task = COMPOSITE_SKILLS.find(item => item.id === taskId);
      if (!task) return { status: 'rejected', reason: 'learning_task_not_builtin' };
      const reason = taskPreflight(candidateWorld, candidateManifest, task);
      return reason ? { status: 'rejected', reason } : { status: 'ready', taskId };
    },
    start(_world, _manifest, taskId, options) {
      if (this.activeRun) return { status: 'rejected', reason: 'learning_task_already_active' };
      if (options?.confirmed !== true) return { status: 'rejected', reason: 'confirmation_required' };
      this.activeRun = { taskId };
      return { status: 'accepted', taskId };
    },
    finish(outcome = 'verified', reason = 'gameplay_run_budget_exhausted', verifiedSteps = 3) {
      if (!this.activeRun) throw new Error('No active task to finish');
      const taskId = this.activeRun.taskId;
      this.activeRun = null;
      this.recentRuns.push({ taskId, outcome, reason, verifiedSteps, at: now++ });
    }
  };
  return { world, manifest, engine };
}

test('the dependency graph connects every progression skill to the shared world snapshot', () => {
  const graph = buildBedrockSkillEcosystem(null, { worldReady: false });
  assert.equal(graph.nodeCount, SKILLS.length);
  assert.equal(graph.connected, true);
  assert.deepEqual(graph.disconnectedSkillIds, []);
  assert.ok(graph.edgeCount >= graph.nodeCount);
  assert.ok(graph.nodes.every(node => node.connected && node.reachableFromWorldInspection));
  assert.ok(graph.edges.some(edge => edge.from === 'recipe_knowledge' && edge.to === 'single_recipe_crafting'));
  assert.ok(graph.edges.some(edge => edge.from === 'wood_gathering' && edge.to === 'inventory_observation'));
  assert.ok(graph.edges.some(edge => edge.from === 'stone_gathering' && edge.to === 'inventory_observation'));
  assert.ok(graph.nodes.some(node => node.id === 'resource_progression'));
  assert.ok(graph.edges.some(edge => edge.from === 'inventory_observation' && edge.to === 'resource_progression'));
  assert.ok(graph.edges.some(edge => edge.from === 'resource_progression' && edge.to === 'stone_gathering'));
  assert.ok(graph.edges.some(edge => edge.from === 'world_inspection' && edge.to === 'container_open'));
  assert.ok(graph.edges.some(edge => edge.from === 'container_open' && edge.to === 'container_transfer'));
  assert.ok(graph.edges.some(edge => edge.from === 'container_transfer' && edge.to === 'inventory_observation'));
  assert.ok(graph.crossDomainEdgeCount >= 35,
    'the ecosystem should connect observation, movement, survival, inventory and gameplay families');
  assert.equal(graph.capabilityGapCount, CAPABILITY_SOLUTIONS.length);
  assert.equal(graph.coordination.version,'minepilot.bedrock-skill-coordinator.v1');
  assert.equal(graph.policy.sharedVersionedBlackboard,true);
  assert.equal(graph.policy.priorityActionLeases,true);
  assert.ok(graph.capabilityGapCount >= 18);
  assert.ok(graph.blockedCapabilityCount > 0,
    'missing Bedrock executors must remain visible as blocked capabilities');
  assert.ok(graph.nodes.every(node => node.crossDomainConnectionCount > 0),
    'every registered skill should participate in at least one cross-domain dependency');
  const ids = new Set(graph.nodes.map(node => node.id));
  const solutionIds = new Set(CAPABILITY_SOLUTIONS.map(solution => solution.id));
  for (const solution of graph.capabilitySolutions) {
    assert.ok(solution.title && solution.currentLimit && solution.solution);
    assert.ok(solution.acceptanceEvidence.length >= 2);
    assert.ok(solution.linkedSkillIds.length > 0);
    for (const dependency of solution.dependsOn)
      assert.ok(ids.has(dependency) || solutionIds.has(dependency),
        `unknown capability dependency ${dependency} in ${solution.id}`);
  }
  for (const edge of graph.edges) {
    assert.ok(ids.has(edge.from), `missing dependency source ${edge.from}`);
    assert.ok(ids.has(edge.to), `missing dependency target ${edge.to}`);
    assert.ok(edge.artifact);
  }
});

test('crafting-table recipe capability reflects the newly wired but unverified setup path', () => {
  const capability = CAPABILITY_SOLUTIONS.find(item => item.id === 'crafting_table_recipes');
  assert.equal(capability.status, 'partial');
  assert.ok(capability.dependsOn.includes('crafting_table_setup'));
  assert.match(capability.currentLimit, /not been validated in a live Android Bedrock world/);
});

test('the mission catalogue composes existing Bedrock tasks without inventing executors', () => {
  assert.deepEqual(WORKFLOWS.map(item => item.id), [
    'guardian_companion', 'scout_and_return', 'collect_and_return', 'escort_and_return'
  ]);
  for (const workflow of WORKFLOWS) {
    assert.ok(workflow.taskIds.length >= 2);
    for (const taskId of workflow.taskIds)
      assert.ok(COMPOSITE_SKILLS.some(task => task.id === taskId), taskId);
  }
});

test('a scout mission advances only after a server-verified exploration stage', () => {
  const { world, manifest, engine } = fixture();
  assert.equal(startBedrockSkillWorkflow(world, manifest, engine, 'scout_and_return', {}).reason,
    'confirmation_required');
  const started = startBedrockSkillWorkflow(world, manifest, engine, 'scout_and_return', { confirmed: true });
  assert.equal(started.status, 'accepted');
  assert.equal(started.taskId, 'safe_exploration');
  assert.equal(engine.activeRun.taskId, 'safe_exploration');
  assert.equal(skillWorkflowSnapshot(world).status, 'running');
  assert.ok(world.skillCoordinator.events.some(event=>event.type==='workflow.started'));

  // Merely observing no active task is not success; there must be a new run record.
  engine.activeRun = null;
  assert.equal(tickBedrockSkillWorkflow(world, manifest, engine).reason,
    'workflow_stage_result_not_observed');

  // Restart with a clean runtime to test the real verified hand-off path.
  const next = fixture();
  startBedrockSkillWorkflow(next.world, next.manifest, next.engine, 'scout_and_return', { confirmed: true });
  next.engine.finish('verified', 'gameplay_run_budget_exhausted', 3);
  const homeStage = tickBedrockSkillWorkflow(next.world, next.manifest, next.engine);
  assert.equal(homeStage.status, 'running');
  assert.equal(homeStage.stageIndex, 1);
  assert.equal(next.world.skillCoordinator.snapshot().outcomes.safe_exploration.verified,1);
  assert.ok(next.world.skillCoordinator.events.some(event=>event.type==='workflow.stage_verified'));
  assert.equal(next.engine.activeRun.taskId, 'return_home');

  next.engine.finish('verified', 'target_reached', 1);
  const complete = tickBedrockSkillWorkflow(next.world, next.manifest, next.engine);
  assert.equal(complete.status, 'completed');
  assert.equal(complete.reason, 'all_workflow_stages_server_verified');
  assert.deepEqual(complete.verifiedStages.map(item => item.taskId), ['safe_exploration', 'return_home']);
});

test('workflow preflight rejects missing selected targets or a marked home', () => {
  const { world, manifest, engine } = fixture();
  world.layerTwo.snapshot = () => ({ homeKnown: false, preview: { goal: 'follow' } });
  const result = evaluateBedrockSkillWorkflow(world, manifest, 'scout_and_return', engine);
  assert.equal(result.canStart, false);
  assert.equal(result.reason, 'mark_home_first');
  assert.equal(result.blockedStage, 'return_home');

  world.layerTwo.snapshot = () => ({ homeKnown: true, preview: { goal: 'idle' } });
  const follow = evaluateBedrockSkillWorkflow(world, manifest, 'escort_and_return', engine);
  assert.equal(follow.canStart, false);
  assert.equal(follow.reason, 'select_follow_player_first');
  assert.equal(follow.blockedStage, 'escort_selected_player');
});

test('a failed or interrupted stage never launches the next mission stage', () => {
  const { world, manifest, engine } = fixture();
  startBedrockSkillWorkflow(world, manifest, engine, 'scout_and_return', { confirmed: true });
  engine.finish('failed', 'server_movement_not_confirmed', 0);
  const state = tickBedrockSkillWorkflow(world, manifest, engine);
  assert.equal(state.status, 'failed');
  assert.equal(state.reason, 'server_movement_not_confirmed');
  assert.equal(engine.activeRun, null);
});

test('workflow cannot take control from the existing autopilot or another gameplay task', () => {
  const { world, manifest, engine } = fixture();
  engine.autopilotEnabled = true;
  assert.equal(evaluateBedrockSkillWorkflow(world, manifest, 'scout_and_return', engine).reason,
    'learning_autopilot_owns_task_selection');
  engine.autopilotEnabled = false;
  engine.activeRun = { taskId: 'survival_patrol' };
  assert.equal(evaluateBedrockSkillWorkflow(world, manifest, 'scout_and_return', engine).reason,
    'gameplay_agent_busy');
  engine.activeRun = null;
  world.gameplayAgent.snapshot = () => ({ active: true });
  assert.equal(evaluateBedrockSkillWorkflow(world, manifest, 'scout_and_return', engine).reason,
    'gameplay_agent_busy');
});
