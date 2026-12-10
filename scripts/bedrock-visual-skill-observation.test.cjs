'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { inspectBedrockVisualScene } = require('./bedrock-visual-skill-observation.cjs');

const frame = (overrides = {}) => ({ observedAt: 1000, frameSequence: 4,
  detections: [{ label: 'creeper', confidence: 0.98, centerX: 0.5, centerY: 0.7,
    trackId: 't1', relativeBearing: 12 }], ...overrides });

test('returns bounded fresh visual metadata without executing gameplay', () => {
  const result = inspectBedrockVisualScene(frame(), 1200);
  assert.equal(result.status, 'ok');
  assert.equal(result.readOnly, true);
  assert.equal(result.executed, false);
  assert.equal(result.detections[0].label, 'creeper');
});

test('rejects missing, stale, future and malformed frame envelopes', () => {
  for (const [value, now] of [[null, 1000], [frame(), 1501],
    [frame({ observedAt: 1001 }), 1000], [frame({ frameSequence: 1.5 }), 1000],
    [frame({ detections: {} }), 1000]]) {
    assert.notEqual(inspectBedrockVisualScene(value, now).status, 'ok');
  }
});

test('rejects malformed detections and oversized batches as a whole', () => {
  for (const detection of [
    { label: 'creeper', confidence: 2, centerX: 0.5, centerY: 0.5 },
    { label: 'bad label', confidence: 0.5, centerX: 0.5, centerY: 0.5 },
    { label: 'zombie', confidence: 0.5, centerX: 1.1, centerY: 0.5 }
  ]) assert.equal(inspectBedrockVisualScene(frame({ detections: [detection] }), 1000).reason,
    'invalid_visual_detection');
  assert.equal(inspectBedrockVisualScene(frame({ detections: Array(33).fill(frame().detections[0]) }), 1000).reason,
    'visual_detection_limit_exceeded');
});

test('does not expose detector coordinates without server corroboration', () => {
  const raw = { label: 'zombie', confidence: 0.9, centerX: 0.4, centerY: 0.6,
    x: 10, y: 64, z: 20, dimension: 0 };
  const untrusted = inspectBedrockVisualScene(frame({ detections: [raw] }), 1000);
  assert.equal('position' in untrusted.detections[0], false);
  const trusted = inspectBedrockVisualScene(frame({ detections: [{ ...raw, serverCorroborated: true }] }), 1000);
  assert.deepEqual(trusted.detections[0].position, { x: 10, y: 64, z: 20, dimension: 0 });
});
