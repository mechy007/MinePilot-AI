import test from 'node:test';
import assert from 'node:assert/strict';
import { TaskExecutor } from '../src/autonomy/task-executor.js';
import { MovementExecutor } from '../src/autonomy/movement-executor.js';
import { ActionExecutor } from '../src/autonomy/action-executor.js';
import { decideGameplay } from '../src/gameplay/companion-engine.js';
import type { AutonomyWorld } from '../src/autonomy/types.js';

function world(overrides: Partial<AutonomyWorld> = {}): AutonomyWorld {
  return {
    spawned: true,
    position: { x: 0, y: 64, z: 0 },
    dimension: 0,
    chunks: 8,
    health: 20,
    maxHealth: 20,
    hunger: 20,
    movementAuthority: 2,
    positionAgeMs: 100,
    positionUsable: true,
    safetyHold: false,
    sessionClosed: false,
    ...overrides,
  };
}

test('task executor: start and get task', () => {
  const movement = new MovementExecutor({ legacyMovePlayerAllowed: true });
  const action = new ActionExecutor();
  const executor = new TaskExecutor(movement, action);
  const task = executor.startTask('go_to', world());
  assert.equal(task.type, 'go_to');
  assert.equal(task.status, 'running');
  const retrieved = executor.getTask();
  assert.equal(retrieved?.type, 'go_to');
  assert.equal(retrieved?.status, 'running');
});

test('task executor: cancel task', () => {
  const movement = new MovementExecutor({ legacyMovePlayerAllowed: true });
  const action = new ActionExecutor();
  const executor = new TaskExecutor(movement, action);
  executor.startTask('go_to', world());
  executor.cancelTask('user_stopped');
  const task = executor.getTask();
  assert.equal(task?.status, 'cancelled');
  assert.equal(task?.reason, 'user_stopped');
});

test('task executor: set task from decision', () => {
  const movement = new MovementExecutor({ legacyMovePlayerAllowed: true });
  const action = new ActionExecutor();
  const executor = new TaskExecutor(movement, action);
  const decision = decideGameplay(
    { position: { x: 0, y: 64, z: 0 }, health: 20, hunger: 20 },
    { type: 'go_to', position: { x: 10, y: 64, z: 10 } },
  );
  const task = executor.setTaskFromDecision(decision, world());
  assert.equal(task.type, 'go_to');
  assert.equal(task.reason, 'navigating_to_position');
});

test('task executor: execute tick with no task', async () => {
  const movement = new MovementExecutor({ legacyMovePlayerAllowed: true });
  const action = new ActionExecutor();
  const executor = new TaskExecutor(movement, action);
  const decision = decideGameplay(
    { position: { x: 0, y: 64, z: 0 }, health: 20, hunger: 20 },
    { type: 'idle' },
  );
  const client = null as any;
  const signal = new AbortController().signal;
  const result = executor.executeTick(
    world(), decision, client, signal, { x: 0, y: 64, z: 0 },
  );
  assert.equal(result.completed, false);
  assert.equal(result.shouldContinue, false);
  assert.equal(result.task.type, 'explore');
  assert.equal(result.task.status, 'idle');
});

test('task executor: go_to task completes when at target', async () => {
  const movement = new MovementExecutor({ legacyMovePlayerAllowed: true });
  const action = new ActionExecutor();
  const executor = new TaskExecutor(movement, action);
  executor.startTask('go_to', world({ position: { x: 10, y: 64, z: 10 } }));
  const decision = decideGameplay(
    { position: { x: 10, y: 64, z: 10 }, health: 20, hunger: 20 },
    { type: 'go_to', position: { x: 10, y: 64, z: 10 } },
  );
  const client = null as any;
  const signal = new AbortController().signal;
  const result = executor.executeTick(
    world({ position: { x: 10, y: 64, z: 10 } }), decision, client, signal, { x: 10, y: 64, z: 10 },
  );
  assert.equal(result.task.status, 'completed');
  assert.equal(result.completed, true);
});

test('task executor: snapshot', () => {
  const movement = new MovementExecutor({ legacyMovePlayerAllowed: true });
  const action = new ActionExecutor();
  const executor = new TaskExecutor(movement, action);
  executor.startTask('go_to', world());
  const snap = executor.snapshot();
  assert.equal(snap.task?.type, 'go_to');
  assert.equal(snap.task?.status, 'running');
  assert.equal(snap.safety.safe, true);
});
