'use strict';
const { VisualPerception } = require('./perception.cjs');
const { evaluateVisualSafety } = require('./fast-decision.cjs');

function createVisualIntelligence(options = {}) {
  const perception = new VisualPerception(options);
  let lastDecision = { action: 'none', reason: 'awaiting_visual_observation', latencyClass: 'local_cached' };
  let lastDecisionAt = null;
  let closed = false;
  return {
    ingest(batch, context = {}) {
      if (closed) return { status: 'rejected', reason: 'vision_session_closed' };
      const result = perception.ingest(batch, context);
      if (result.status !== 'accepted') return result;
      const now = options.clock?.() ?? Date.now();
      const start = typeof performance !== 'undefined' ? performance.now() : 0;
      lastDecision = evaluateVisualSafety(result.snapshot, { now });
      const end = typeof performance !== 'undefined' ? performance.now() : start;
      lastDecision = { ...lastDecision, decisionTimeMs: Math.max(0, end - start) };
      lastDecisionAt = now;
      return { status: 'accepted', snapshot: result.snapshot, decision: { ...lastDecision } };
    },
    ingestSegmentation(batch) {
      if (closed) return { status: 'rejected', reason: 'vision_session_closed' };
      return perception.ingestSegmentation(batch);
    },
    snapshot() {
      return {
        ...perception.snapshot(),
        lastDecision: { ...lastDecision },
        lastDecisionAt
      };
    },
    close() {
      if (closed) return;
      closed = true;
      perception.close();
      lastDecision = { action: 'none', reason: 'session_closed', latencyClass: 'local_cached' };
      lastDecisionAt = null;
    }
  };
}
module.exports = { createVisualIntelligence };
