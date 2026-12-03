'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PositionFeedback } = require('./position-feedback.cjs');
const { createRuntimeExtensions } = require('../index.cjs');

test('records authoritative server displacement and speed', () => {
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

test('tracks prediction error on server correction', () => {
  const feedback = new PositionFeedback({ clock: () => 3000 });
  feedback.observe({ x: 0, y: 64, z: 0 }, { at: 1000, source: 'spawn' });
  const result = feedback.observe({ x: 0, y: 64, z: 1 }, {
    at: 3000, source: 'correction', predictedPosition: { x: 0, y: 64, z: 1.5 }
  });
  assert.equal(result.predictedError, 0.5);
  assert.equal(feedback.snapshot().correctionCount, 1);
  assert.equal(feedback.snapshot().lastCorrection.predictedError, 0.5);
  assert.equal(feedback.snapshot().serverSpeed, null);
});

test('flags implausible normal-position jumps without counting them as progress', () => {
  const feedback = new PositionFeedback({ maxContinuousJump: 8 });
  feedback.observe({ x: 0, y: 64, z: 0 }, { at: 1000, source: 'spawn' });
  const result = feedback.observe({ x: 40, y: 64, z: 0 }, { at: 1100, source: 'move_player' });
  assert.equal(result.discontinuity, true);
  assert.equal(feedback.snapshot().discontinuity, true);
  assert.equal(feedback.snapshot().discontinuities, 1);
  assert.equal(feedback.snapshot().displacement, 0);
  assert.equal(feedback.snapshot().serverSpeed, null);
});

for (const source of ['teleport', 'respawn', 'correction']) {
  test(source + ' re-anchors position without reporting comparable movement speed', () => {
    const feedback = new PositionFeedback();
    feedback.observe({ x: 0, y: 64, z: 0 }, { at: 1000, source: 'spawn' });
    const result = feedback.observe({ x: 100, y: 80, z: 100 }, { at: 1100, source });
    const snapshot = feedback.snapshot(1100);
    assert.equal(result.reanchored, true);
    assert.equal(snapshot.reanchored, true);
    assert.equal(snapshot.serverSpeed, null);
    assert.equal(snapshot.displacement, null);
  });
}

test('rejects out-of-order observations and marks old observations stale', () => {
  const feedback = new PositionFeedback({ clock: () => 5000, staleAfterMs: 1000 });
  feedback.observe({ x: 0, y: 64, z: 0 }, { at: 1000, source: 'spawn' });
  feedback.observe({ x: 100, y: 80, z: 100 }, { at: 2000, source: 'teleport' });
  assert.equal(feedback.observe({ x: 2, y: 64, z: 2 }, {
    at: 1500, source: 'move_player'
  }).reason, 'out_of_order_observation');
  assert.equal(feedback.snapshot().stale, true);
  feedback.reset();
  assert.equal(feedback.snapshot().authoritative, false);
});

test('runtime excludes a discontinuity from stuck-progress samples while input remains active', () => {
  let now = 1000;
  const feedback = new PositionFeedback({ clock: () => now, maxContinuousJump: 8 });
  feedback.observe({ x: 0, y: 64, z: 0 }, { at: now, source: 'spawn' });
  const runtime = createRuntimeExtensions({ clock: () => now });
  const bridge = {
    closed: false, spawned: true, dimension: 0, position: { x: 0, y: 64, z: 0 },
    positionFeedback: feedback,
    movement: {
      snapshot: () => ({ active: true, corrections: 0, predictedPosition: bridge.position }),
      capability: () => 'unavailable'
    },
    terrain: { snapshot: () => ({ decodedSections: 0, collisionClassificationReady: false }) },
    inventoryLedger: { playerInventory: () => ({}) },
    recipeCatalog: { snapshot: () => ({ observedAt: null, ageMs: null }) }
  };
  for (let i = 0; i < 4; i++) {
    now = 1000 + i * 1000;
    runtime.observeBridge(bridge);
  }
  now = 5000;
  bridge.position = { x: 40, y: 64, z: 0 };
  feedback.observe(bridge.position, { at: now, source: 'move_player' });
  const assessment = runtime.observeBridge(bridge).stuckRecovery;
  assert.equal(assessment.stuck, false);
  assert.equal(assessment.reason, 'sample_not_eligible');
  assert.equal(runtime.snapshot().stuckRecovery.samples, 0);
  runtime.close();
});
