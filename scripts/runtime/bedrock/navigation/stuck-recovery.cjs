'use strict';

const MAX_SAMPLES = 512;

class StuckRecovery {
  constructor(options = {}) {
    this.clock = options.clock ?? Date.now;
    this.windowMs = Math.max(1000, Math.min(30000, options.windowMs ?? 5000));
    this.threshold = Math.max(2, Math.min(20, options.threshold ?? 5));
    this.minObservationMs = Math.max(500, Math.min(this.windowMs, options.minObservationMs ?? 3000));
    // Require at least 0.12 blocks of server-observed 3-D progress during the
    // minimum observation interval. This tolerates small packet jitter while
    // still detecting a stationary player at the live 100 ms control cadence.
    this.minProgress = Math.max(0.01, Math.min(1, options.minProgress ?? 0.12));
    this.maxSamples = Math.max(32, Math.min(2048, options.maxSamples ?? MAX_SAMPLES));
    this.samples = [];
    this.recoveryCount = 0;
    this.lastRecoveryAt = null;
  }

  observe(sample = {}) {
    const now = Number.isFinite(sample.at) ? sample.at : this.clock();
    const position = sample.position;
    if (!position || !['x', 'y', 'z'].every(key => Number.isFinite(position[key])) ||
        sample.inputActive !== true || sample.serverCorrected === true || sample.teleport === true) {
      this.reset();
      return { stuck: false, reason: 'sample_not_eligible' };
    }

    const previous = this.samples[this.samples.length - 1];
    if (previous && now < previous.at) this.reset();

    this.samples.push({ at: now, x: position.x, y: position.y, z: position.z });
    const cutoff = now - this.windowMs;
    // Retain by elapsed time, not by a small fixed sample count. At 100 ms
    // control ticks the 3 s observation window needs 31 samples.
    this.samples = this.samples
      .filter(entry => entry.at >= cutoff && entry.at <= now)
      .slice(-this.maxSamples);

    if (this.samples.length < this.threshold) {
      return { stuck: false, reason: 'insufficient_samples', samples: this.samples.length };
    }

    const first = this.samples[0];
    const last = this.samples[this.samples.length - 1];
    const spanMs = last.at - first.at;
    if (spanMs < this.minObservationMs) {
      return {
        stuck: false, reason: 'insufficient_observation_window',
        samples: this.samples.length, spanMs
      };
    }

    const progress = Math.hypot(last.x - first.x, last.y - first.y, last.z - first.z);
    if (progress >= this.minProgress) {
      return { stuck: false, reason: 'progress_detected', progress, samples: this.samples.length, spanMs };
    }

    return {
      stuck: true, reason: 'movement_input_without_server_progress',
      progress, samples: this.samples.length, spanMs,
      suggestedRecovery: 'stop_reorient_repath', executable: false
    };
  }

  markRecovery() {
    this.recoveryCount++;
    this.lastRecoveryAt = this.clock();
    this.reset();
  }

  reset() {
    this.samples = [];
  }

  snapshot() {
    return {
      samples: this.samples.length, maxSamples: this.maxSamples,
      recoveryCount: this.recoveryCount, lastRecoveryAt: this.lastRecoveryAt,
      minObservationMs: this.minObservationMs, minProgress: this.minProgress,
      automaticMovementMutation: false
    };
  }
}

module.exports = { StuckRecovery };
