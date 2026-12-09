'use strict';
const { HOSTILE } = require('./perception.cjs');

function evaluateVisualSafety(snapshot, options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const detections = Array.isArray(snapshot?.detections) ? snapshot.detections : [];
  const age = snapshot?.frameAgeMs;
  if (snapshot?.status !== 'observed' || !Number.isFinite(age) || age < 0 || age > 500) {
    return { action: 'none', reason: 'fresh_visual_observation_unavailable', latencyClass: 'local_cached' };
  }
  let selected = null;
  for (const detection of detections) {
    if (!HOSTILE.has(detection.label) || !Number.isFinite(detection.score) ||
        detection.score < 0.94 || !detection.box) continue;
    const width = detection.box.right - detection.box.left;
    const height = detection.box.bottom - detection.box.top;
    const area = width * height;
    // A very large hostile detection is a conservative close-threat signal.
    // It can only request a movement stop; it cannot trigger attack or retreat.
    if (height < 0.34 || area < 0.10) continue;
    const candidate = {
      label: detection.label,
      score: detection.score,
      area,
      trackId: detection.trackId ?? null,
      serverCorroborated: detection.serverCorroborated === true,
      distance: Number.isFinite(detection.serverDistance) ? detection.serverDistance : null
    };
    if (!selected || candidate.score * candidate.area > selected.score * selected.area) selected = candidate;
  }
  if (!selected) return { action: 'none', reason: 'no_close_high_confidence_hostile', latencyClass: 'local_cached' };
  if (selected.serverCorroborated && Number.isFinite(selected.distance) && selected.distance > 5) {
    return { action: 'none', reason: 'corroborated_hostile_not_immediate', threat: selected, latencyClass: 'local_cached' };
  }
  return {
    action: 'stop_autonomous_motion',
    reason: selected.serverCorroborated ? 'close_hostile_visually_and_server_correlated' : 'large_high_confidence_visual_hostile',
    threat: selected,
    requiresServerVerificationForFollowup: true,
    latencyClass: 'local_cached'
  };
}
module.exports = { evaluateVisualSafety };
