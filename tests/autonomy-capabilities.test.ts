import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_AUTONOMY_CAPABILITIES,
  missingAutonomyCapabilities,
  assertAutonomySupported,
  autonomyCapabilitySummary,
} from '../src/connection/capabilities.js';

test('default capabilities: all false', () => {
  assert.equal(DEFAULT_AUTONOMY_CAPABILITIES.movement_packets, false);
  assert.equal(DEFAULT_AUTONOMY_CAPABILITIES.position_verification, false);
  assert.equal(DEFAULT_AUTONOMY_CAPABILITIES.chunk_verification, false);
  assert.equal(DEFAULT_AUTONOMY_CAPABILITIES.item_use_packets, false);
});

test('missingAutonomyCapabilities: reports missing', () => {
  const report = {
    ...DEFAULT_AUTONOMY_CAPABILITIES,
    movement_packets: true,
    position_verification: true,
    chunk_verification: true,
  };
  const missing = missingAutonomyCapabilities(report);
  assert.equal(missing.length, 0);
});

test('missingAutonomyCapabilities: movement_packets missing', () => {
  const report = {
    ...DEFAULT_AUTONOMY_CAPABILITIES,
    position_verification: true,
    chunk_verification: true,
  };
  const missing = missingAutonomyCapabilities(report);
  assert.equal(missing.length, 1);
  assert.ok(missing.includes('movement_packets'));
});

test('assertAutonomySupported: throws when missing', () => {
  const report = {
    ...DEFAULT_AUTONOMY_CAPABILITIES,
    position_verification: true,
    chunk_verification: true,
  };
  assert.throws(() => assertAutonomySupported(report), /Autonomy not supported/);
});

test('assertAutonomySupported: does not throw when all present', () => {
  const report = {
    ...DEFAULT_AUTONOMY_CAPABILITIES,
    movement_packets: true,
    position_verification: true,
    chunk_verification: true,
  };
  assert.doesNotThrow(() => assertAutonomySupported(report));
});

test('autonomyCapabilitySummary: counts supported and missing', () => {
  const report = {
    ...DEFAULT_AUTONOMY_CAPABILITIES,
    movement_packets: true,
    position_verification: true,
    chunk_verification: true,
  };
  const summary = autonomyCapabilitySummary(report);
  assert.equal(summary.supported, 3);
  assert.equal(summary.total, 8);
  assert.equal(summary.missing.length, 5);
});
