'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { BedrockTerrainCache } = require('./bedrock-terrain-cache.cjs');

test('direct block updates refresh only the updated cell and expose its source timestamp', () => {
  let now = 1000;
  const cache = new BedrockTerrainCache({ clock: () => now });
  cache.reset(0);
  cache.setRegistry(new Map([
    [7, { name: 'minecraft:stone', fullCube: true }],
    [8, { name: 'minecraft:dirt', fullCube: true }]
  ]));
  const blocks = new Uint32Array(4096);
  blocks.fill(7);
  cache.store(0, 0, 0, 4, blocks);

  const before = cache.blockObservation(0, 0, 64, 0);
  assert.equal(before.observedAt, 1000);
  assert.equal(before.ageMs, 0);

  now = 2000;
  assert.equal(cache.updateBlock({
    position: { x: 0, y: 64, z: 0 }, layer: 0, block_runtime_id: 8
  }, 0), true);

  const updated = cache.blockObservation(0, 0, 64, 0);
  assert.equal(updated.observedAt, 2000);
  assert.equal(updated.ageMs, 0);
  assert.equal(updated.name, 'minecraft:dirt');

  const sibling = cache.blockObservation(0, 1, 64, 0);
  assert.equal(sibling.observedAt, 1000,
    'one direct block update must not refresh the rest of its subchunk');
  assert.equal(sibling.ageMs, 1000);

  now = 3000;
  cache.store(0, 0, 0, 4, blocks);
  const subchunkRefresh = cache.blockObservation(0, 0, 64, 0);
  assert.equal(subchunkRefresh.observedAt, 3000,
    'a later decoded subchunk timestamp supersedes older per-block updates');
  assert.equal(subchunkRefresh.ageMs, 0);
});

test('standalone block updates also expose their authoritative timestamp', () => {
  let now = 4000;
  const cache = new BedrockTerrainCache({ clock: () => now });
  cache.reset(0);
  cache.setRegistry(new Map([[7, { name: 'minecraft:stone', fullCube: true }]]));
  assert.equal(cache.updateBlock({
    position: { x: 32, y: 64, z: 0 }, layer: 0, block_runtime_id: 7
  }, 0), true);
  const observation = cache.blockObservation(0, 32, 64, 0);
  assert.equal(observation.observedAt, 4000);
  assert.equal(observation.ageMs, 0);
  now = 4500;
  const next = cache.blockObservation(0, 32, 64, 0);
  assert.equal(next.observedAt, 4000);
  assert.equal(next.ageMs, 500);
});
