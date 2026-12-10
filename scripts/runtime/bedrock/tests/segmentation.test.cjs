'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  VisualPerception, normalizeSegmentation, SEGMENTATION_GRID_WIDTH,
  SEGMENTATION_GRID_HEIGHT, MAX_SEGMENTATION_AGE_MS
} = require('../vision/perception.cjs');

function sample(sequence = 1, capturedAtMs = 10000) {
  return {
    schema: 'minepilot.segmentation.v1',
    sequence, capturedAtMs, width: 960, height: 540,
    gridWidth: SEGMENTATION_GRID_WIDTH,
    gridHeight: SEGMENTATION_GRID_HEIGHT,
    categories: ['air', 'stone', 'lava'],
    grid: Array.from({ length: SEGMENTATION_GRID_WIDTH * SEGMENTATION_GRID_HEIGHT },
      (_, index) => index % 3)
  };
}

test('normalizes a timestamped Minecraft category grid and regional coverage', () => {
  const result = normalizeSegmentation(sample(), 10100);
  assert.equal(result.status, 'accepted');
  assert.equal(result.snapshot.grid.length, 576);
  assert.deepEqual(result.snapshot.categories, ['air', 'stone', 'lava']);
  assert.equal(result.snapshot.gridWidth, 32);
  assert.equal(result.snapshot.gridHeight, 18);
  assert.equal(result.snapshot.summary.reduce((sum, item) => sum + item.cells, 0), 576);
  assert.ok(result.snapshot.regions.top.lava > 0);
  assert.ok(result.snapshot.regions.middle.stone > 0);
  assert.ok(result.snapshot.regions.bottom.air > 0);
});

test('rejects stale, future, malformed and unsupported segmentation batches', () => {
  assert.equal(normalizeSegmentation(sample(1, 1000), 1000 + MAX_SEGMENTATION_AGE_MS + 1).reason,
    'invalid_or_stale_segmentation');
  assert.equal(normalizeSegmentation(sample(1, 11000), 10000).reason,
    'invalid_or_stale_segmentation');
  const wrongSize = sample();
  wrongSize.grid.pop();
  assert.equal(normalizeSegmentation(wrongSize, 10000).reason, 'invalid_or_stale_segmentation');
  const badIndex = sample();
  badIndex.grid[0] = 99;
  assert.equal(normalizeSegmentation(badIndex, 10000).reason, 'invalid_segmentation_category_index');
  const duplicateLabels = sample();
  duplicateLabels.categories = ['air', 'air', 'lava'];
  assert.equal(normalizeSegmentation(duplicateLabels, 10000).reason,
    'duplicate_or_invalid_segmentation_label');
  const genericLabels = sample();
  genericLabels.categories = ['background', 'person', 'cat'];
  assert.equal(normalizeSegmentation(genericLabels, 10000).reason,
    'non_minecraft_segmentation_label_map');
  assert.equal(normalizeSegmentation({ ...sample(), schema: 'other' }, 10000).reason,
    'unsupported_segmentation_schema');
});

test('VisualPerception rejects duplicate sequences and reports stale grids', () => {
  let now = 10000;
  const perception = new VisualPerception({ clock: () => now });
  const first = perception.ingestSegmentation(sample(1, now));
  assert.equal(first.status, 'accepted');
  assert.equal(perception.segmentationSnapshot().status, 'observed');
  assert.equal(perception.ingestSegmentation(sample(1, now)).reason,
    'duplicate_or_reordered_segmentation');
  now += MAX_SEGMENTATION_AGE_MS + 1;
  assert.equal(perception.segmentationSnapshot().status, 'stale');
  assert.equal(perception.snapshot().segmentation.status, 'stale');
  perception.close();
  assert.equal(perception.ingestSegmentation(sample(2, now)).reason, 'vision_session_closed');
});
