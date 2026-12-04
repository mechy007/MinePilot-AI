'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { BedrockActionTimeManager, ACTION_TARGETS, DEFAULT_TARGET_MS } =
  require('./bedrock-action-time-manager.cjs');

test('basic actions receive explicit targets and unknown actions default to three seconds', () => {
  const manager = new BedrockActionTimeManager();
  assert.equal(manager.targetFor('place_block'), 3000);
  assert.equal(manager.targetFor('break_block'), 3000);
  assert.equal(manager.targetFor('manual_move'), 500);
  assert.equal(manager.targetFor('open_container'), 2000);
  assert.equal(manager.targetFor('future_basic_action'), DEFAULT_TARGET_MS);
  assert.equal(ACTION_TARGETS.attack, 500);
});

test('tracks local dispatch separately from server acknowledgement', () => {
  let now = 100;
  const manager = new BedrockActionTimeManager({ clock: () => now });
  manager.begin('place-1', 'place_block');
  now = 135;
  manager.markDispatched('place-1');
  now = 410;
  const result = manager.complete('place-1', { status: 'ok', serverConfirmed: true });
  assert.equal(result.localExecutionMs, 35);
  assert.equal(result.serverAckMs, 275);
  assert.equal(result.elapsedMs, 310);
  assert.equal(result.withinTarget, true);
  assert.equal(result.serverConfirmed, true);
});

test('acknowledgements and verified postconditions are counted separately', () => {
  let now = 100;
  const manager = new BedrockActionTimeManager({ clock: () => now });
  manager.begin('ack-unverified', 'break_block');
  now = 110;
  manager.markDispatched('ack-unverified');
  now = 210;
  manager.complete('ack-unverified', {
    status: 'unverified', serverAckAt: 190, serverConfirmed: false
  });

  manager.begin('ack-verified', 'break_block');
  now = 220;
  manager.markDispatched('ack-verified');
  now = 320;
  manager.complete('ack-verified', {
    status: 'ok', serverAckAt: 300, serverConfirmed: true
  });

  const summary = manager.snapshot().byAction.break_block;
  assert.equal(summary.serverConfirmed, 1);
  assert.equal(summary.serverAckSamples, 2);
  assert.equal(summary.averageServerAckMs, 80);
});

test('reports target overruns without cancelling the action', () => {
  let now = 0;
  const manager = new BedrockActionTimeManager({ clock: () => now });
  manager.begin('mine-1', 'break_block');
  now = 3500;
  manager.markDispatched('mine-1');
  now = 4100;
  const result = manager.complete('mine-1', { status: 'ok', serverConfirmed: true });
  assert.equal(result.status, 'ok');
  assert.equal(result.withinTarget, false);
  assert.equal(result.overTargetMs, 1100);
  assert.equal(manager.snapshot().overTargetCount, 1);
});

test('bounds retained telemetry and pending requests', () => {
  let now = 0;
  const manager = new BedrockActionTimeManager({ clock: () => now, maxRecords: 16 });
  for (let i = 0; i < 20; i++) {
    const id = 'r' + i;
    manager.begin(id, 'manual_move');
    now += 10;
    manager.markDispatched(id);
    manager.complete(id, { status: 'ok' });
  }
  assert.equal(manager.snapshot().completedCount, 16);
  assert.equal(manager.snapshot().recent.length, 16);
});


test('composite workflows are measured but are not incorrectly given a three-second total deadline', () => {
  let now = 0;
  const manager = new BedrockActionTimeManager({ clock: () => now });
  manager.begin('workflow-1', 'native_skill_start');
  now = 12000;
  manager.markDispatched('workflow-1');
  now = 24000;
  const result = manager.complete('workflow-1', { status: 'completed' });
  assert.equal(result.targetMs, null);
  assert.equal(result.withinTarget, null);
  assert.equal(manager.snapshot().unbudgetedCount, 1);
  assert.equal(manager.snapshot().overTargetCount, 0);
});

test('invalid request identifiers are ignored safely', () => {
  const manager = new BedrockActionTimeManager();
  assert.equal(manager.begin('../bad', 'place_block'), null);
  assert.equal(manager.complete('../bad', { status: 'ok' }), null);
});
