'use strict';

const finitePosition = value => value && typeof value === 'object' &&
  ['x', 'y', 'z'].every(key => Number.isFinite(value[key]) &&
    Math.abs(value[key]) <= 30000000);
const distance3d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/**
 * Tracks authoritative Bedrock position observations separately from local
 * movement prediction. It never promotes a predicted position to server truth.
 */
class PositionFeedback {
  constructor(options = {}) {
    this.clock = options.clock ?? Date.now;
    this.staleAfterMs = Math.max(500, Math.min(30000,
      Number.isFinite(options.staleAfterMs) ? options.staleAfterMs : 2500));
    this.maxSamples = Math.max(4, Math.min(256,
      Number.isInteger(options.maxSamples) ? options.maxSamples : 64));
    this.maxContinuousJump = Math.max(4, Math.min(128,
      Number.isFinite(options.maxContinuousJump) ? options.maxContinuousJump : 12));
    this.reset();
  }

  observe(position, options = {}) {
    if (!finitePosition(position)) return { accepted: false, reason: 'invalid_server_position' };
    const at = Number.isFinite(options.at) ? options.at : this.clock();
    if (!Number.isFinite(at) || at < 0) return { accepted: false, reason: 'invalid_observation_time' };
    const source = typeof options.source === 'string' ? options.source : 'server_position';
    const previous = this.samples[this.samples.length - 1];
    if (previous && at < previous.at) return { accepted: false, reason: 'out_of_order_observation' };

    const point = { x: position.x, y: position.y, z: position.z };
    const predicted = finitePosition(options.predictedPosition)
      ? { x: options.predictedPosition.x, y: options.predictedPosition.y, z: options.predictedPosition.z }
      : null;
    const predictedError = predicted ? distance3d(predicted, point) : null;
    const displacement = previous ? distance3d(previous.position, point) : 0;
    const elapsedMs = previous ? at - previous.at : 0;
    const reanchored = ['correction', 'teleport', 'respawn'].includes(source);
    const discontinuity = !!previous && !reanchored &&
      displacement > this.maxContinuousJump;
    const comparable = !reanchored && !discontinuity;

    if (source === 'correction') {
      this.correctionCount++;
      this.lastCorrection = { at, position: point, predictedError };
    }
    if (discontinuity) this.discontinuities++;

    const sample = {
      at, source, position: point, predictedError,
      displacement: discontinuity ? 0 : reanchored ? null : displacement,
      elapsedMs,
      speed: comparable && elapsedMs > 0 ? displacement / (elapsedMs / 1000) : null,
      discontinuity, reanchored
    };
    this.samples.push(sample);
    if (this.samples.length > this.maxSamples) this.samples.shift();
    this.latest = sample;
    return {
      accepted: true, discontinuity, reanchored, displacement: sample.displacement,
      elapsedMs, predictedError, source
    };
  }

  reset() {
    this.samples = [];
    this.latest = null;
    this.correctionCount = 0;
    this.discontinuities = 0;
    this.lastCorrection = null;
  }

  snapshot(now = this.clock()) {
    const latest = this.latest;
    const ageMs = latest ? Math.max(0, now - latest.at) : null;
    return {
      authoritative: !!latest,
      position: latest ? { ...latest.position } : null,
      source: latest?.source ?? 'unknown',
      observedAt: latest?.at ?? null,
      ageMs,
      stale: ageMs == null || ageMs > this.staleAfterMs,
      displacement: latest?.displacement ?? null,
      sampleElapsedMs: latest?.elapsedMs ?? null,
      serverSpeed: latest?.speed ?? null,
      predictedError: latest?.predictedError ?? null,
      discontinuity: latest?.discontinuity === true,
      reanchored: latest?.reanchored === true,
      correctionCount: this.correctionCount,
      lastCorrection: this.lastCorrection ? { ...this.lastCorrection,
        position: { ...this.lastCorrection.position } } : null,
      discontinuities: this.discontinuities,
      retainedSamples: this.samples.length,
      maxSamples: this.maxSamples
    };
  }
}

module.exports = { PositionFeedback, finitePosition, distance3d };
