'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { BedrockSkillCoordinator } = require('./bedrock-skill-coordinator.cjs');

test('blackboard artifacts are versioned, dimension-scoped and freshness checked', () => {
  let now = 1000;
  const coordinator = new BedrockSkillCoordinator({ clock: () => now });
  const generation = coordinator.beginObservation({ dimension: 0, observedAt: now });
  assert.equal(generation, 1);
  assert.equal(coordinator.publish('terrain.summary', { known: 12, unknown: 2 },
    { dimension: 0, ttlMs: 500 }).status, 'published');
  assert.equal(coordinator.read('terrain.summary', { dimension: 0, generation: 1 }).status, 'ok');
  assert.equal(coordinator.read('terrain.summary', { dimension: 1 }).reason, 'artifact_dimension_mismatch');
  now += 501;
  assert.equal(coordinator.read('terrain.summary').reason, 'artifact_expired');
});

test('event IDs are idempotent and event storage remains bounded', () => {
  const coordinator = new BedrockSkillCoordinator();
  assert.equal(coordinator.emit('movement.sent', { actionId: 'a' }, { id: 'movement-a' }).status, 'emitted');
  assert.equal(coordinator.emit('movement.sent', { actionId: 'a' }, { id: 'movement-a' }).status, 'duplicate');
  for (let i = 0; i < 120; i++) coordinator.emit('skill.progress', { step: i });
  assert.equal(coordinator.snapshot().pendingEvents, 96);
});

test('skill consumers can poll immutable events by sequence and type', () => {
  const coordinator = new BedrockSkillCoordinator();
  coordinator.emit('world.observed', { dimension: 0 });
  const first = coordinator.readEvents({ limit: 1 })[0];
  coordinator.emit('movement.verified', { skillId: 'automated_jump' });
  const events = coordinator.readEvents({ afterSequence: first.sequence, types: ['movement.verified'] });
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'movement.verified');
  assert.equal(Object.isFrozen(events[0].payload), true);
  assert.throws(() => { events[0].payload.skillId = 'changed'; }, TypeError);
});

test('one action lease is exclusive; safety and manual priorities preempt lower priority work', () => {
  const coordinator = new BedrockSkillCoordinator();
  const navigation = coordinator.acquireActionLease('navigation', { priority: 'navigation', actionId: 'walk' });
  assert.equal(navigation.status, 'acquired');
  assert.equal(coordinator.acquireActionLease('gathering', { priority: 'navigation' }).status, 'busy');
  const safety = coordinator.acquireActionLease('survival_safety', { priority: 'safety', actionId: 'retreat' });
  assert.equal(safety.status, 'acquired');
  assert.equal(coordinator.releaseActionLease('navigation', navigation.lease.token).status, 'ignored');
  const manual = coordinator.acquireActionLease('manual_control', { priority: 'manual', actionId: 'joystick' });
  assert.equal(manual.status, 'acquired');
  assert.equal(coordinator.snapshot().lease.owner, 'manual_control');
  assert.equal(coordinator.releaseActionLease('manual_control', manual.lease.token).status, 'released');
});

test('lease expires and dimension changes invalidate artifacts and active ownership', () => {
  let now = 10;
  const coordinator = new BedrockSkillCoordinator({ clock: () => now, leaseMs: 300 });
  coordinator.beginObservation({ dimension: 0, observedAt: now });
  coordinator.publish('navigation.route', { verified: true }, { ttlMs: 1000 });
  const lease = coordinator.acquireActionLease('gameplay_agent', { priority: 'navigation' });
  now += 301;
  assert.equal(coordinator.acquireActionLease('other', { priority: 'navigation' }).status, 'acquired');
  coordinator.invalidateDimension(1);
  assert.equal(coordinator.read('navigation.route').status, 'missing');
  assert.equal(coordinator.snapshot().dimension, 1);
  assert.equal(coordinator.snapshot().lease, null);
  assert.equal(coordinator.releaseActionLease('gameplay_agent', lease.lease.token).status, 'ignored');
});

test('evidence rejects unsafe objects and outcome records remain measurable', () => {
  const coordinator = new BedrockSkillCoordinator();
  assert.equal(coordinator.publish('bad.value', new Date()).reason, 'evidence_must_be_plain_data');
  assert.equal(coordinator.recordOutcome('automated_jump', 'verified', { mode: 'step_up' }).status, 'recorded');
  assert.equal(coordinator.recordOutcome('automated_jump', 'failed', { reason: 'no_progress' }).outcome.attempts, 2);
  assert.equal(coordinator.snapshot().outcomes.automated_jump.verified, 1);
});

test('generated event IDs participate in duplicate detection and avoid retained explicit IDs', () => {
  const coordinator = new BedrockSkillCoordinator();
  const generated = coordinator.emit('skill.started', {});
  assert.equal(generated.event.id, 'event-1');
  assert.equal(coordinator.emit('skill.replayed', {}, { id: 'event-1' }).status, 'duplicate');

  const other = new BedrockSkillCoordinator();
  assert.equal(other.emit('skill.started', {}, { id: 'event-2' }).status, 'emitted');
  assert.equal(other.emit('skill.progress', {}).event.id, 'event-3');
});

test('event polling returns earliest unread events and eviction releases duplicate IDs', () => {
  const coordinator = new BedrockSkillCoordinator();
  for (let i = 0; i < 40; i++) coordinator.emit('skill.progress', { step: i });
  const firstBatch = coordinator.readEvents({ limit: 32 });
  assert.equal(firstBatch.length, 32);
  assert.equal(firstBatch[0].payload.step, 0);
  assert.equal(firstBatch[31].payload.step, 31);
  const secondBatch = coordinator.readEvents({ afterSequence: firstBatch.at(-1).sequence, limit: 32 });
  assert.deepEqual(secondBatch.map(event => event.payload.step), Array.from({ length: 8 }, (_, i) => i + 32));

  const bounded = new BedrockSkillCoordinator();
  bounded.maxEvents = 2;
  bounded.emit('skill.progress', {}, { id: 'retained-a' });
  bounded.emit('skill.progress', {}, { id: 'retained-b' });
  bounded.emit('skill.progress', {}, { id: 'retained-c' });
  assert.equal(bounded.eventIds.has('retained-a'), false);
  assert.equal(bounded.emit('skill.progress', {}, { id: 'retained-a' }).status, 'emitted');
});
