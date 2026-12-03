'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PositionFeedback } = require('./position-feedback.cjs');

test('records only authoritative samples and reports server displacement and speed', () => {
  let now = 1000;
  const feedback = new PositionFeedback({ clock: () => now });
  assert.equal(feedback.observe({ x: 0, y: 64, z: 0 }, { at: now, source: 'spawn' }).accepted, true);
  now = 2000;
  feedback.observe({ x: 0, y: 64, z: 2 }, { at: now, source: 'move_player' });
  const snapshot = feedback.snapshot();
  assert.equal(snapshot.authoritative, true);
  assert.equal(snapshot.stale, false);
  assert.equal(snapshot.displacement, 2);
  assert.equal(snapshot.serverSpeed, 2);
  assert.deepEqual(snapshot.position, { x: 0, y: 64, z: 2 });
});

test('tracks correction error separately from normal movement', () => {
  const feedback = new PositionFeedback({ clock: () => 3000 });
  feedback.observe({ x: 0, y: 64, z: 0 }, { at: 1000, source: 'spawn' });
  const result = feedback.observe({ x: 0, y: 64, z: 1 }, {
    at: 3000, source: 'correction', predictedPosition: { x: 0, y: 64, z: 1.5 }
  });
  assert.equal(result.predictedError, 0.5);
  const snapshot = feedback.snapshot();
  assert.equal(snapshot.correctionCount, 1);
  assert.equal(snapshot.lastCorrection.predictedError, 0.5);
});

test('flags implausible normal-position jumps without treating them as progress', () => {
  const feedback = new PositionFeedback({ maxContinuousJump: 8 });
  feedback.observe({ x: 0, y: 64, z: 0 }, { at: 1000, source: 'spawn' });
  const result = feedback.observe({ x: 40, y: 64, z: 0 }, { at: 1100, source: 'move_player' });
  assert.equal(result.discontinuity, true);
  assert.equal(feedback.snapshot().discontinuities, 1);
  assert.equal(feedback.snapshot().displacement, 0);
});

test('accepts explicit teleport and respawn re-anchors and rejects stale/out-of-order data', () => {
  const feedback = new PositionFeedback({ clock: () => 5000, staleAfterMs: 1000 });
  feedback.observe({ x: 0, y: 64, z: 0 }, { at: 1000, source: 'spawn' });
  assert.equal(feedback.observe({ x: 100, y: 80, z: 100 }, {
    at: 2000, source: 'teleport'
  }).discontinuity, false);
  assert.equal(feedback.observe({ x: 2, y: 64, z: 2 }, {
    at: 1500, source: 'move_player'
  }).reason, 'out_of_order_observation');
  assert.equal(feedback.snapshot().stale, true);
  feedback.reset();
  assert.equal(feedback.snapshot().authoritative, false);
});
