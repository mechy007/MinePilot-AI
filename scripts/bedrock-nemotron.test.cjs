'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  BedrockNemotronClient, DEFAULT_ENDPOINT, DEFAULT_MODEL, parseDecision
} = require('./bedrock-nemotron-client.cjs');
const {
  BedrockNemotronStrategicPlanner, validatePlan
} = require('./bedrock-nemotron-strategic-planner.cjs');

const goodDecision = { intent: 'survive', reason: 'A hostile is nearby; use the safe survival policy.', confidence: 0.91 };
const observation = {
  game: 'Minecraft Bedrock',
  spawned: true,
  dimension: 0,
  position: { x: 8, y: 64, z: 16 },
  positionFresh: true,
  health: 20,
  hunger: 16,
  hostileCount: 1,
  terrainReady: true,
  safetyHold: false,
  selectedFollow: false,
  homeKnown: false,
  selectedGather: false,
  agent: { active: false, goal: 'none', phase: 'idle' }
};

test('Nemotron client uses the official NVIDIA endpoint and fixed model', async () => {
  let captured;
  const client = new BedrockNemotronClient({
    apiKey: 'nvidia-test-key-abcdefghijkl',
    fetchImpl: async (url, options) => {
      captured = { url, options };
      return { ok: true, status: 200, json: async () => ({
        choices: [{ message: { content: JSON.stringify(goodDecision) } }]
      }) };
    }
  });
  const result = await client.requestPlan(observation);
  assert.equal(result.status, 'ok');
  assert.equal(captured.url, DEFAULT_ENDPOINT);
  assert.equal(captured.options.headers.Authorization, 'Bearer nvidia-test-key-abcdefghijkl');
  const body = JSON.parse(captured.options.body);
  assert.equal(body.model, DEFAULT_MODEL);
  assert.equal(body.stream, false);
  assert.equal(body.max_tokens, 256);
  assert.equal(body.reasoning_effort, 'none');
  assert.equal(body.messages[1].content.includes('nvidia-test-key'), false);
});

test('missing API key never invokes the network', async () => {
  let called = false;
  const client = new BedrockNemotronClient({ apiKey: null, fetchImpl: async () => { called = true; } });
  const result = await client.requestPlan(observation);
  assert.equal(result.status, 'unavailable');
  assert.equal(called, false);
});

test('HTTP 401 is surfaced safely and activates a cooldown', async () => {
  let now = 1000;
  const client = new BedrockNemotronClient({
    apiKey: 'nvidia-test-key-abcdefghijkl',
    clock: () => now,
    fetchImpl: async () => ({ ok: false, status: 401, headers: { get: () => null } })
  });
  const result = await client.requestPlan(observation);
  assert.equal(result.reason, 'nvidia_auth_rejected');
  const blocked = await client.requestPlan(observation);
  assert.equal(blocked.status, 'cooldown');
  assert.equal(client.status().lastError, 'nvidia_auth_rejected');
  now += result.retryAfterMs + 1;
});

test('malformed model content is rejected rather than executed', async () => {
  const client = new BedrockNemotronClient({
    apiKey: 'nvidia-test-key-abcdefghijkl',
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({
      choices: [{ message: { content: '{"intent":"launch_script"}' } }]
    }) })
  });
  const result = await client.requestPlan(observation);
  assert.equal(result.status, 'ok');
  assert.equal(validatePlan(result.decision), null);
});

test('decision schema permits only bounded, known strategic intents', () => {
  assert.deepEqual(validatePlan(goodDecision), goodDecision);
  assert.equal(validatePlan({ ...goodDecision, command: 'raw_packet' }), null);
  assert.equal(validatePlan({ ...goodDecision, intent: 'attack' }), null);
  assert.equal(validatePlan({ ...goodDecision, confidence: 1.1 }), null);
  assert.equal(validatePlan({ ...goodDecision, reason: 'x'.repeat(181) }), null);
});

test('planner fingerprint includes verified Voyager skill memory', () => {
  const { fingerprint } = require('./bedrock-nemotron-strategic-planner.cjs');
  const before = fingerprint({ ...observation, skillMemory: {
    learnedTasks: ['safe_exploration'], learnedTaskCount: 1, totalServerVerifiedSteps: 3,
    recentRuns: [{ taskId: 'safe_exploration', outcome: 'verified', verifiedSteps: 3 }]
  } });
  const after = fingerprint({ ...observation, skillMemory: {
    learnedTasks: ['safe_exploration', 'survival_patrol'], learnedTaskCount: 2,
    totalServerVerifiedSteps: 6,
    recentRuns: [{ taskId: 'survival_patrol', outcome: 'failed', verifiedSteps: 0 }]
  } });
  assert.notEqual(before, after);
});

test('planner is opt-in and rejects activation without a configured NVIDIA client', () => {
  const planner = new BedrockNemotronStrategicPlanner({
    client: new BedrockNemotronClient({ apiKey: null })
  });
  assert.equal(planner.snapshot().enabled, false);
  assert.equal(planner.setEnabled(true).status, 'blocked');
  assert.equal(planner.consider(observation).status, 'ignored');
});

test('planner schedules only meaningful events and applies validated decisions', async () => {
  let now = 50000;
  let requests = 0;
  const executions = [];
  const client = {
    configured: true,
    status: () => ({ configured: true, state: 'ready', model: DEFAULT_MODEL }),
    requestPlan: async () => {
      requests++;
      return { status: 'ok', decision: goodDecision };
    }
  };
  const planner = new BedrockNemotronStrategicPlanner({
    client, clock: () => now,
    onDecision: async plan => {
      executions.push(plan.intent);
      return { status: 'recommendation_only', reason: 'unit_test' };
    },
    maxCallsPerHour: 2
  });
  assert.equal(planner.setEnabled(true).status, 'accepted');
  assert.equal(planner.consider(observation).status, 'scheduled');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests, 1);
  assert.deepEqual(executions, ['survive']);
  assert.equal(planner.snapshot().lastDecision.intent, 'survive');
  assert.equal(planner.consider(observation).reason, 'no_meaningful_world_change');
  now += 20001;
  assert.equal(planner.consider({ ...observation, hostileCount: 2 }).status, 'scheduled');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests, 2);
  now += 20001;
  assert.equal(planner.consider({ ...observation, hostileCount: 3 }).reason, 'local_hourly_request_budget');
});

test('disabling the planner invalidates an in-flight decision callback', async () => {
  let release;
  let applied = 0;
  const client = {
    configured: true,
    status: () => ({ configured: true, state: 'ready', model: DEFAULT_MODEL }),
    requestPlan: () => new Promise(resolve => { release = resolve; })
  };
  const planner = new BedrockNemotronStrategicPlanner({
    client, clock: () => 70000, onDecision: async () => { applied++; }
  });
  planner.setEnabled(true);
  planner.consider(observation);
  planner.setEnabled(false);
  release({ status: 'ok', decision: goodDecision });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(applied, 0);
  assert.equal(planner.snapshot().enabled, false);
});

test('bridge refuses Nemotron movement while manual input owns the controls', async () => {
  const { BedrockGameplayBridge } = require('./bedrock-gameplay-bridge.cjs');
  const bridge = Object.create(BedrockGameplayBridge.prototype);
  let starts = 0;
  bridge.closed = false;
  bridge.spawned = true;
  bridge.manualInputState = { active: true };
  bridge.movement = { snapshot: () => ({ active: true, manualOverrideActive: true }) };
  bridge.respawnRecovery = { state: 'alive' };
  bridge.nemotronPlanner = { snapshot: () => ({ enabled: true }) };
  bridge.gameplayWorld = () => ({ safetyHold: false });
  bridge.gameplayAgent = {
    snapshot: () => ({ active: false }),
    start: () => { starts++; return { status: 'accepted', reason: 'test' }; }
  };
  bridge.autonomy = { snapshot: () => ({ active: false }) };
  bridge.layerTwo = { preview: () => ({ goal: 'follow' }) };
  bridge.layerThree = { preview: () => ({ itemName: 'iron_ingot' }) };
  const result = await bridge.applyNemotronDecision({
    intent: 'explore', reason: 'test', confidence: 0.9
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'manual_control_has_priority');
  assert.equal(starts, 0);
});

test('bridge refuses all Nemotron actions during a Bedrock safety hold', async () => {
  const { BedrockGameplayBridge } = require('./bedrock-gameplay-bridge.cjs');
  const bridge = Object.create(BedrockGameplayBridge.prototype);
  let starts = 0;
  bridge.closed = false;
  bridge.spawned = true;
  bridge.manualInputState = { active: false };
  bridge.movement = { snapshot: () => ({ active: false, manualOverrideActive: false }) };
  bridge.respawnRecovery = { state: 'alive' };
  bridge.nemotronPlanner = { snapshot: () => ({ enabled: true }) };
  bridge.gameplayWorld = () => ({ safetyHold: true });
  bridge.gameplayAgent = {
    snapshot: () => ({ active: false }),
    start: () => { starts++; return { status: 'accepted', reason: 'test' }; }
  };
  bridge.autonomy = { snapshot: () => ({ active: false }) };
  const result = await bridge.applyNemotronDecision({
    intent: 'explore', reason: 'test', confidence: 0.9
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'bedrock_safety_gate_active');
  assert.equal(starts, 0);
});

test('bridge only starts explore through the existing Bedrock gameplay agent', async () => {
  const { BedrockGameplayBridge } = require('./bedrock-gameplay-bridge.cjs');
  const bridge = Object.create(BedrockGameplayBridge.prototype);
  let received;
  bridge.closed = false;
  bridge.spawned = true;
  bridge.manualInputState = { active: false };
  bridge.movement = { snapshot: () => ({ active: false, manualOverrideActive: false }) };
  bridge.respawnRecovery = { state: 'alive' };
  bridge.nemotronPlanner = { snapshot: () => ({ enabled: true }) };
  bridge.gameplayWorld = () => ({ safetyHold: false });
  bridge.gameplayAgent = {
    snapshot: () => ({ active: false }),
    start: (_world, options) => { received = options; return { status: 'accepted', reason: 'agent_started' }; }
  };
  bridge.autonomy = { snapshot: () => ({ active: false }) };
  const result = await bridge.applyNemotronDecision({
    intent: 'explore', reason: 'bounded test plan', confidence: 0.9
  });
  assert.equal(result.status, 'accepted');
  assert.deepEqual(received, { confirmed: true, goal: 'explore' });
  assert.equal(result.serverVerified, false);
  assert.equal(result.dispatchAccepted, true);
  assert.equal(bridge.nemotronStartedAgent, true);
});

test('bridge refuses follow unless MinePilot already has a selected follow target', async () => {
  const { BedrockGameplayBridge } = require('./bedrock-gameplay-bridge.cjs');
  const bridge = Object.create(BedrockGameplayBridge.prototype);
  let starts = 0;
  bridge.closed = false;
  bridge.spawned = true;
  bridge.manualInputState = { active: false };
  bridge.movement = { snapshot: () => ({ active: false, manualOverrideActive: false }) };
  bridge.respawnRecovery = { state: 'alive' };
  bridge.nemotronPlanner = { snapshot: () => ({ enabled: true }) };
  bridge.gameplayWorld = () => ({ safetyHold: false });
  bridge.gameplayAgent = {
    snapshot: () => ({ active: false }),
    start: () => { starts++; return { status: 'accepted' }; }
  };
  bridge.autonomy = { snapshot: () => ({ active: false }) };
  bridge.layerTwo = { preview: () => ({ status: 'idle', goal: null }) };
  const result = await bridge.applyNemotronDecision({
    intent: 'follow', reason: 'target safety check', confidence: 0.9
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'follow_target_must_be_selected_in_minepilot');
  assert.equal(starts, 0);
});

test('Nemotron delegates survival and exploration to the unified mission coordinator', async () => {
  const { BedrockGameplayBridge } = require('./bedrock-gameplay-bridge.cjs');
  for (const [intent, missionId] of [['survive', 'survival_patrol'], ['explore', 'safe_exploration']]) {
    const bridge = Object.create(BedrockGameplayBridge.prototype);
    let started = null;
    bridge.closed = false;
    bridge.spawned = true;
    bridge.manualInputState = { active: false };
    bridge.movement = { snapshot: () => ({ active: false, manualOverrideActive: false }) };
    bridge.respawnRecovery = { state: 'alive' };
    bridge.nemotronPlanner = { snapshot: () => ({ enabled: true }) };
    bridge.gameplayWorld = () => ({ safetyHold: false });
    bridge.gameplayAgent = { snapshot: () => ({ active: false }) };
    bridge.autonomy = { snapshot: () => ({ active: false }) };
    bridge.layerTwo = { snapshot: () => ({ preview: { goal: null } }) };
    bridge.missionCoordinator = {
      snapshot: () => ({ active: null }),
      start: (_world, id, options) => {
        started = { id, options };
        return { status: 'accepted', accepted: true, reason: 'mission_queued', serverVerified: false };
      }
    };
    const result = await bridge.applyNemotronDecision({ intent, confidence: 0.9, reason: 'test' });
    assert.equal(result.status, 'accepted');
    assert.equal(started.id, missionId);
    assert.equal(started.options.confirmed, true);
    assert.deepEqual(bridge.nemotronStartedMission, { missionId, generation: null });
    assert.equal(bridge.nemotronStartedAgent, false);
  }
});

test('Nemotron follow requires exact visible selected Guardian target and delegates ownership', async () => {
  const { BedrockGameplayBridge } = require('./bedrock-gameplay-bridge.cjs');
  const bridge = Object.create(BedrockGameplayBridge.prototype);
  let started = null;
  bridge.closed = false;
  bridge.spawned = true;
  bridge.manualInputState = { active: false };
  bridge.movement = { snapshot: () => ({ active: false, manualOverrideActive: false }) };
  bridge.respawnRecovery = { state: 'alive' };
  bridge.nemotronPlanner = { snapshot: () => ({ enabled: true }) };
  bridge.gameplayWorld = () => ({ safetyHold: false });
  bridge.gameplayAgent = { snapshot: () => ({ active: false }) };
  bridge.autonomy = { snapshot: () => ({ active: false }) };
  bridge.layerTwo = {
    snapshot: () => ({ preview: { goal: 'follow' } }),
    preview: () => ({ goal: 'follow', targetName: 'FriendOne' }),
    knownPlayers: () => ['FriendOne']
  };
  bridge.missionCoordinator = {
    snapshot: () => ({ active: null }),
    start: (_world, id, options) => {
      started = { id, options };
      return { status: 'accepted', accepted: true, reason: 'guardian_started' };
    }
  };
  const result = await bridge.applyNemotronDecision({
    intent: 'follow', confidence: 0.9, reason: 'follow selected player'
  });
  assert.equal(result.status, 'accepted');
  assert.equal(started.id, 'guardian_escort');
  assert.equal(started.options.playerName, 'FriendOne');
  bridge.layerTwo.knownPlayers = () => [];
  bridge.missionCoordinator.snapshot = () => ({ active: null });
  const blocked = await bridge.applyNemotronDecision({
    intent: 'follow', confidence: 0.9, reason: 'visibility expired'
  });
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.reason, 'follow_target_must_be_selected_and_currently_visible_in_minepilot');
});

test('Nemotron Builder preview never starts construction and pause only stops its own mission', async () => {
  const { BedrockGameplayBridge } = require('./bedrock-gameplay-bridge.cjs');
  const bridge = Object.create(BedrockGameplayBridge.prototype);
  let starts = 0;
  let stops = 0;
  bridge.closed = false;
  bridge.spawned = true;
  bridge.manualInputState = { active: false };
  bridge.movement = { snapshot: () => ({ active: false, manualOverrideActive: false }) };
  bridge.respawnRecovery = { state: 'alive' };
  bridge.nemotronPlanner = { snapshot: () => ({ enabled: true }) };
  bridge.gameplayWorld = () => ({ safetyHold: false });
  bridge.gameplayAgent = { snapshot: () => ({ active: false }) };
  bridge.autonomy = { snapshot: () => ({ active: false }) };
  bridge.layerTwo = { snapshot: () => ({ preview: { goal: null } }) };
  bridge.missionCoordinator = {
    snapshot: () => ({ active: null }),
    preview: () => ({ status: 'ready', executable: true, dispatchAllowed: false,
      blueprint: 'shelter_perimeter_walls_3x3_two_high' }),
    start: () => { starts++; return { status: 'accepted', accepted: true }; },
    stop: (_world, reason) => { stops++; return { status: 'ok', reason, missionId: 'builder_shelter_walls' }; }
  };
  const preview = await bridge.applyNemotronDecision({
    intent: 'build_preview', confidence: 0.9, reason: 'consider shelter'
  });
  assert.equal(preview.status, 'recommendation_only');
  assert.equal(preview.dispatchAccepted, false);
  assert.equal(starts, 0);

  bridge.nemotronStartedMission = { missionId: 'builder_shelter_walls', generation: 7 };
  bridge.missionCoordinator.snapshot = () => ({
    active: { missionId: 'builder_shelter_walls', generation: 7, owner: 'builder' }
  });
  const paused = await bridge.applyNemotronDecision({
    intent: 'pause', confidence: 0.9, reason: 'stop my own mission'
  });
  assert.equal(paused.status, 'ok');
  assert.equal(stops, 1);
  assert.equal(bridge.nemotronStartedMission, null);
});

test('Nemotron delegates survival and exploration through the unified mission coordinator', async () => {
  const { BedrockGameplayBridge } = require('./bedrock-gameplay-bridge.cjs');
  for (const [intent, missionId] of [['survive', 'survival_patrol'], ['explore', 'safe_exploration']]) {
    const bridge = Object.create(BedrockGameplayBridge.prototype);
    let started = null;
    bridge.closed = false;
    bridge.spawned = true;
    bridge.manualInputState = { active: false };
    bridge.movement = { snapshot: () => ({ active: false, manualOverrideActive: false }) };
    bridge.respawnRecovery = { state: 'alive' };
    bridge.nemotronPlanner = { snapshot: () => ({ enabled: true }) };
    bridge.gameplayWorld = () => ({ safetyHold: false });
    bridge.gameplayAgent = { snapshot: () => ({ active: false }) };
    bridge.autonomy = { snapshot: () => ({ active: false }) };
    bridge.layerTwo = { snapshot: () => ({ preview: { goal: null } }) };
    bridge.missionCoordinator = {
      snapshot: () => ({ active: null }),
      start: (_world, id, options) => {
        started = { id, options };
        return { status: 'accepted', accepted: true, reason: 'mission_queued', serverVerified: false };
      }
    };
    const result = await bridge.applyNemotronDecision({ intent, confidence: 0.9, reason: 'test' });
    assert.equal(result.status, 'accepted');
    assert.equal(started.id, missionId);
    assert.equal(started.options.confirmed, true);
    assert.deepEqual(bridge.nemotronStartedMission, { missionId, generation: null });
    assert.equal(bridge.nemotronStartedAgent, false);
  }
});

test('Nemotron follow delegates to Guardian only for an exact visible selected target', async () => {
  const { BedrockGameplayBridge } = require('./bedrock-gameplay-bridge.cjs');
  const bridge = Object.create(BedrockGameplayBridge.prototype);
  let started = null;
  bridge.closed = false;
  bridge.spawned = true;
  bridge.manualInputState = { active: false };
  bridge.movement = { snapshot: () => ({ active: false, manualOverrideActive: false }) };
  bridge.respawnRecovery = { state: 'alive' };
  bridge.nemotronPlanner = { snapshot: () => ({ enabled: true }) };
  bridge.gameplayWorld = () => ({ safetyHold: false });
  bridge.gameplayAgent = { snapshot: () => ({ active: false }) };
  bridge.autonomy = { snapshot: () => ({ active: false }) };
  bridge.layerTwo = {
    snapshot: () => ({ preview: { goal: 'follow' } }),
    preview: () => ({ goal: 'follow', targetName: 'FriendOne' }),
    knownPlayers: () => ['FriendOne']
  };
  bridge.missionCoordinator = {
    snapshot: () => ({ active: null }),
    start: (_world, id, options) => {
      started = { id, options };
      return { status: 'accepted', accepted: true, reason: 'guardian_started' };
    }
  };
  const result = await bridge.applyNemotronDecision({
    intent: 'follow', confidence: 0.9, reason: 'follow selected player'
  });
  assert.equal(result.status, 'accepted');
  assert.equal(started.id, 'guardian_escort');
  assert.equal(started.options.playerName, 'FriendOne');

  bridge.layerTwo.knownPlayers = () => [];
  const blocked = await bridge.applyNemotronDecision({
    intent: 'follow', confidence: 0.9, reason: 'visibility expired'
  });
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.reason, 'follow_target_must_be_selected_and_currently_visible_in_minepilot');
});

test('Nemotron Builder preview never starts construction; pause stops only its own mission', async () => {
  const { BedrockGameplayBridge } = require('./bedrock-gameplay-bridge.cjs');
  const bridge = Object.create(BedrockGameplayBridge.prototype);
  let starts = 0;
  let stops = 0;
  bridge.closed = false;
  bridge.spawned = true;
  bridge.manualInputState = { active: false };
  bridge.movement = { snapshot: () => ({ active: false, manualOverrideActive: false }) };
  bridge.respawnRecovery = { state: 'alive' };
  bridge.nemotronPlanner = { snapshot: () => ({ enabled: true }) };
  bridge.gameplayWorld = () => ({ safetyHold: false });
  bridge.gameplayAgent = { snapshot: () => ({ active: false }) };
  bridge.autonomy = { snapshot: () => ({ active: false }) };
  bridge.layerTwo = { snapshot: () => ({ preview: { goal: null } }) };
  bridge.missionCoordinator = {
    snapshot: () => ({ active: null }),
    preview: () => ({ status: 'ready', dispatchAllowed: false,
      blueprint: 'shelter_perimeter_walls_3x3_two_high' }),
    start: () => { starts++; return { status: 'accepted', accepted: true }; },
    stop: (_world, reason) => { stops++; return { status: 'ok', reason, missionId: 'builder_shelter_walls' }; }
  };
  const preview = await bridge.applyNemotronDecision({
    intent: 'build_preview', confidence: 0.9, reason: 'consider shelter'
  });
  assert.equal(preview.status, 'recommendation_only');
  assert.equal(preview.dispatchAccepted, false);
  assert.equal(starts, 0);

  bridge.nemotronStartedMission = { missionId: 'builder_shelter_walls', generation: 7 };
  bridge.missionCoordinator.snapshot = () => ({
    active: { missionId: 'builder_shelter_walls', generation: 7, owner: 'builder' }
  });
  const paused = await bridge.applyNemotronDecision({
    intent: 'pause', confidence: 0.9, reason: 'stop my own mission'
  });
  assert.equal(paused.status, 'ok');
  assert.equal(stops, 1);
  assert.equal(bridge.nemotronStartedMission, null);
});

test('Nemotron cannot pause a replacement user mission with the same mission ID', async () => {
  const { BedrockGameplayBridge } = require('./bedrock-gameplay-bridge.cjs');
  const bridge = Object.create(BedrockGameplayBridge.prototype);
  let stopped = 0;
  bridge.closed = false;
  bridge.spawned = true;
  bridge.manualInputState = { active: false };
  bridge.movement = { snapshot: () => ({ active: false, manualOverrideActive: false }) };
  bridge.respawnRecovery = { state: 'alive' };
  bridge.nemotronPlanner = { snapshot: () => ({ enabled: true }) };
  bridge.gameplayWorld = () => ({ safetyHold: false });
  bridge.gameplayAgent = { snapshot: () => ({ active: false }) };
  bridge.missionCoordinator = {
    snapshot: () => ({ active: { missionId: 'survival_patrol', generation: 12, owner: 'gameplay_agent' } }),
    stop: () => { stopped++; return { status: 'ok' }; }
  };
  bridge.nemotronStartedMission = { missionId: 'survival_patrol', generation: 11 };
  const result = await bridge.applyNemotronDecision({
    intent: 'pause', confidence: 0.95, reason: 'older AI mission ended'
  });
  assert.equal(result.status, 'recommendation_only');
  assert.equal(result.reason, 'no_nemotron_owned_task_to_stop');
  assert.equal(stopped, 0);
});

test('response parser accepts a fenced JSON object but not arbitrary text', () => {
  const fence = String.fromCharCode(96).repeat(3);
  assert.deepEqual(parseDecision(fence + 'json\n' + JSON.stringify(goodDecision) + '\n' + fence), goodDecision);
  assert.equal(parseDecision('The answer is ' + JSON.stringify(goodDecision)), null);
});
