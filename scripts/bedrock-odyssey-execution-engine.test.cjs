'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { CATALOG } = require('./bedrock-odyssey-skill-library.cjs');
const {
  planBedrockOdysseyExecution,
  startBedrockOdysseyExecution,
  tickBedrockOdysseyExecution,
  cancelBedrockOdysseyExecution,
  summarizeBedrockOdysseyExecution
} = require('./bedrock-odyssey-execution-engine.cjs');

function makeHotbar(now, itemName = 'minecraft:iron_pickaxe') {
  return {
    known: true, observedAt: now,
    slots: [
      { slot: 2, count: 1, itemName, networkId: 41 },
      { slot: 3, count: 1, itemName: 'minecraft:iron_axe', networkId: 42 }
    ]
  };
}
function baseWorld() {
  let now = 1000;
  const world = {
    clock: () => now, advance: value => { now = value; },
    spawned: true, closed: false, dimension: 0,
    position: { x: 0.5, y: 64, z: 0.5 },
    positionUsable: () => true,
    layerThree: { hotbarItems: () => makeHotbar(now) },
    hotbarSelectionSnapshot: () => ({ last: null }),
    selectHotbarTool: () => ({ status: 'accepted', itemName: 'minecraft:iron_axe', selectedSlot: 3 }),
    terrain: {
      blockObservation: () => ({ fresh: true, name: 'minecraft:cobblestone' })
    },
    startResourceGather: (skillId, position) => {
      world.lastResourceGather = {
        status: 'awaiting_server_confirmation', resource: 'stone',
        position: { ...position }, inventoryVerified: false
      };
      return { status: 'accepted', reason: 'gather_started' };
    },
    cancelResourceGather: reason => {
      world.cancelledGather = reason;
      world.lastResourceGather = { status: 'stopped', resource: 'stone', reason };
      return true;
    },
    blockBreaker: { abort: reason => { world.breakAborted = reason; } }
  };
  return world;
}

test('execution registry covers every catalogue ID and reports handler coverage without claiming universal readiness', () => {
  const summary = summarizeBedrockOdysseyExecution();
  assert.equal(CATALOG.compositions.length, 183);
  assert.equal(summary.total, 183);
  assert.equal(summary.executorBackedCount, 104);
  assert.equal(summary.noExecutorRegisteredCount, 79);
  assert.equal(summary.handlerCounts.verified_craft_workflow, 97);
  assert.equal(summary.handlerCounts.verified_hotbar_equipment, 4);
  assert.equal(summary.handlerCounts.verified_stone_gather_transaction, 2);
  assert.equal(summary.handlerCounts.verified_wood_gather_transaction, 1);
  assert.equal(summary.verifiedPostconditionsRequired, true);
});

test('unimplemented skill family fails closed with a specific executor blocker', () => {
  const world = baseWorld();
  const plan = planBedrockOdysseyExecution(world, 'kill_one_cow', {});
  assert.equal(plan.status, 'blocked');
  assert.equal(plan.canStart, false);
  assert.equal(plan.reason, 'bedrock_executor_not_registered');
});

test('hotbar equipment only completes after the matching server equipment observation', () => {
  const world = baseWorld();
  let last = null;
  world.hotbarSelectionSnapshot = () => ({ last });
  const notConfirmed = startBedrockOdysseyExecution(world, 'equip_axe_or_craft_one', {}, {});
  assert.equal(notConfirmed.reason, 'confirmation_required');
  const started = startBedrockOdysseyExecution(world, 'equip_axe_or_craft_one', {}, { confirmed: true });
  assert.equal(started.status, 'accepted');
  assert.equal(started.awaitingServerConfirmation, true);
  assert.equal(tickBedrockOdysseyExecution(world).status, 'running');
  last = { status: 'verified', itemName: 'minecraft:iron_axe', slot: 3 };
  const completed = tickBedrockOdysseyExecution(world);
  assert.equal(completed.status, 'completed');
  assert.equal(completed.verified, true);
});

test('cobblestone mining requires a fresh target and only completes after verified inventory pickup', () => {
  const world = baseWorld();
  const position = { x: 1, y: 64, z: 0 };
  world.findNearbyResourceTarget = resource => resource === 'stone' ? position : null;
  const plan = planBedrockOdysseyExecution(world, 'mine_cobblestone', {});
  assert.equal(plan.canStart, true);
  const started = startBedrockOdysseyExecution(world, 'mine_cobblestone', {}, { confirmed: true });
  assert.equal(started.status, 'accepted');
  assert.equal(tickBedrockOdysseyExecution(world).status, 'running');
  world.lastResourceGather = {
    status: 'collected', resource: 'stone', position: { ...position },
    inventoryVerified: true, completedAt: 1500
  };
  const completed = tickBedrockOdysseyExecution(world);
  assert.equal(completed.status, 'completed');
  assert.equal(completed.verified, true);
});

test('cancelling a cobblestone gather stops its resource transaction', () => {
  const world = baseWorld();
  const position = { x: 1, y: 64, z: 0 };
  startBedrockOdysseyExecution(world, 'mine_cobblestone', { position }, { confirmed: true });
  assert.equal(cancelBedrockOdysseyExecution(world, 'test_stop'), true);
  assert.equal(world.cancelledGather, 'test_stop');
  assert.equal(world.breakAborted, 'test_stop');
  assert.equal(tickBedrockOdysseyExecution(world).status, 'cancelled');
});


test('mine_wood_log uses any fresh Bedrock wood family and verifies the inventory pickup', () => {
  const world = baseWorld();
  const position = { x: 1, y: 64, z: 0 };
  world.findNearbyResourceTarget = (resource, options = {}) => {
    assert.equal(resource, 'wood');
    assert.equal(options.blockName, undefined);
    return position;
  };
  world.terrain.blockObservation = () => ({ fresh: true, name: 'minecraft:pale_oak_log' });
  world.startResourceGather = (skillId, target, confirmed) => {
    assert.equal(skillId, 'wood_gathering');
    assert.deepEqual(target, position);
    assert.equal(confirmed, true);
    world.lastResourceGather = {
      status: 'awaiting_server_confirmation', resource: 'wood',
      position: { ...target }, inventoryVerified: false
    };
    return { status: 'accepted', reason: 'wood_gather_started' };
  };
  const plan = planBedrockOdysseyExecution(world, 'mine_wood_log', {});
  assert.equal(plan.canStart, true);
  assert.equal(plan.observedBlock, 'minecraft:pale_oak_log');
  const started = startBedrockOdysseyExecution(world, 'mine_wood_log', {}, { confirmed: true });
  assert.equal(started.status, 'accepted');
  assert.equal(started.observedBlock, 'minecraft:pale_oak_log');
  assert.equal(tickBedrockOdysseyExecution(world).status, 'running');
  world.lastResourceGather = {
    status: 'collected', resource: 'wood', position: { ...position },
    inventoryVerified: true, completedAt: 1500
  };
  const completed = tickBedrockOdysseyExecution(world);
  assert.equal(completed.status, 'completed');
  assert.equal(completed.verified, true);
});

test('mine_wood_log preserves an explicitly selected wood variant', () => {
  const world = baseWorld();
  const position = { x: 1, y: 64, z: 0 };
  world.findNearbyResourceTarget = (resource, options = {}) => {
    assert.equal(options.blockName, 'minecraft:stripped_mangrove_log');
    return position;
  };
  world.terrain.blockObservation = () => ({ fresh: true, name: 'minecraft:stripped_mangrove_log' });
  const plan = planBedrockOdysseyExecution(world, 'mine_wood_log', {
    blockName: 'minecraft:stripped_mangrove_log'
  });
  assert.equal(plan.canStart, true);
  assert.equal(plan.observedBlock, 'minecraft:stripped_mangrove_log');
});

test('stone skills reject unknown targets rather than mining arbitrary blocks', () => {
  const world = baseWorld();
  world.terrain.blockObservation = () => ({ fresh: true, name: 'minecraft:diamond_ore' });
  const plan = planBedrockOdysseyExecution(world, 'mine_cobblestone', {
    position: { x: 1, y: 64, z: 0 }
  });
  assert.equal(plan.canStart, false);
  assert.equal(plan.reason, 'fresh_supported_stone_block_required');
});
