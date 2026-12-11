import test from 'node:test';
import assert from 'node:assert/strict';
import { AutonomyEngine } from '../src/autonomy/autonomy-engine.js';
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

test('autonomy engine: start without confirmation is rejected', () => {
  const engine = new AutonomyEngine({ capabilityReport: { movement_packets: true, position_verification: true, chunk_verification: true, item_use_packets: false, block_break_packets: false, block_place_packets: false, inventory_packets: false, combat_packets: false } });
  const result = engine.start({});
  assert.equal(result.status, 'rejected');
  assert.equal(result.reason, 'confirmation_required');
  assert.equal(engine.isActive, false);
});

test('autonomy engine: start with missing capabilities is rejected', () => {
  const engine = new AutonomyEngine({ capabilityReport: { movement_packets: true, position_verification: true, chunk_verification: false, item_use_packets: false, block_break_packets: false, block_place_packets: false, inventory_packets: false, combat_packets: false } });
  const result = engine.start({ confirmed: true });
  assert.equal(result.status, 'rejected');
  assert.ok(result.reason.includes('missing_capabilities'));
  assert.equal(engine.isActive, false);
});

test('autonomy engine: start with all capabilities succeeds', () => {
  const engine = new AutonomyEngine({ capabilityReport: { movement_packets: true, position_verification: true, chunk_verification: true, item_use_packets: true, block_break_packets: false, block_place_packets: false, inventory_packets: false, combat_packets: false } });
  engine.setClient({} as any);
  const result = engine.start({ confirmed: true });
  assert.equal(result.status, 'accepted');
  assert.equal(engine.isActive, true);
  assert.equal(engine.currentPhase, 'observing');
});

test('autonomy engine: stop when not active', () => {
  const engine = new AutonomyEngine();
  const result = engine.stop();
  assert.equal(result.status, 'ok');
  assert.equal(result.reason, 'autonomy_was_not_active');
});

test('autonomy engine: stop when active', () => {
  const engine = new AutonomyEngine({ capabilityReport: { movement_packets: true, position_verification: true, chunk_verification: true, item_use_packets: true, block_break_packets: false, block_place_packets: false, inventory_packets: false, combat_packets: false } });
  engine.setClient({} as any);
  engine.start({ confirmed: true });
  const result = engine.stop('user_stopped');
  assert.equal(result.status, 'ok');
  assert.equal(result.reason, 'autonomy_stopped');
  assert.equal(engine.isActive, false);
  assert.equal(engine.currentPhase, 'stopped');
});

test('autonomy engine: pause and resume', () => {
  const engine = new AutonomyEngine({ capabilityReport: { movement_packets: true, position_verification: true, chunk_verification: true, item_use_packets: true, block_break_packets: false, block_place_packets: false, inventory_packets: false, combat_packets: false } });
  engine.setClient({} as any);
  engine.start({ confirmed: true });
  engine.pause('test_pause');
  assert.equal(engine.currentPhase, 'paused');
  const resumeResult = engine.resume();
  assert.equal(resumeResult.status, 'accepted');
  assert.equal(engine.currentPhase, 'observing');
});

test('autonomy engine: resume when not paused is rejected', () => {
  const engine = new AutonomyEngine();
  const result = engine.resume();
  assert.equal(result.status, 'rejected');
  assert.equal(result.reason, 'autonomy_not_active');
});

test('autonomy engine: snapshot', () => {
  const engine = new AutonomyEngine({ capabilityReport: { movement_packets: true, position_verification: true, chunk_verification: true, item_use_packets: true, block_break_packets: false, block_place_packets: false, inventory_packets: false, combat_packets: false } });
  engine.setClient({} as any);
  engine.start({ confirmed: true, goal: 'explore' });
  const snap = engine.snapshot(world());
  assert.equal(snap.active, true);
  assert.equal(snap.task, 'explore');
  assert.equal(snap.taskStatus, 'running');
  assert.equal(snap.safety.safe, true);
});

test('autonomy engine: missing capabilities list', () => {
  const engine = new AutonomyEngine({ capabilityReport: { movement_packets: false, position_verification: false, chunk_verification: true, item_use_packets: false, block_break_packets: false, block_place_packets: false, inventory_packets: false, combat_packets: false } });
  const missing = engine.missingCapabilities();
  assert.ok(missing.includes('movement_packets'));
  assert.ok(missing.includes('position_verification'));
  assert.ok(missing.includes('item_use_packets'));
  assert.equal(missing.length, 3);
});

test('autonomy engine: capabilities getter', () => {
  const engine = new AutonomyEngine();
  const caps = engine.capabilities;
  assert.equal(caps.movement_packets, false);
  assert.equal(caps.position_verification, false);
});

test('autonomy engine: budget remaining', () => {
  const engine = new AutonomyEngine({ config: { maxRunMs: 10000, maxSteps: 5 } as any });
  const budget = engine.getBudgetRemaining();
  assert.equal(budget.ms, 10000);
  assert.equal(budget.steps, 5);
});

test('autonomy engine: tick when not active returns snapshot', async () => {
  const engine = new AutonomyEngine();
  const snap = await engine.tick(world());
  assert.equal(snap.active, false);
  assert.equal(snap.phase, 'idle');
});

test('autonomy engine: tick pauses on critical health', async () => {
  const engine = new AutonomyEngine({ capabilityReport: { movement_packets: true, position_verification: true, chunk_verification: true, item_use_packets: true, block_break_packets: false, block_place_packets: false, inventory_packets: false, combat_packets: false } });
  engine.setClient({} as any);
  engine.start({ confirmed: true });
  await engine.tick(world({ health: 5 }));
  assert.equal(engine.currentPhase, 'paused');
  assert.ok(engine.currentPhase.startsWith('paused') || engine.currentPhase === 'paused');
});
