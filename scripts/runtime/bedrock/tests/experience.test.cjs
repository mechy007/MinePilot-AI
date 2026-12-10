'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { ExperienceRecorder, SCHEMA } = require('../experience/recorder.cjs');
const { ExperienceLearner, analyzeExperienceEvents } = require('../experience/learner.cjs');
const { createRuntimeExtensions } = require('../index.cjs');
const { createDatasetManifest, findDatasetFiles, main: runExperienceAnalysis } = require('../../../experience-to-code.cjs');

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
    screenshot: 'must-not-be-recorded', chat: 'private text', xuid: '123456789', apiKey: 'secret',
    reason: 'authorization Bearer eyJhbGciOiJIUzI1NiJ9.signature.payload nvapi-0123456789abcdefghijklmnop'
  });
  assert.equal(event.schema, SCHEMA);
  assert.equal(event.data.detections[0].label, 'creeper');
  assert.equal(event.data.screenshot, undefined);
  assert.equal(event.data.chat, undefined);
  assert.equal(event.data.xuid, undefined);
  assert.equal(event.data.apiKey, undefined);
  assert.equal(event.data.reason, 'authorization Bearer [REDACTED] [REDACTED]');
  await recorder.close();

  const session = path.join(root, 'sessions', 'session-test');
  const log = await fs.readFile(path.join(session, 'events-0001.jsonl'), 'utf8');
  assert.match(log, /creeper/);
  assert.doesNotMatch(log, /must-not-be-recorded|private text|123456789|secret|eyJhbGci|nvapi-0123456789/);
  const manifest = JSON.parse(await fs.readFile(path.join(session, 'manifest.json'), 'utf8'));
  assert.equal(manifest.status, 'closed');
  assert.equal(manifest.privacy.screenshotsStoredByDefault, false);
  assert.equal(manifest.privacy.credentialsRecorded, false);
});

test('recorder drops oversized low-priority events and preserves the close marker', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'minepilot-experience-bounds-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const recorder = new ExperienceRecorder({ rootDirectory: root, sessionId: 'bounded', maxLineBytes: 1024 });
  await recorder.ready;
  const oversizedBatch = Array.from({ length: 12 }, () => ({
    label: 'x'.repeat(160), trackId: 'y'.repeat(160), score: 0.99,
    box: { left: 0.1, top: 0.2, right: 0.4, bottom: 0.9 }
  }));
  assert.equal(recorder.record('visual_observation', { detections: oversizedBatch }), null);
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

test('runtime integration persists correlated server-confirmed action outcomes and segmentation', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'minepilot-runtime-experience-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let now = 20000;
  const runtime = createRuntimeExtensions({
    clock: () => now,
    experienceDirectory: root,
    experienceSessionId: 'runtime-integration'
  });
  await runtime.experienceRecorder.ready;
  const command = { action: 'manual_move', requestId: 'request-verified-1' };
  runtime.beginAction(command, null);
  runtime.recordCommand(command, { status: 'accepted', serverDispatchAttempted: true });
  now++;
  const outcome = runtime.completeAction({
    requestId: command.requestId, status: 'ok', serverAcknowledged: true,
    postconditionVerified: true, serverAckAt: now, completedAt: now
  });
  assert.ok(outcome);
  const segmentation = runtime.ingestSegmentationBatch({
    schema: 'minepilot.segmentation.v1', sequence: 1, capturedAtMs: now,
    width: 960, height: 540, gridWidth: 32, gridHeight: 18,
    categories: ['air', 'lava'],
    grid: Array.from({ length: 576 }, (_, index) => index % 2)
  });
  assert.equal(segmentation.status, 'accepted');
  const skillCommand = { action: 'verified_step', skillId: 'inspect_world', requestId: 'request-skill-1' };
  runtime.beginAction(skillCommand, null);
  runtime.recordCommand(skillCommand, { status: 'accepted', serverDispatchAttempted: true });
  now++;
  runtime.completeAction({
    requestId: skillCommand.requestId, status: 'ok', serverAcknowledged: true,
    postconditionVerified: true, serverAckAt: now, completedAt: now
  });
  assert.ok(runtime.curriculum.snapshot().completedSkills.includes('inspect_world'));
  assert.equal(runtime.curriculum.snapshot().autoStart, false);
  await runtime.close('test_complete');

  const sessionDirectory = path.join(root, 'sessions', 'runtime-integration');
  const log = await fs.readFile(path.join(sessionDirectory, 'events-0001.jsonl'), 'utf8');
  const records = log.trim().split(/\r?\n/).map(line => JSON.parse(line));
  const result = records.find(item => item.type === 'action_result');
  assert.equal(result.data.operation, 'manual_move');
  assert.equal(result.data.serverAcknowledged, true);
  assert.equal(result.data.postconditionVerified, true);
  const mask = records.find(item => item.type === 'visual_observation' &&
    item.data.source === 'minecraft_scene_segmentation');
  assert.equal(mask.data.grid.length, 576);
  const manifest = JSON.parse(await fs.readFile(path.join(sessionDirectory, 'manifest.json'), 'utf8'));
  assert.equal(manifest.status, 'closed');
});

test('dataset manifest records relative file paths and SHA-256 checksums', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'minepilot-dataset-manifest-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const session = path.join(root, 'sessions', 'session-1');
  await fs.mkdir(session, { recursive: true });
  const file = path.join(session, 'events-0001.jsonl');
  const contents = JSON.stringify({
    schema: SCHEMA, sessionId: 'session-1', sequence: 1, at: 1,
    type: 'action_result', data: { operation: 'mine', status: 'failed' }
  }) + '\n';
  await fs.writeFile(file, contents);
  const imageDirectory = path.join(root, 'visual-dataset', 'samples');
  await fs.mkdir(imageDirectory, { recursive: true });
  const image = path.join(imageDirectory, 'frame-000001.jpg');
  await fs.writeFile(image, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  const datasetFiles = findDatasetFiles(root);
  const manifest = createDatasetManifest(root, datasetFiles, [{}]);
  assert.equal(manifest.totals.fileCount, 2);
  assert.equal(manifest.totals.validEvents, 1);
  assert.ok(manifest.files.some(item => item.path === 'sessions/session-1/events-0001.jsonl'));
  const imageRecord = manifest.files.find(item => item.path === 'visual-dataset/samples/frame-000001.jpg');
  assert.match(imageRecord.sha256, /^[a-f0-9]{64}$/);
  assert.equal(manifest.rawScreenshotsIncluded, true);
});

test('experience analysis CLI writes a checksummed report and safe codegen request', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'minepilot-experience-cli-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const session = path.join(root, 'sessions', 'cli-session');
  const output = path.join(root, 'analysis-output');
  await fs.mkdir(session, { recursive: true });
  const records = [1, 2, 3].map(sequence => ({
    schema: SCHEMA, sessionId: 'cli-session', sequence, at: sequence,
    type: 'action_result', data: {
      operation: 'craft_table', status: 'ok',
      serverAcknowledged: true, postconditionVerified: true
    }
  }));
  await fs.writeFile(path.join(session, 'events-0001.jsonl'),
    records.map(record => JSON.stringify(record)).join(String.fromCharCode(10)) + String.fromCharCode(10));
  const imageDirectory = path.join(root, 'visual-dataset', 'samples');
  await fs.mkdir(imageDirectory, { recursive: true });
  await fs.writeFile(path.join(imageDirectory, 'frame-000001.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  runExperienceAnalysis([root, output]);
  const dataset = JSON.parse(await fs.readFile(path.join(output, 'dataset-manifest.json'), 'utf8'));
  const report = JSON.parse(await fs.readFile(path.join(output, 'learning-report.json'), 'utf8'));
  const request = JSON.parse(await fs.readFile(path.join(output, 'codegen-request.json'), 'utf8'));
  assert.equal(dataset.totals.validEvents, 3);
  assert.equal(dataset.integrity, 'sha256-per-file');
  assert.equal(dataset.rawScreenshotsIncluded, true);
  assert.ok(dataset.files.some(item => item.path.endsWith('frame-000001.jpg')));
  assert.ok(report.candidates.some(candidate => candidate.operation === 'craft_table'));
  assert.equal(request.status, 'review_required');
  assert.ok(request.instructions.some(item => /Never merge/.test(item)));
});
