'use strict';

const DEFAULT_TARGET_MS = 3000;
const COMPOSITE_ACTIONS = new Set(['native_skill_start', 'agent_start', 'learning_start', 'workflow']);
const ACTION_TARGETS = Object.freeze({
  manual_move: 500, manual_stop: 500, stop_movement: 500,
  sprint: 500, jump: 500, look: 300, rotate: 300,
  select_hotbar_item: 500, equip_item: 1000,
  pick_up_item: 2000, collect_item: 2000,
  open_container: 2000, interact_with_block: 2000,
  eat_food: 3000, place_block: 3000, break_block: 3000,
  mine_block: 3000, attack: 500, drop_item: 1000
});

function percentile(values, fraction) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)];
}

class BedrockActionTimeManager {
  constructor(options = {}) {
    this.clock = options.clock ?? Date.now;
    this.maxRecords = Number.isInteger(options.maxRecords)
      ? Math.max(16, Math.min(512, options.maxRecords)) : 128;
    this.pending = new Map();
    this.records = [];
    this.lastByRequest = new Map();
  }
  targetFor(action) {
    if (COMPOSITE_ACTIONS.has(action)) return null;
    return ACTION_TARGETS[action] ?? DEFAULT_TARGET_MS;
  }
  begin(requestId, action) {
    if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(requestId)) return null;
    const startedAt = this.clock();
    const record = { requestId, action: typeof action === 'string' ? action.slice(0, 48) : 'unknown',
      targetMs: this.targetFor(action), startedAt, dispatchedAt: null };
    this.pending.set(requestId, record);
    while (this.pending.size > 64) this.pending.delete(this.pending.keys().next().value);
    return { ...record };
  }
  markDispatched(requestId, at = this.clock()) {
    const record = this.pending.get(requestId);
    if (!record) return null;
    record.dispatchedAt = Number.isFinite(at) ? at : this.clock();
    return { ...record, localExecutionMs: Math.max(0, record.dispatchedAt - record.startedAt) };
  }
  complete(requestId, outcome = {}) {
    const pending = this.pending.get(requestId);
    if (!pending) return this.lastByRequest.get(requestId) ?? null;
    const completedAt = Number.isFinite(outcome.completedAt) ? outcome.completedAt : this.clock();
    const dispatchAt = pending.dispatchedAt ?? completedAt;
    const localExecutionMs = Math.max(0, dispatchAt - pending.startedAt);
    const elapsedMs = Math.max(0, completedAt - pending.startedAt);
    const serverAckAt = Number.isFinite(outcome.serverAckAt) ? outcome.serverAckAt :
      outcome.serverConfirmed === true ? completedAt : null;
    const result = {
      requestId, action: pending.action, status: typeof outcome.status === 'string' ? outcome.status.slice(0, 24) : 'completed',
      targetMs: pending.targetMs, localExecutionMs, elapsedMs,
      serverAckMs: serverAckAt == null ? null : Math.max(0, serverAckAt - dispatchAt),
      serverConfirmed: outcome.serverConfirmed === true,
      withinTarget: pending.targetMs == null ? null : elapsedMs <= pending.targetMs,
      overTargetMs: pending.targetMs == null ? null : Math.max(0, elapsedMs - pending.targetMs),
      startedAt: pending.startedAt, completedAt
    };
    this.pending.delete(requestId);
    this.records.push(result);
    if (this.records.length > this.maxRecords) this.records.shift();
    this.lastByRequest.set(requestId, result);
    while (this.lastByRequest.size > 64) this.lastByRequest.delete(this.lastByRequest.keys().next().value);
    return { ...result };
  }
  snapshot() {
    const byAction = {};
    for (const record of this.records) {
      const entry = byAction[record.action] ??= { count: 0, withinTarget: 0, overTarget: 0,
        averageMs: 0, p95Ms: null, averageServerAckMs: null,
        serverConfirmed: 0, serverAckSamples: 0, samples: [] };
      entry.count++;
      if (record.withinTarget === true) entry.withinTarget++;
      else if (record.withinTarget === false) entry.overTarget++;
      entry.averageMs += record.elapsedMs;
      entry.samples.push(record.elapsedMs);
      if (record.serverConfirmed === true) entry.serverConfirmed++;
      if (record.serverAckMs != null) {
        entry.averageServerAckMs = (entry.averageServerAckMs ?? 0) + record.serverAckMs;
        entry.serverAckSamples++;
      }
    }
    for (const entry of Object.values(byAction)) {
      entry.averageMs = Math.round(entry.averageMs / entry.count);
      entry.p95Ms = percentile(entry.samples, 0.95);
      delete entry.samples;
      if (entry.serverAckSamples) entry.averageServerAckMs =
        Math.round(entry.averageServerAckMs / entry.serverAckSamples);
      else entry.averageServerAckMs = null;
    }
    return {
      version: 'minepilot.bedrock-action-time.v1',
      defaultTargetMs: DEFAULT_TARGET_MS,
      pending: [...this.pending.values()].map(item => ({
        requestId: item.requestId, action: item.action, targetMs: item.targetMs,
        elapsedMs: Math.max(0, this.clock() - item.startedAt),
        dispatched: item.dispatchedAt != null
      })),
      completedCount: this.records.length,
      withinTargetCount: this.records.filter(item => item.withinTarget === true).length,
      overTargetCount: this.records.filter(item => item.withinTarget === false).length,
      unbudgetedCount: this.records.filter(item => item.withinTarget == null).length,
      byAction,
      recent: this.records.slice(-16).map(item => ({ ...item }))
    };
  }
}

module.exports = { BedrockActionTimeManager, ACTION_TARGETS, COMPOSITE_ACTIONS, DEFAULT_TARGET_MS };
