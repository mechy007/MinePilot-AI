import test from 'node:test';
import assert from 'node:assert/strict';
import { MovementExecutor, intentToAutonomyActions } from '../src/autonomy/movement-executor.js';
import type { AutonomyAction } from '../src/autonomy/types.js';

test('movement executor: rejects without legacy permission', () => {
  const exec = new MovementExecutor({ legacyMovePlayerAllowed: false });
  const client = {} as any;
  const signal = new AbortController().signal;
  const result = exec.executeMove(client, { x: 10, y: 64, z: 0 }, { x: 0, y: 64, z: 0 }, signal);
  assert.equal(result.status, 'rejected');
  assert.ok(result.reason.includes('unverified'));
});

test('movement executor: accepts with legacy permission', () => {
  const exec = new MovementExecutor({ legacyMovePlayerAllowed: true });
  const client = { queue: () => {} } as any;
  const signal = new AbortController().signal;
  const result = exec.executeMove(client, { x: 10, y: 64, z: 0 }, { x: 0, y: 64, z: 0 }, signal);
  assert.equal(result.status, 'accepted');
});

test('movement executor: cancelled signal', () => {
  const exec = new MovementExecutor({ legacyMovePlayerAllowed: true });
  const client = { queue: () => {} } as any;
  const controller = new AbortController();
  controller.abort();
  const result = exec.executeMove(client, { x: 10, y: 64, z: 0 }, { x: 0, y: 64, z: 0 }, controller.signal);
  assert.equal(result.status, 'cancelled');
});

test('movement executor: already at target', () => {
  const exec = new MovementExecutor({ legacyMovePlayerAllowed: true });
  const client = { queue: () => {} } as any;
  const signal = new AbortController().signal;
  const result = exec.executeMove(client, { x: 0, y: 64, z: 0 }, { x: 0, y: 64, z: 0 }, signal);
  assert.equal(result.status, 'accepted');
  assert.equal(result.position.x, 0);
});

test('intentToAutonomyActions: move intent', () => {
  const actions = intentToAutonomyActions({
    type: 'move',
    toward: { x: 5, y: 64, z: 5 },
    sprint: true,
    jump: false,
  });
  assert.equal(actions.length, 1);
  assert.equal(actions[0].type, 'move');
  assert.equal(actions[0].sprint, true);
  assert.equal(actions[0].jump, false);
});

test('intentToAutonomyActions: stop intent', () => {
  const actions = intentToAutonomyActions({
    type: 'stop',
    reason: 'danger',
  });
  assert.equal(actions.length, 1);
  assert.equal(actions[0].type, 'stop');
  assert.equal(actions[0].reason, 'danger');
});

test('intentToAutonomyActions: request_action intent', () => {
  const actions = intentToAutonomyActions({
    type: 'request_action',
    action: 'eat',
    target: 'minecraft:bread',
    count: 1,
  });
  assert.equal(actions.length, 1);
  assert.equal(actions[0].type, 'eat');
  assert.equal(actions[0].target, 'minecraft:bread');
  assert.equal(actions[0].count, 1);
});

test('intentToAutonomyActions: await_world intent', () => {
  const actions = intentToAutonomyActions({
    type: 'await_world',
    reason: 'no_position',
  });
  assert.equal(actions.length, 1);
  assert.equal(actions[0].type, 'await_world');
  assert.equal(actions[0].reason, 'no_position');
});

test('intentToAutonomyActions: unknown intent returns empty', () => {
  const actions = intentToAutonomyActions({ type: 'unknown' as any });
  assert.equal(actions.length, 0);
});
