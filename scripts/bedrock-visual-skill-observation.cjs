'use strict';

// Read-only visual observation primitive for the authenticated Bedrock skill layer.
// Pixels never enter this module. Coordinates are exposed only when corroborated
// by the authoritative Bedrock entity layer.
const MAX_DETECTIONS = 32;
const MAX_AGE_MS = 500;
const LABEL = /^[a-z0-9_:-]{1,64}$/;

function inspectBedrockVisualScene(snapshot, now = Date.now()) {
  if (!snapshot || typeof snapshot !== 'object' || !Number.isFinite(now) ||
      !Number.isFinite(snapshot.observedAt) || !Number.isSafeInteger(snapshot.frameSequence) ||
      snapshot.frameSequence < 0 || !Array.isArray(snapshot.detections)) {
    return { status: 'blocked', reason: 'visual_observation_unavailable', readOnly: true, executed: false };
  }
  const age = now - snapshot.observedAt;
  if (age < 0 || age > MAX_AGE_MS) {
    return { status: 'blocked', reason: 'fresh_visual_frame_required', readOnly: true, executed: false };
  }
  if (snapshot.detections.length > MAX_DETECTIONS) {
    return { status: 'blocked', reason: 'visual_detection_limit_exceeded', readOnly: true, executed: false };
  }
  const detections = [];
  for (const item of snapshot.detections) {
    if (!item || typeof item !== 'object' || typeof item.label !== 'string' ||
        !LABEL.test(item.label) || !Number.isFinite(item.confidence) ||
        item.confidence < 0 || item.confidence > 1 ||
        !Number.isFinite(item.centerX) || !Number.isFinite(item.centerY) ||
        item.centerX < 0 || item.centerX > 1 || item.centerY < 0 || item.centerY > 1) {
      return { status: 'blocked', reason: 'invalid_visual_detection', readOnly: true, executed: false };
    }
    const result = { label: item.label, confidence: item.confidence,
      centerX: item.centerX, centerY: item.centerY };
    if (typeof item.trackId === 'string' && item.trackId.length <= 64) result.trackId = item.trackId;
    if (Number.isFinite(item.relativeBearing)) result.relativeBearing = item.relativeBearing;
    // Never forward detector-derived coordinates. Only server-corroborated
    // coordinates with an explicit association marker are eligible.
    if (item.serverCorroborated === true && Number.isFinite(item.x) &&
        Number.isFinite(item.y) && Number.isFinite(item.z) && Number.isSafeInteger(item.dimension)) {
      result.serverCorroborated = true;
      result.position = { x: item.x, y: item.y, z: item.z, dimension: item.dimension };
    }
    detections.push(result);
  }
  return { status: 'ok', reason: 'fresh_bedrock_visual_observation', readOnly: true,
    executed: false, observedAt: snapshot.observedAt, frameSequence: snapshot.frameSequence,
    ageMs: age, detections };
}

module.exports = { inspectBedrockVisualScene, MAX_DETECTIONS, MAX_AGE_MS };
