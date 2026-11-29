'use strict';

// Shared, Bedrock-native coordination primitives. This module stores bounded,
// versioned evidence and arbitrates action ownership; it never sends packets or
// performs gameplay actions itself.
const PRIORITY = Object.freeze({ background: 10, navigation: 30, safety: 80, manual: 100 });
const KEY = /^[a-z][a-z0-9_.-]{0,63}$/;
const OWNER = /^[a-z][a-z0-9_.-]{0,63}$/;

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function getBedrockSkillCoordinator(world, options = {}) {
  if (world?.skillCoordinator &&
      typeof world.skillCoordinator.publish === 'function' &&
      typeof world.skillCoordinator.emit === 'function' &&
      typeof world.skillCoordinator.acquireActionLease === 'function')
    return world.skillCoordinator;
  const coordinator = new BedrockSkillCoordinator({ clock: options.clock ?? world?.clock ?? Date.now });
  try { if (world && typeof world === 'object') world.skillCoordinator = coordinator; }
  catch { return coordinator; }
  return coordinator;
}

function cloneEvidence(value, depth = 0) {
  if (depth > 5) throw new TypeError('evidence_too_deep');
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('evidence_number_not_finite');
    return value;
  }
  if (typeof value === 'string') {
    if (value.length > 256) throw new TypeError('evidence_string_too_long');
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length > 128) throw new TypeError('evidence_array_too_large');
    return value.map(item => cloneEvidence(item, depth + 1));
  }
  if (!value || typeof value !== 'object' ||
      Object.getPrototypeOf(value) !== Object.prototype)
    throw new TypeError('evidence_must_be_plain_data');
  const entries = Object.entries(value);
  if (entries.length > 64) throw new TypeError('evidence_object_too_large');
  const result = {};
  for (const [key, item] of entries) {
    if (!/^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/.test(key))
      throw new TypeError('evidence_key_invalid');
    result[key] = cloneEvidence(item, depth + 1);
  }
  return result;
}

class BedrockSkillCoordinator {
  constructor(options = {}) {
    this.clock = options.clock ?? Date.now;
    this.leaseMs = Number.isFinite(options.leaseMs)
      ? Math.max(250, Math.min(15000, Math.round(options.leaseMs))) : 7000;
    this.maxArtifacts = 64;
    this.maxEvents = 96;
    this.maxOutcomes = 48;
    this.sequence = 0;
    this.generation = 0;
    this.dimension = null;
    this.artifacts = new Map();
    this.events = [];
    this.eventIds = new Set();
    this.outcomes = new Map();
    this.lease = null;
  }

  beginObservation({ dimension, observedAt = this.clock() } = {}) {
    if (!Number.isInteger(dimension) || !Number.isFinite(observedAt))
      return { status: 'rejected', reason: 'observation_context_invalid' };
    if (this.dimension !== dimension) {
      this.invalidateDimension(dimension);
      this.dimension = dimension;
    }
    this.generation += 1;
    this.publish('observation.context', { generation: this.generation, dimension, observedAt },
      { dimension, observedAt, ttlMs: 15000, source: 'bedrock_world' });
    return this.generation;
  }

  publish(key, value, options = {}) {
    if (typeof key !== 'string' || !KEY.test(key))
      return { status: 'rejected', reason: 'artifact_key_invalid' };
    const now = this.clock();
    const observedAt = Number.isFinite(options.observedAt) ? options.observedAt : now;
    const ttlMs = Number.isFinite(options.ttlMs)
      ? Math.max(0, Math.min(60000, options.ttlMs)) : 5000;
    if (observedAt > now || now - observedAt > 60000)
      return { status: 'rejected', reason: 'artifact_timestamp_invalid' };
    let data;
    try { data = cloneEvidence(value); }
    catch (error) { return { status: 'rejected', reason: error.message }; }
    const artifact = Object.freeze({
      key, value: deepFreeze(data), sequence: ++this.sequence,
      generation: this.generation, dimension: options.dimension ?? this.dimension,
      observedAt, expiresAt: observedAt + ttlMs,
      source: typeof options.source === 'string' ? options.source.slice(0, 64) : 'skill'
    });
    this.artifacts.delete(key);
    this.artifacts.set(key, artifact);
    while (this.artifacts.size > this.maxArtifacts)
      this.artifacts.delete(this.artifacts.keys().next().value);
    return { status: 'published', artifact };
  }

  read(key, options = {}) {
    const artifact = this.artifacts.get(key);
    if (!artifact) return { status: 'missing', reason: 'artifact_not_found' };
    const now = this.clock();
    if (now < artifact.observedAt || now > artifact.expiresAt)
      return { status: 'stale', reason: 'artifact_expired' };
    if (options.dimension != null && artifact.dimension !== options.dimension)
      return { status: 'stale', reason: 'artifact_dimension_mismatch' };
    if (options.generation != null && artifact.generation !== options.generation)
      return { status: 'stale', reason: 'artifact_generation_mismatch' };
    if (Number.isFinite(options.maxAgeMs) && now - artifact.observedAt > options.maxAgeMs)
      return { status: 'stale', reason: 'artifact_too_old' };
    return { status: 'ok', artifact };
  }

  emit(type, payload = {}, options = {}) {
    if (typeof type !== 'string' || !KEY.test(type))
      return { status: 'rejected', reason: 'event_type_invalid' };
    let id = typeof options.id === 'string' && options.id.length <= 128
      ? options.id : null;
    if (id && this.eventIds.has(id)) return { status: 'duplicate', reason: 'event_already_seen' };
    if (!id) {
      let candidateSequence = this.sequence + 1;
      id = 'event-' + candidateSequence;
      while (this.eventIds.has(id)) id = 'event-' + (++candidateSequence);
    }
    let data;
    try { data = cloneEvidence(payload); }
    catch (error) { return { status: 'rejected', reason: error.message }; }
    const event = Object.freeze({
      id: id ?? 'event-' + (this.sequence + 1), type, payload: deepFreeze(data),
      sequence: ++this.sequence, generation: this.generation, at: this.clock()
    });
    this.events.push(event);
    this.eventIds.add(event.id);
    while (this.events.length > this.maxEvents) {
      const removed = this.events.shift();
      if (removed?.id) this.eventIds.delete(removed.id);
    }
    return { status: 'emitted', event };
  }

  readEvents(options = {}) {
    const afterSequence = Number.isSafeInteger(options.afterSequence)
      ? Math.max(0, options.afterSequence) : 0;
    const allowedTypes = Array.isArray(options.types)
      ? new Set(options.types.filter(type => typeof type === 'string' && KEY.test(type)))
      : null;
    const limit = Number.isFinite(options.limit)
      ? Math.max(1, Math.min(this.maxEvents, Math.round(options.limit))) : 32;
    return this.events.filter(event => event.sequence > afterSequence &&
      (!allowedTypes || allowedTypes.has(event.type))).slice(0, limit);
  }

  acquireActionLease(owner, options = {}) {
    if (typeof owner !== 'string' || !OWNER.test(owner))
      return { status: 'rejected', reason: 'action_owner_invalid' };
    const priority = typeof options.priority === 'number'
      ? options.priority : PRIORITY[options.priority ?? 'navigation'];
    if (!Number.isFinite(priority) || priority < 0 || priority > 100)
      return { status: 'rejected', reason: 'action_priority_invalid' };
    const now = this.clock();
    if (this.lease && now >= this.lease.expiresAt) {
      this.emit('action.lease_expired', { owner: this.lease.owner, actionId: this.lease.actionId });
      this.lease = null;
    }
    if (this.lease && this.lease.owner !== owner) {
      if (priority <= this.lease.priority)
        return { status: 'busy', reason: 'action_lease_owned', owner: this.lease.owner };
      const previous = this.lease;
      this.lease = null;
      this.emit('action.preempted', {
        previousOwner: previous.owner, nextOwner: owner,
        previousActionId: previous.actionId, nextActionId: options.actionId ?? null
      });
    }
    const token = this.lease?.owner === owner ? this.lease.token : 'lease-' + (++this.sequence);
    this.lease = {
      owner, token, priority, actionId: typeof options.actionId === 'string'
        ? options.actionId.slice(0, 128) : null,
      acquiredAt: this.lease?.owner === owner ? this.lease.acquiredAt : now,
      expiresAt: now + (Number.isFinite(options.ttlMs)
        ? Math.max(250, Math.min(15000, options.ttlMs)) : this.leaseMs)
    };
    return { status: 'acquired', lease: { ...this.lease } };
  }

  heartbeatActionLease(owner, token, ttlMs = this.leaseMs) {
    if (!this.lease || this.lease.owner !== owner || this.lease.token !== token)
      return { status: 'rejected', reason: 'action_lease_not_owned' };
    this.lease.expiresAt = this.clock() + Math.max(250, Math.min(15000, ttlMs));
    return { status: 'renewed', lease: { ...this.lease } };
  }

  releaseActionLease(owner, token, reason = 'action_complete') {
    if (!this.lease || this.lease.owner !== owner ||
        (token != null && this.lease.token !== token))
      return { status: 'ignored', reason: 'action_lease_not_owned' };
    const released = this.lease;
    this.lease = null;
    this.emit('action.released', { owner, actionId: released.actionId, reason });
    return { status: 'released', owner, reason };
  }

  recordOutcome(skillId, outcome, detail = {}) {
    if (typeof skillId !== 'string' || !KEY.test(skillId) ||
        !['verified', 'failed', 'interrupted'].includes(outcome))
      return { status: 'rejected', reason: 'skill_outcome_invalid' };
    const current = this.outcomes.get(skillId) ?? { attempts: 0, verified: 0, failed: 0, interrupted: 0 };
    current.attempts += 1;
    current[outcome] += 1;
    current.lastOutcome = outcome;
    current.lastAt = this.clock();
    current.lastDetail = cloneEvidence(detail);
    this.outcomes.delete(skillId);
    this.outcomes.set(skillId, current);
    while (this.outcomes.size > this.maxOutcomes)
      this.outcomes.delete(this.outcomes.keys().next().value);
    this.emit('skill.outcome', { skillId, outcome, ...detail });
    return { status: 'recorded', outcome: { ...current } };
  }

  invalidateDimension(nextDimension = null) {
    this.artifacts.clear();
    this.generation = 0;
    this.dimension = nextDimension;
    if (this.lease) {
      const lease = this.lease;
      this.lease = null;
      this.emit('action.invalidated', { owner: lease.owner, reason: 'dimension_changed' });
    }
    this.emit('observation.invalidated', { dimension: nextDimension });
  }

  snapshot() {
    const now = this.clock();
    const artifacts = [...this.artifacts.values()].filter(item =>
      now >= item.observedAt && now <= item.expiresAt).map(item => ({
        key: item.key, sequence: item.sequence, generation: item.generation,
        dimension: item.dimension, observedAt: item.observedAt, expiresAt: item.expiresAt,
        source: item.source
      }));
    return {
      version: 'minepilot.bedrock-skill-coordinator.v1',
      generation: this.generation, dimension: this.dimension,
      artifactCount: artifacts.length, artifacts,
      pendingEvents: this.events.length,
      lease: this.lease && now < this.lease.expiresAt ? { ...this.lease } : null,
      outcomes: Object.fromEntries([...this.outcomes].map(([key, value]) => [key, { ...value }]))
    };
  }
}

module.exports = { BedrockSkillCoordinator, PRIORITY, getBedrockSkillCoordinator };
