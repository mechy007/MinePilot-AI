'use strict';

const ALLOWED_INTENTS = new Set([
  'survive', 'explore', 'follow', 'return_home', 'gather',
  'build_preview', 'craft_preview', 'farm_preview', 'pause', 'observe'
]);

function validatePlan(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (Object.keys(value).sort().join(',') !== 'confidence,intent,reason') return null;
  if (!ALLOWED_INTENTS.has(value.intent)) return null;
  if (typeof value.reason !== 'string' || value.reason.trim().length < 1 ||
      value.reason.length > 180 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value.reason)) return null;
  if (!Number.isFinite(value.confidence) || value.confidence < 0 || value.confidence > 1) return null;
  return { intent: value.intent, reason: value.reason.trim(), confidence: value.confidence };
}

function fingerprint(world) {
  const position = world?.position ?? {};
  const coarse = key => Number.isFinite(position[key]) ? Math.floor(position[key] / 8) : null;
  return JSON.stringify({
    spawned: world?.spawned === true,
    dimension: world?.dimension ?? null,
    region: [coarse('x'), coarse('y'), coarse('z')],
    health: Number.isFinite(world?.health) ? Math.floor(world.health / 4) : null,
    hunger: Number.isFinite(world?.hunger) ? Math.floor(world.hunger / 4) : null,
    air: Number.isFinite(world?.air) ? Math.floor(world.air / 4) : null,
    hostiles: Math.min(8, Math.max(0, world?.hostileCount ?? 0)),
    drops: Math.min(8, Math.max(0, world?.nearbyDropCount ?? 0)),
    terrainReady: world?.terrainReady === true,
    safetyHold: world?.safetyHold === true,
    positionFresh: world?.positionFresh === true,
    agentGoal: world?.agent?.goal ?? 'none',
    agentPhase: world?.agent?.phase ?? 'idle',
    agentActive: world?.agent?.active === true,
    selectedFollow: world?.selectedFollow === true,
    homeKnown: world?.homeKnown === true,
    selectedGather: world?.selectedGather === true,
    task: world?.taskStatus ?? 'none',
    learnedTasks: Array.isArray(world?.skillMemory?.learnedTasks)
      ? world.skillMemory.learnedTasks.slice(0, 8) : [],
    learningSteps: Number.isInteger(world?.skillMemory?.totalServerVerifiedSteps)
      ? world.skillMemory.totalServerVerifiedSteps : 0,
    latestLearningOutcome: Array.isArray(world?.skillMemory?.recentRuns) && world.skillMemory.recentRuns.length
      ? world.skillMemory.recentRuns[world.skillMemory.recentRuns.length - 1].outcome : 'none',
    perceptionState: world?.perception?.state ?? 'unknown',
    nearestHostileBucket: Number.isFinite(world?.perception?.closestHostileDistance)
      ? Math.floor(world.perception.closestHostileDistance / 4) : null,
    awareness: {
      status: world?.perception?.worldAwareness?.status ?? 'unavailable',
      fresh: world?.perception?.worldAwareness?.fresh === true,
      hazards: world?.perception?.worldAwareness?.terrain?.hazard ?? null,
      unknownTerrain: world?.perception?.worldAwareness?.terrain?.unknown ?? null,
      primary: world?.perception?.worldAwareness?.layers?.primary?.status ?? 'unknown',
      secondary: world?.perception?.worldAwareness?.layers?.secondary?.status ?? 'unknown',
      tertiary: world?.perception?.worldAwareness?.layers?.tertiary?.status ?? 'unknown',
      primaryHazards: world?.perception?.worldAwareness?.layers?.primary?.hazard ?? null,
      secondaryHazards: world?.perception?.worldAwareness?.layers?.secondary?.hazard ?? null,
      tertiaryHazards: world?.perception?.worldAwareness?.layers?.tertiary?.hazard ?? null
    },
    mission: {
      active: world?.mission?.active === true,
      id: world?.mission?.missionId ?? 'none',
      status: world?.mission?.status ?? 'idle',
      verifiedSteps: world?.mission?.verifiedSteps ?? 0
    }
  });
}

class BedrockNemotronStrategicPlanner {
  constructor(options = {}) {
    this.client = options.client ?? null;
    this.clock = options.clock ?? Date.now;
    this.onDecision = typeof options.onDecision === 'function' ? options.onDecision : null;
    this.minIntervalMs = Number.isFinite(options.minIntervalMs)
      ? Math.max(10000, Math.min(600000, Math.round(options.minIntervalMs))) : 20000;
    this.maxCallsPerHour = Number.isInteger(options.maxCallsPerHour)
      ? Math.max(1, Math.min(60, options.maxCallsPerHour)) : 12;
    this.calls = [];
    this.enabled = false;
    this.inFlight = false;
    this.lastFingerprint = null;
    this.lastRequestAt = null;
    this.lastDecisionAt = null;
    this.lastDecision = null;
    this.lastExecution = null;
    this.state = this.client?.configured ? 'disabled' : 'unconfigured';
    this.reason = this.client?.configured ? 'not_enabled' : 'nvidia_key_not_configured';
    this.generation = 0;
  }

  setEnabled(enabled) {
    if (enabled !== true) {
      this.enabled = false;
      this.generation++;
      this.state = this.client?.configured ? 'disabled' : 'unconfigured';
      this.reason = 'disabled_by_user';
      this.lastExecution = null;
      return { status: 'ok', enabled: false, reason: this.reason };
    }
    if (!this.client?.configured) {
      this.enabled = false;
      this.state = 'unconfigured';
      this.reason = 'nvidia_key_not_configured';
      return { status: 'blocked', enabled: false, reason: this.reason };
    }
    this.enabled = true;
    this.state = 'ready';
    this.reason = 'enabled_waiting_for_observation';
    this.lastFingerprint = null;
    return { status: 'accepted', enabled: true, reason: this.reason };
  }

  consider(observation) {
    if (!this.enabled) return { status: 'ignored', reason: 'nemotron_disabled' };
    if (!observation || observation.spawned !== true) return { status: 'ignored', reason: 'world_not_spawned' };
    const key = fingerprint(observation);
    if (key === this.lastFingerprint) return { status: 'ignored', reason: 'no_meaningful_world_change' };
    return this._schedule(observation, key);
  }

  reviewNow(observation) {
    if (!this.enabled) return { status: 'blocked', reason: 'nemotron_disabled' };
    if (!observation || observation.spawned !== true) return { status: 'blocked', reason: 'world_not_spawned' };
    return this._schedule(observation, fingerprint(observation));
  }

  _schedule(observation, key) {
    const now = this.clock();
    if (this.inFlight) return { status: 'busy', reason: 'nemotron_request_in_flight' };
    if (this.lastRequestAt !== null && now - this.lastRequestAt < this.minIntervalMs)
      return { status: 'cooldown', reason: 'minimum_decision_interval' };
    this.calls = this.calls.filter(at => now >= at && now - at < 3600000);
    if (this.calls.length >= this.maxCallsPerHour)
      return { status: 'cooldown', reason: 'local_hourly_request_budget' };
    this.lastFingerprint = key;
    this.lastRequestAt = now;
    this.calls.push(now);
    const generation = this.generation;
    this.inFlight = true;
    this.state = 'thinking';
    this.reason = 'strategic_review_in_progress';
    void this._run(observation, generation);
    return { status: 'scheduled', reason: 'event_triggered_strategic_review' };
  }

  async _run(observation, generation) {
    try {
      const result = await this.client.requestPlan(observation);
      if (generation !== this.generation || !this.enabled) return;
      if (result?.status !== 'ok') {
        this.state = result?.status === 'cooldown' ? 'cooldown' : 'unavailable';
        this.reason = typeof result?.reason === 'string' ? result.reason : 'nvidia_request_failed';
        this.lastExecution = { status: 'not_executed', reason: this.reason };
        return;
      }
      const plan = validatePlan(result.decision);
      if (!plan) {
        this.state = 'degraded';
        this.reason = 'model_decision_rejected_by_schema';
        this.lastExecution = { status: 'not_executed', reason: this.reason };
        return;
      }
      this.lastDecisionAt = this.clock();
      this.lastDecision = { ...plan, receivedAt: this.lastDecisionAt };
      this.state = 'ready';
      this.reason = 'decision_validated_waiting_for_bedrock_gates';
      if (this.onDecision) {
        try {
          const execution = await this.onDecision({ ...plan });
          if (generation === this.generation && this.enabled) {
            this.lastExecution = execution && typeof execution === 'object'
              ? { ...execution } : { status: 'recommendation_only', reason: 'no_executor_result' };
          }
        } catch {
          if (generation === this.generation && this.enabled)
            this.lastExecution = { status: 'blocked', reason: 'strategic_decision_executor_error' };
        }
      } else {
        this.lastExecution = { status: 'recommendation_only', reason: 'no_executor_registered' };
      }
    } catch {
      if (generation === this.generation && this.enabled) {
        this.state = 'unavailable';
        this.reason = 'nemotron_planner_internal_error';
      }
    } finally {
      this.inFlight = false;
    }
  }

  close() {
    this.enabled = false;
    this.generation++;
    this.reason = 'session_closed';
    this.state = 'disabled';
  }

  snapshot() {
    const provider = this.client?.status?.() ?? {
      configured: false, state: 'unconfigured', model: 'nvidia/nemotron-3.5-super-vl-120b-a12b'
    };
    return {
      enabled: this.enabled,
      state: this.state,
      reason: this.reason,
      model: provider.model,
      provider: provider.state,
      configured: provider.configured === true,
      inFlight: this.inFlight,
      callsLastHour: this.calls.length,
      maxCallsPerHour: this.maxCallsPerHour,
      lastRequestAt: this.lastRequestAt,
      lastDecisionAt: this.lastDecisionAt,
      lastError: provider.lastError ?? null,
      lastDecision: this.lastDecision ? { ...this.lastDecision } : null,
      lastExecution: this.lastExecution ? { ...this.lastExecution } : null
    };
  }
}

module.exports = { BedrockNemotronStrategicPlanner, ALLOWED_INTENTS, validatePlan, fingerprint };
