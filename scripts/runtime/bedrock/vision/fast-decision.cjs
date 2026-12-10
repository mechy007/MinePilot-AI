'use strict';
const { HOSTILE } = require('./perception.cjs');

const TERRAIN_HAZARDS = new Set([
  'lava','fire','soul_fire','magma_block','cactus','campfire','soul_campfire',
  'powder_snow','sweet_berry_bush','pointed_dripstone','wither_rose'
]);

function evaluateVisualSafety(snapshot) {
  const detections = Array.isArray(snapshot?.detections) ? snapshot.detections : [];
  const age = snapshot?.frameAgeMs;
  if (snapshot?.status !== 'observed' || !Number.isFinite(age) || age < 0 || age > 500) {
    return { action: 'none', reason: 'fresh_visual_observation_unavailable', latencyClass: 'local_cached' };
  }
  let selected = null;
  for (const detection of detections) {
    if (!Number.isFinite(detection.score) || detection.score < 0.94 || !detection.box) continue;
    const width = detection.box.right - detection.box.left;
    const height = detection.box.bottom - detection.box.top;
    const area = width * height;
    let candidate = null;
    if (HOSTILE.has(detection.label) && height >= 0.34 && area >= 0.10) {
      candidate = {
        kind: 'hostile', label: detection.label, score: detection.score, area,
        trackId: detection.trackId ?? null,
        serverCorroborated: detection.serverCorroborated === true,
        distance: Number.isFinite(detection.serverDistance) ? detection.serverDistance : null
      };
    } else if (TERRAIN_HAZARDS.has(detection.label) &&
        area >= 0.075 && detection.box.bottom >= 0.88 &&
        detection.box.left <= 0.78 && detection.box.right >= 0.22) {
      // Only a large hazard in the lower/central view can trigger a stop.
      // It cannot select a direction or issue a movement command.
      candidate = {
        kind: 'terrain_hazard', label: detection.label, score: detection.score, area,
        trackId: detection.trackId ?? null,
        serverCorroborated: false, distance: null
      };
    }
    if (candidate && (!selected || candidate.score * candidate.area > selected.score * selected.area)) {
      selected = candidate;
    }
  }
  if (!selected) return { action: 'none', reason: 'no_immediate_visual_hazard', latencyClass: 'local_cached' };
  if (selected.kind === 'hostile' && selected.serverCorroborated &&
      Number.isFinite(selected.distance) && selected.distance > 5) {
    return { action: 'none', reason: 'corroborated_hostile_not_immediate', threat: selected, latencyClass: 'local_cached' };
  }
  return {
    action: 'stop_autonomous_motion',
    reason: selected.kind === 'terrain_hazard'
      ? 'large_high_confidence_visual_terrain_hazard'
      : selected.serverCorroborated
        ? 'close_hostile_visually_and_server_correlated'
        : 'large_high_confidence_visual_hostile',
    threat: selected,
    requiresServerVerificationForFollowup: true,
    latencyClass: 'local_cached'
  };
}
module.exports = { evaluateVisualSafety, TERRAIN_HAZARDS };
