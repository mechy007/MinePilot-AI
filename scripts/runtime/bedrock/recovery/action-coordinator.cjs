'use strict';

const ID = /^[a-zA-Z0-9_-]{1,64}$/;
const TERMINAL = new Set(['verified', 'not_sent', 'uncertain', 'cancelled']);

class ActionRecoveryCoordinator {
  constructor(options = {}) {
    this.clock = options.clock ?? Date.now;
    this.maxPending = Math.max(8, Math.min(128, options.maxPending ?? 64));
    this.maxHistory = Math.max(16, Math.min(256, options.maxHistory ?? 96));
    this.timeoutMs = Math.max(500, Math.min(120000, options.timeoutMs ?? 12000));
    this.maxRetries = Math.max(0, Math.min(3, options.maxRetries ?? 1));
    this.cooldownMs = Math.max(250, Math.min(30000, options.cooldownMs ?? 1500));
    this.failureThreshold = Math.max(2, Math.min(8, options.failureThreshold ?? 3));
    this.breakerCooldownMs = Math.max(1000, Math.min(120000, options.breakerCooldownMs ?? 15000));
    this.maxRetryKeys = Math.max(16, Math.min(512, options.maxRetryKeys ?? 512));
    this.maxBreakers = Math.max(8, Math.min(512, options.maxBreakers ?? 256));
    this.maxTotalRetryAuthorizations = Math.max(16, Math.min(10000, options.maxTotalRetryAuthorizations ?? 512));
    this.totalRetryAuthorizations = 0;
    this.breakers = new Map();
    this.pending = new Map();
    this.history = [];
    this.retryState = new Map();
  }

  begin(input = {}) {
    const requestId = input.requestId;
    if (typeof requestId !== 'string' || !ID.test(requestId) ||
        typeof input.action !== 'string' || !/^[a-zA-Z0-9_.:-]{1,48}$/.test(input.action))
      return { status: 'rejected', reason: 'invalid_action_recovery_identity' };
    if (this.pending.has(requestId) || this.history.some(item => item.requestId === requestId))
      return { status: 'rejected', reason: 'duplicate_action_recovery_request' };
    this.expire();
    if (this.pending.size >= this.maxPending)
      return { status: 'blocked', reason: 'action_recovery_capacity_reached' };
    const now = this.clock();
    const breaker = this.breakers.get(input.action);
    if (breaker && breaker.failures >= this.failureThreshold) {
      if (now < breaker.openUntil)
        return { status: 'blocked', reason: 'action_circuit_breaker_open', retryAfterMs: breaker.openUntil - now };
      if (breaker.probeActive)
        return { status: 'blocked', reason: 'action_circuit_breaker_probe_in_progress' };
      breaker.probeActive = true;
    }
    const fingerprint = typeof input.preconditionFingerprint === 'string' &&
      input.preconditionFingerprint.length <= 128 ? input.preconditionFingerprint : null;
    const record = {
      requestId, action: input.action, startedAt: now,
      deadline: now + Math.max(500, Math.min(120000, input.timeoutMs ?? this.timeoutMs)),
      delivery: 'unknown', status: 'pending', reason: 'awaiting_dispatch_classification',
      serverAckAt: null, verifiedAt: null, preconditionFingerprint: fingerprint,
      attempt: 1
    };
    this.pending.set(requestId, record);
    return this.view(record);
  }

  markDispatched(requestId, delivery = 'sent') {
    const record = this.pending.get(requestId);
    if (!record || !['sent', 'not_sent', 'unknown'].includes(delivery)) return null;
    record.delivery = delivery;
    record.status = delivery === 'not_sent' ? 'not_sent' : 'awaiting_server';
    record.reason = delivery === 'not_sent' ? 'dispatch_proven_not_sent'
      : delivery === 'sent' ? 'awaiting_server_acknowledgement'
        : 'dispatch_delivery_unknown';
    if (delivery === 'not_sent') this.finish(record);
    return this.view(record);
  }

  acknowledge(requestId, accepted = true, at = this.clock()) {
    const record = this.pending.get(requestId);
    if (!record || !Number.isFinite(at) || at < record.startedAt) return null;
    if (!accepted) {
      record.status = 'uncertain';
      record.reason = 'server_rejected_or_ambiguous_response';
      this.finish(record);
      return this.view(record);
    }
    record.serverAckAt = at;
    record.status = 'awaiting_postcondition';
    record.reason = 'server_acknowledged_waiting_for_verified_postcondition';
    return this.view(record);
  }

  verify(requestId, evidence = {}) {
    const record = this.pending.get(requestId);
    if (!record) return this.findHistory(requestId);
    if (record.serverAckAt !== null && evidence.serverObserved === true && evidence.postconditionVerified === true &&
        Number.isFinite(evidence.observedAt) && evidence.observedAt >= record.serverAckAt) {
      record.status = 'verified';
      record.reason = 'server_observed_postcondition_verified';
      record.verifiedAt = evidence.observedAt;
    } else {
      record.status = 'uncertain';
      record.reason = 'authoritative_postcondition_evidence_missing';
    }
    this.finish(record);
    return this.view(record);
  }

  fail(requestId, evidence = {}) {
    const record = this.pending.get(requestId);
    if (!record) return this.findHistory(requestId);
    record.delivery = evidence.delivery === 'not_sent' ? 'not_sent' : 'unknown';
    record.status = record.delivery === 'not_sent' ? 'not_sent' : 'uncertain';
    record.reason = String(evidence.reason ?? 'action_failed_without_safe_retry_evidence').slice(0, 96);
    this.finish(record);
    return this.view(record);
  }

  retryDecision(requestId, evidence = {}) {
    const record = this.find(requestId);
    if (!record) return { allowed: false, reason: 'action_recovery_record_missing' };
    if (record.status === 'verified') return { allowed: false, reason: 'action_already_verified' };
    if (record.status === 'uncertain' || record.delivery !== 'not_sent' ||
        evidence.delivery !== 'not_sent')
      return { allowed: false, reason: 'ambiguous_or_sent_actions_must_not_be_replayed' };
    if (evidence.preconditionsFresh !== true ||
        typeof evidence.preconditionFingerprint !== 'string' ||
        evidence.preconditionFingerprint !== record.preconditionFingerprint ||
        record.preconditionFingerprint == null)
      return { allowed: false, reason: 'fresh_matching_preconditions_required' };
    if (this.totalRetryAuthorizations >= this.maxTotalRetryAuthorizations)
      return { allowed: false, reason: 'session_safe_retry_budget_exhausted' };
    const key = record.action + ':' + record.preconditionFingerprint;
    const state = this.retryState.get(key) ?? { count: 0, lastAt: -Infinity };
    const now = this.clock();
    if (state.count >= this.maxRetries) return { allowed: false, reason: 'safe_retry_budget_exhausted' };
    if (now - state.lastAt < this.cooldownMs) return { allowed: false, reason: 'safe_retry_cooldown_active' };
    state.count++;
    state.lastAt = now;
    this.totalRetryAuthorizations++;
    if (!this.retryState.has(key) && this.retryState.size >= this.maxRetryKeys)
      this.retryState.delete(this.retryState.keys().next().value);
    this.retryState.set(key, state);
    return { allowed: true, reason: 'known_not_sent_and_preconditions_unchanged',
      attempt: state.count, maxRetries: this.maxRetries };
  }

  cancel(requestId, reason = 'session_or_owner_cancelled') {
    const record = this.pending.get(requestId);
    if (!record) return false;
    record.status = 'cancelled';
    record.reason = String(reason).slice(0, 96);
    this.finish(record);
    return true;
  }

  expire() {
    const now = this.clock();
    for (const record of this.pending.values()) {
      if (now >= record.deadline) {
        record.status = 'uncertain';
        record.reason = record.delivery === 'sent'
          ? 'timeout_after_dispatch_requires_server_reconciliation'
          : 'timeout_with_unknown_delivery_requires_server_reconciliation';
        this.finish(record);
      }
    }
  }

  finish(record) {
    this.pending.delete(record.requestId);
    const breaker = this.breakers.get(record.action);
    if (record.status === 'verified') {
      this.breakers.delete(record.action);
    } else if (record.status === 'uncertain') {
      const next = breaker ?? { failures: 0, openUntil: 0, probeActive: false };
      next.failures++;
      next.probeActive = false;
      if (next.failures >= this.failureThreshold) next.openUntil = this.clock() + this.breakerCooldownMs;
      if (!this.breakers.has(record.action) && this.breakers.size >= this.maxBreakers)
        this.breakers.delete(this.breakers.keys().next().value);
      this.breakers.set(record.action, next);
    } else if (breaker?.probeActive) {
      breaker.probeActive = false;
    }
    this.history.push({ ...record, completedAt: this.clock() });
    if (this.history.length > this.maxHistory) this.history.shift();
  }

  find(requestId) {
    return this.pending.get(requestId) ?? this.findHistory(requestId);
  }
  findHistory(requestId) {
    return this.history.findLast(item => item.requestId === requestId) ?? null;
  }
  view(record) {
    return { requestId: record.requestId, action: record.action, status: record.status,
      reason: record.reason, delivery: record.delivery, serverAckAt: record.serverAckAt,
      verifiedAt: record.verifiedAt, ageMs: Math.max(0, this.clock() - record.startedAt) };
  }
  snapshot() {
    this.expire();
    return { pending: [...this.pending.values()].map(record => this.view(record)),
      recent: this.history.slice(-24).map(record => this.view(record)),
      maxPending: this.maxPending, maxRetries: this.maxRetries,
      retryKeys: this.retryState.size, maxRetryKeys: this.maxRetryKeys,
      totalRetryAuthorizations: this.totalRetryAuthorizations,
      maxTotalRetryAuthorizations: this.maxTotalRetryAuthorizations, maxBreakers: this.maxBreakers, breakers: [...this.breakers.entries()].map(([action,state])=>({action,...state})) };
  }
  clear(reason = 'session_closed') {
    for (const record of [...this.pending.values()]) this.cancel(record.requestId, reason);
    this.retryState.clear();
    this.totalRetryAuthorizations = 0;
    this.breakers.clear();
  }
}

module.exports = { ActionRecoveryCoordinator, TERMINAL };
