import test from 'node:test';
import assert from 'node:assert/strict';
import { SafetyMonitor } from '../src/autonomy/safety-monitor.js';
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

test('safety monitor: safe when all conditions met', () => {
  const monitor = new SafetyMonitor();
  const result = monitor.assess(world());
  assert.equal(result.safe, true);
  assert.equal(result.blockers.length, 0);
});

test('safety monitor: blocks on session closed', () => {
  const monitor = new SafetyMonitor();
  const result = monitor.assess(world({ sessionClosed: true }));
  assert.equal(result.safe, false);
  assert.ok(result.blockers.includes('session_closed'));
});

test('safety monitor: blocks on world not spawned', () => {
  const monitor = new SafetyMonitor();
  const result = monitor.assess(world({ spawned: false }));
  assert.equal(result.safe, false);
  assert.ok(result.blockers.includes('world_not_spawned'));
});

test('safety monitor: blocks on critical health', () => {
  const monitor = new SafetyMonitor();
  const result = monitor.assess(world({ health: 5 }));
  assert.equal(result.safe, false);
  assert.ok(result.blockers.includes('critical_health'));
});

test('safety monitor: blocks on stale position', () => {
  const monitor = new SafetyMonitor({ positionStaleMs: 1000 });
  const result = monitor.assess(world({ positionAgeMs: 5000 }));
  assert.equal(result.safe, false);
  assert.ok(result.blockers.includes('stale_position'));
});

test('safety monitor: blocks on no chunks', () => {
  const monitor = new SafetyMonitor();
  const result = monitor.assess(world({ chunks: 0 }));
  assert.equal(result.safe, false);
  assert.ok(result.blockers.includes('no_chunks'));
});

test('safety monitor: blocks on safety hold', () => {
  const monitor = new SafetyMonitor();
  const result = monitor.assess(world({ safetyHold: true }));
  assert.equal(result.safe, false);
  assert.ok(result.blockers.includes('safety_hold'));
});

test('safety monitor: blocks on movement unavailable', () => {
  const monitor = new SafetyMonitor();
  const result = monitor.assess(world({ movementAuthority: 0 }));
  assert.equal(result.safe, false);
  assert.ok(result.blockers.includes('movement_unavailable'));
});

test('safety monitor: detects low hunger', () => {
  const monitor = new SafetyMonitor();
  assert.equal(monitor.needsFood(world({ hunger: 5 })), true);
  assert.equal(monitor.needsFood(world({ hunger: 15 })), false);
});

test('safety monitor: detects low air', () => {
  const monitor = new SafetyMonitor();
  assert.equal(monitor.needsAir(world({ air: 3 })), true);
  assert.equal(monitor.needsAir(world({ air: 10 })), false);
});

test('safety monitor: tracks critical state transitions', () => {
  const monitor = new SafetyMonitor();
  assert.equal(monitor.isCritical, false);
  monitor.assess(world({ health: 5 }));
  assert.equal(monitor.isCritical, true);
  monitor.assess(world({ health: 20 }));
  assert.equal(monitor.isCritical, false);
});

test('safety monitor: reset clears critical state', () => {
  const monitor = new SafetyMonitor();
  monitor.assess(world({ health: 5 }));
  assert.equal(monitor.isCritical, true);
  monitor.reset();
  assert.equal(monitor.isCritical, false);
});
