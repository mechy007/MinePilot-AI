'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { executeBedrockObservation } = require('./bedrock-odyssey-observation-executor.cjs');

function bridge(overrides = {}) {
  const now = 10000;
  return {
    closed: false, spawned: true, position: { x: 0.5, y: 65.62, z: 0.5 }, dimension: 0,
    receivedChunks: new Map([['0:0:0', now]]), lastServerPositionAt: now, lastWorldAt: now,
    clock: () => now,
    layerThree: { inventoryItems: () => ({ known: true, observedAt: now, counts: {
      'minecraft:oak_log': 4, 'minecraft:stripped_oak_log': 2,
      'minecraft:oak_planks': 12, 'minecraft:birch_planks': 3
    } }) },
    terrain: {
      snapshot: () => ({ decodedSections: 1, registryEntries: 3 }),
      blockId: (_d,x,y,z) => x === 0 && y === 64 && z === 0 ? 7 : null,
      blockName: (_d,x,y,z) => x === 0 && y === 64 && z === 0 ? 'minecraft:stone' : null,
      kind: (_d,x,y,z) => x === 0 && y === 64 && z === 0 ? 'solid' : null,
      tile: (_d,x,y,z) => x === 1 && y === 64 && z === 0 ? 'walkable' : 'unknown'
    },
    ...overrides
  };
}

test('counts logs and planks from a fresh server inventory snapshot only', () => {
  const b = bridge();
  assert.equal(executeBedrockObservation(b, 'getLogsCount').result, 6);
  assert.equal(executeBedrockObservation(b, 'getPlanksCount').result, 15);
  assert.equal(executeBedrockObservation(b, 'getLogsCount').verifiedBy, 'server_inventory_content');
});

test('rejects missing, stale, and unknown inventory instead of returning zero', () => {
  assert.equal(executeBedrockObservation(bridge({ layerThree: null }), 'getLogsCount').reason,
    'inventory_observation_unavailable');
  assert.equal(executeBedrockObservation(bridge({ lastServerPositionAt: 1 }), 'getLogsCount').reason,
    'server_position_stale');
  const b = bridge({ layerThree: { inventoryItems: () => ({ known: true, observedAt: -1, counts: {} }) } });
  assert.equal(executeBedrockObservation(b, 'getLogsCount').reason, 'inventory_observation_stale');
});

test('block observation never invents unknown cells or writes gameplay packets', () => {
  const b = bridge();
  const above = executeBedrockObservation(b, 'checkBlockAbove', { position: { x: 0, y: 63, z: 0 } });
  assert.equal(above.result.name, 'minecraft:stone');
  assert.equal(above.observedAt, b.lastWorldAt);
  const nearby = executeBedrockObservation(b, 'checkBlocksAround');
  assert.equal(nearby.result.blocks.length, 1);
  assert.equal(nearby.result.unknownCellsOmitted, true);
  const safe = executeBedrockObservation(b, 'findSuitablePosition');
  assert.deepEqual(safe.result.position, { x: 1.5, y: 64, z: 0.5 });
  assert.equal(safe.result.unknownCellsTreatedAsUnsafe, true);
  assert.equal(safe.observedAt, b.lastWorldAt);
});

test('terrain primitives fail closed without decoded sections and registry', () => {
  const b = bridge({ terrain: { snapshot: () => ({ decodedSections: 0, registryEntries: 0 }) } });
  assert.equal(executeBedrockObservation(b, 'checkBlocksAround').reason,
    'decoded_terrain_registry_unavailable');
});

test('terrain primitives reject stale, missing, and future world observations', () => {
  for (const lastWorldAt of [1, null, 10001]) {
    const result = executeBedrockObservation(bridge({ lastWorldAt }), 'checkBlocksAround');
    assert.equal(result.status, 'rejected');
    assert.equal(result.reason, 'terrain_observation_stale');
    assert.equal(result.executable, false);
  }
});

test('terrain primitives accept a world observation exactly at the freshness limit', () => {
  const b = bridge({ lastWorldAt: 5000 });
  const result = executeBedrockObservation(b, 'checkBlocksAround');
  assert.equal(result.status, 'ok');
  assert.equal(result.observedAt, 5000);
});


test('inventory count primitives reject malformed count maps without throwing or returning NaN', () => {
  const malformed = [undefined, null, [], { 'minecraft:oak_log': -1 },
    { 'minecraft:oak_log': 1.5 }, { 'minecraft:oak_log': Number.NaN },
    { 'minecraft:oak_log': Number.MAX_SAFE_INTEGER + 1 }];
  for (const counts of malformed) {
    const b = bridge({ layerThree: { inventoryItems: () => ({ known: true, observedAt: 10000, counts }) } });
    const result = executeBedrockObservation(b, 'getLogsCount');
    assert.equal(result.status, 'rejected');
    assert.equal(result.reason, 'inventory_counts_unavailable');
    assert.equal(result.executable, false);
  }
});

test('a valid empty server inventory is reported as a verified zero count', () => {
  const b = bridge({ layerThree: { inventoryItems: () => ({ known: true, observedAt: 10000, counts: {} }) } });
  const result = executeBedrockObservation(b, 'getLogsCount');
  assert.equal(result.status, 'ok');
  assert.equal(result.result, 0);
  assert.equal(result.observedAt, 10000);
});
