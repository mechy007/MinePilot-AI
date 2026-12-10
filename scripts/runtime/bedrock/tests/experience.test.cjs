'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { ExperienceRecorder, SCHEMA } = require('../experience/recorder.cjs');
const { ExperienceLearner, analyzeExperienceEvents } = require('../experience/learner.cjs');

test('persistent experience recorder writes bounded JSONL and redacts unapproved fields', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'minepilot-experience-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let now = 1000;
  const recorder = new ExperienceRecorder({ rootDirectory: root, sessionId: 'session-test', clock: () => now });
  await recorder.ready;
  now++;
  const event = recorder.record('visual_observation', {
    sequence: 7, capturedAtMs: 1000, width: 960, height: 540,
    detections: [{ label: 'creeper', score: 0.99, trackId: 'v1',
      serverCorroborated: true, box: { left: 0.1, top: 0.2, right: 0.4, bottom: 0.9 } }],
    screenshot: 'must-not-be-recorded', chat: 'private text', xuid: '123456789', apiKey: 'secret'
  });
  assert.equal(event.schema, SCHEMA);
  assert.equal(event.data.detections[0].label, 'creeper');
  assert.equal(event.data.screenshot, undefined);
  assert.equal(event.data.chat, undefined);
  assert.equal(event.data.xuid, undefined);
  assert.equal(event.data.apiKey, undefined);
  await recorder.close();

  const session = path.join(root, 'sessions', 'session-test');
  const log = await fs.readFile(path.join(session, 'events-0001.jsonl'), 'utf8');
  assert.match(log, /creeper/);
  assert.doesNotMatch(log, /must-not-be-recorded|private text|123456789|secret/);
  const manifest = JSON.parse(await fs.readFile(path.join(session, 'manifest.json'), 'utf8'));
  assert.equal(manifest.status, 'closed');
  assert.equal(manifest.privacy.screenshotsStored, false);
  assert.equal(manifest.privacy.credentialsRecorded, false);
});

test('recorder drops oversized low-priority events and preserves the close marker', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'minepilot-experience-bounds-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const recorder = new ExperienceRecorder({ rootDirectory: root, sessionId: 'bounded', maxLineBytes: 1024 });
  await recorder.ready;
  assert.equal(recorder.record('visual_observation', { label: 'x'.repeat(4000) }), null);
  assert.ok(recorder.dropped >= 1);
  await recorder.close();
  const log = await fs.readFile(path.join(root, 'sessions', 'bounded', 'events-0001.jsonl'), 'utf8');
  assert.match(log, /session_closed/);
});

test('learner counts success only after server acknowledgement and verified postcondition', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'minepilot-learning-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const artifacts = {};
  const learner = new ExperienceLearner({
    rootDirectory: root, sessionId: 'learning-test',
    recorder: { writeArtifact: async (name, value) => { artifacts[name] = value; return true; } }
  });
  for (let i = 1; i <= 4; i++) learner.ingest({
    schema: SCHEMA, sessionId: 'learning-test', sequence: i, at: i,
    type: 'action_result', data: { operation: 'mine_block', status: 'ok',
      serverAcknowledged: i > 1, postconditionVerified: i > 1 }
  });
  const snapshot = learner.snapshot();
  assert.equal(snapshot.operations[0].verifiedSuccesses, 3);
  assert.equal(snapshot.verifiedOperations, 1);
  const report = await learner.close();
  assert.ok(report.candidates.some(candidate => candidate.kind === 'reusable_skill_candidate'));
  assert.equal(artifacts['codegen-request.json'].status, 'review_required');
  assert.equal(artifacts['codegen-request.json'].instructions.some(item => /Do not merge/.test(item)), true);
});

test('repeated failures become proposals, not automatic code or gameplay changes', () => {
  const events = [1,2,3].map(sequence => ({
    schema: SCHEMA, sessionId: 'failure-session', sequence, at: sequence,
    type: 'action_result', data: { operation: 'navigate', status: 'failed',
      reason: 'stuck_no_progress', serverAcknowledged: false, postconditionVerified: false }
  }));
  const report = analyzeExperienceEvents(events);
  assert.equal(report.candidates.length, 1);
  assert.equal(report.candidates[0].kind, 'recurrent_failure_candidate');
  assert.equal(report.candidates[0].automaticExecution, false);
  assert.equal(report.candidates[0].repeatedFailures, 3);
});

test('analysis ignores unsupported schemas and unverified success claims', () => {
  const report = analyzeExperienceEvents([
    { schema: 'other.v1', type: 'action_result', data: { operation: 'attack', status: 'ok' } },
    { schema: SCHEMA, type: 'action_result', data: { operation: 'attack', status: 'ok',
      serverAcknowledged: false, postconditionVerified: false } }
  ]);
  assert.equal(report.totals.actionResults, 1);
  assert.equal(report.totals.verifiedSuccesses, 0);
  assert.equal(report.candidates.length, 0);
});
