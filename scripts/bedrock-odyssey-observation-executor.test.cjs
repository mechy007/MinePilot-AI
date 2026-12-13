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
      blockObservation: (_d,x,y,z) => x === 0 && y === 64 && z === 0
        ? { known: true, runtimeId: 7, observedAt: now, ageMs: 0, fresh: true, name: 'minecraft:stone' }
        : x === 1 && y === 63 && z === 0
          ? { known: true, runtimeId: 7, observedAt: now, ageMs: 0, fresh: true, name: 'minecraft:stone' }
          : x === 1 && (y === 64 || y === 65) && z === 0
            ? { known: true, runtimeId: 0, observedAt: now, ageMs: 0, fresh: true, name: 'minecraft:air' } : null,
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
  assert.equal(above.observedAt, 10000);
  const nearby = executeBedrockObservation(b, 'checkBlocksAround');
  assert.equal(nearby.result.blocks.length, 1);
  assert.equal(nearby.result.unknownCellsOmitted, true);
  assert.equal(nearby.observedAt, 10000);
  const safe = executeBedrockObservation(b, 'findSuitablePosition');
  assert.deepEqual(safe.result.position, { x: 1.5, y: 64, z: 0.5 });
  assert.equal(safe.result.unknownCellsTreatedAsUnsafe, true);
  assert.equal(safe.observedAt, 10000);
});

test('terrain primitives fail closed without decoded sections and registry', () => {
  const b = bridge({ terrain: { snapshot: () => ({ decodedSections: 0, registryEntries: 0 }) } });
  assert.equal(executeBedrockObservation(b, 'checkBlocksAround').reason,
    'decoded_terrain_registry_unavailable');
});

test('terrain primitives reject stale, missing, and future-dated block observations', () => {
  const cases = [
    { known: true, runtimeId: 7, ageMs: 5001, fresh: false, name: 'minecraft:stone' },
    null,
    { known: true, runtimeId: 7, ageMs: -1, fresh: false, name: 'minecraft:stone' }
  ];
  for (const observation of cases) {
    const terrain = { ...bridge().terrain,
      blockObservation: () => observation,
      blockId: () => observation?.runtimeId ?? 7 };
    const b = bridge({ terrain });
    for (const primitive of ['checkBlockAbove', 'checkBlocksAround', 'findSuitablePosition']) {
      const result = executeBedrockObservation(b, primitive,
        primitive === 'checkBlockAbove' ? { position: { x: 0, y: 63, z: 0 } } : {});
      assert.equal(result.status, 'rejected', primitive);
      const expectedReason = observation?.ageMs === 5001 || observation?.ageMs === -1
        ? 'terrain_observation_stale'
        : primitive === 'checkBlockAbove' ? 'block_not_observed' : 'terrain_observation_unavailable';
      assert.equal(result.reason, expectedReason, primitive);
      assert.equal(result.executable, false);
    }
  }
});

test('terrain primitives accept per-block observations exactly at the freshness limit', () => {
  const base = bridge().terrain;
  const terrain = { ...base, blockObservation: (_d,x,y,z) => {
    if (x === 0 && y === 64 && z === 0)
      return { known: true, runtimeId: 7, observedAt: 5000, ageMs: 5000, fresh: true, name: 'minecraft:stone' };
    return base.blockObservation(_d,x,y,z);
  }};
  const b = bridge({ terrain, lastWorldAt: 1 });
  const result = executeBedrockObservation(b, 'checkBlockAbove', { position: { x: 0, y: 63, z: 0 } });
  assert.equal(result.status, 'ok');
  assert.equal(result.observedAt, 5000);
});

test('inventory count primitives reject malformed count maps without throwing or returning NaN', () => {
  const malformed = [undefined, null, [], new Map(), new Date(),
    { 'minecraft:oak_log': -1 }, { 'minecraft:oak_log': 1.5 },
    { 'minecraft:oak_log': Number.NaN }, { 'minecraft:oak_log': Number.MAX_SAFE_INTEGER + 1 },
    { 'not-a-bedrock-item': 2 },
    { 'minecraft:oak_log': Number.MAX_SAFE_INTEGER, 'minecraft:birch_log': 1 }];
  for (const counts of malformed) {
    const b = bridge({ layerThree: { inventoryItems: () => ({ known: true, observedAt: 10000, counts }) } });
    for (const primitive of ['getLogsCount', 'getPlanksCount']) {
      const result = executeBedrockObservation(b, primitive);
      assert.equal(result.status, 'rejected');
      assert.equal(result.reason, 'inventory_counts_unavailable');
      assert.equal(result.executable, false);
      assert.equal(Number.isNaN(result.result), false);
    }
  }
});

test('a valid empty server inventory is reported as a verified zero count', () => {
  const b = bridge({ layerThree: { inventoryItems: () => ({ known: true, observedAt: 10000, counts: {} }) } });
  const result = executeBedrockObservation(b, 'getLogsCount');
  assert.equal(result.status, 'ok');
  assert.equal(result.result, 0);
  assert.equal(result.observedAt, 10000);
});

test('inventory count observations fail closed when the Bedrock adapter throws', () => {
  const throwingInventory = { get known() { throw new Error('adapter failure'); } };
  const cases = [
    { layerThree: { inventoryItems: () => { throw new Error('adapter failure'); } } },
    { layerThree: { inventoryItems: () => throwingInventory } },
    { layerThree: { inventoryItems: () => ({ known: true, observedAt: 10000,
      get counts() { throw new Error('adapter failure'); } }) } },
    { layerThree: { inventoryItems: () => ({ known: true, observedAt: 10000,
      counts: new Proxy({}, { ownKeys() { throw new Error('adapter failure'); } }) }) } }
  ];
  for (const overrides of cases) {
    const result = executeBedrockObservation(bridge(overrides), 'getLogsCount');
    assert.deepEqual(result, { status: 'rejected', reason: 'inventory_counts_unavailable', executable: false });
  }
});


test('returns the terrain producer timestamp instead of reconstructing it from a later clock sample', () => {
  const b = bridge();
  let clockReads = 0;
  b.clock = () => (++clockReads === 1 ? 10000 : 10001);
  b.terrain.blockObservation = () => ({
    known: true, runtimeId: 7, observedAt: 9000, ageMs: 1000,
    fresh: true, name: 'minecraft:stone'
  });
  const result = executeBedrockObservation(b, 'checkBlockAbove', {
    position: { x: 0, y: 63, z: 0 }
  });
  assert.equal(result.status, 'ok');
  assert.equal(result.observedAt, 9000);
  assert.equal(clockReads, 1, 'the executor must not sample a second clock to reconstruct the timestamp');
});

test('terrain adapter exceptions fail closed without crashing the Bedrock observation dispatcher', () => {
  const throwingSnapshot = bridge({ terrain: { snapshot() { throw new Error('snapshot unavailable'); } } });
  assert.deepEqual(executeBedrockObservation(throwingSnapshot, 'checkBlocksAround'),
    { status: 'rejected', reason: 'terrain_observation_unavailable', executable: false });

  const base = bridge().terrain;
  const throwingBlockObservation = bridge({ terrain: {
    ...base,
    blockObservation() { throw new Error('block cache unavailable'); },
    blockId: () => 7
  } });
  const result = executeBedrockObservation(throwingBlockObservation, 'checkBlockAbove',
    { position: { x: 0, y: 63, z: 0 } });
  assert.deepEqual(result,
    { status: 'rejected', reason: 'terrain_observation_unavailable', executable: false });
});


test('terrain lookup and classification adapter exceptions fail closed', () => {
  const base = bridge().terrain;
  const cases = [
    { ...base, blockId() { throw new Error('block lookup failed'); } },
    { ...base, kind() { throw new Error('block classification failed'); } },
    { ...base, tile() { throw new Error('collision query failed'); } }
  ];
  const requests = [
    { primitive: 'checkBlocksAround', args: {} },
    { primitive: 'checkBlockAbove', args: { position: { x: 0, y: 63, z: 0 } } },
    { primitive: 'findSuitablePosition', args: {} }
  ];
  for (let i = 0; i < cases.length; i++) {
    const result = executeBedrockObservation(bridge({ terrain: cases[i] }),
      requests[i].primitive, requests[i].args);
    assert.deepEqual(result, {
      status: 'rejected', reason: 'terrain_observation_unavailable', executable: false
    });
  }
});


test('terrain snapshot metadata getters fail closed without crashing', () => {
  const cases = [
    { snapshot() { return { get decodedSections() { throw new Error('decoded sections unavailable'); } }; } },
    { snapshot() { return { decodedSections: 1, get registryEntries() { throw new Error('registry unavailable'); } }; } }
  ];
  for (const terrain of cases) {
    assert.deepEqual(executeBedrockObservation(bridge({ terrain }), 'checkBlocksAround'),
      { status: 'rejected', reason: 'terrain_observation_unavailable', executable: false });
  }
});
