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

test('response parser accepts a fenced JSON object but not arbitrary text', () => {
  const fence = String.fromCharCode(96).repeat(3);
  assert.deepEqual(parseDecision(fence + 'json\n' + JSON.stringify(goodDecision) + '\n' + fence), goodDecision);
  assert.equal(parseDecision('The answer is ' + JSON.stringify(goodDecision)), null);
});
