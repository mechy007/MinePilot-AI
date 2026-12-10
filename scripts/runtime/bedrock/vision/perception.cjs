'use strict';

const HOSTILE = new Set([
  'creeper','zombie','husk','drowned','skeleton','stray','bogged','wither_skeleton',
  'spider','cave_spider','witch','pillager','vindicator','ravager','phantom',
  'slime','magma_cube','blaze','ghast','piglin_brute','warden','elder_guardian',
  'guardian','enderman','silverfish','endermite','vex','evoker','hoglin','zoglin',
  'breeze','creaking','shulker','wither','ender_dragon'
]);
const LABEL_ALIASES = Object.freeze({
  'cave spider':'cave_spider','wither skeleton':'wither_skeleton','iron golem':'iron_golem',
  'item frame':'item_frame','glow squid':'glow_squid','zombie villager':'zombie_villager'
});
const MAX_DETECTIONS = 32;
const MAX_TRACKS = 96;
const MAX_BATCH_AGE_MS = 2000;
const MAX_FUTURE_SKEW_MS = 250;
const MAX_SEGMENTATION_AGE_MS = 4500;
const SEGMENTATION_GRID_WIDTH = 32;
const SEGMENTATION_GRID_HEIGHT = 18;

function finite(value) { return typeof value === 'number' && Number.isFinite(value); }
function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }
function normalizeLabel(value) {
  if (typeof value !== 'string') return '';
  const raw = value.trim().toLowerCase().replace(/^minecraft:/, '').replace(/[_-]+/g, ' ');
  return LABEL_ALIASES[raw] ?? raw.replace(/\s+/g, '_').slice(0, 48);
}
const MINECRAFT_SCENE_LABELS = new Set([
  'air','sky','void','ground','walkable_ground','solid_ground','wall','solid_wall',
  'water','lava','fire','foliage','leaves','leaf','wood','log','ore','stone','dirt',
  'grass','sand','snow','ice','cactus','magma','powder_snow','unknown','block',
  'resource','structure','terrain','hazard','bedrock'
]);
function isMinecraftSceneLabel(value) {
  const label = normalizeLabel(value);
  return MINECRAFT_SCENE_LABELS.has(label) ||
    /^(?:minecraft_)?(?:.*_(?:block|ore|log|leaves|grass|stone|dirt|sand|water|lava|fire|snow|ice|magma|cactus))$/.test(label);
}
function validBox(detection) {
  const values = [detection.left, detection.top, detection.right, detection.bottom];
  if (!values.every(finite)) return false;
  return detection.left >= 0 && detection.top >= 0 &&
    detection.right <= 1 && detection.bottom <= 1 &&
    detection.right > detection.left && detection.bottom > detection.top;
}
function normalizeBatch(input, now = Date.now()) {
  if (!input || typeof input !== 'object' || input.schema !== 'minepilot.vision.v1') {
    return { status: 'rejected', reason: 'unsupported_vision_schema' };
  }
  if (!Number.isSafeInteger(input.sequence) || input.sequence <= 0 ||
      !finite(input.capturedAtMs) || !Number.isInteger(input.width) ||
      !Number.isInteger(input.height) || input.width < 64 || input.height < 64 ||
      input.width > 8192 || input.height > 8192 || !Array.isArray(input.detections) ||
      input.detections.length > MAX_DETECTIONS) {
    return { status: 'rejected', reason: 'invalid_vision_frame' };
  }
  const ageMs = now - input.capturedAtMs;
  if (ageMs < -MAX_FUTURE_SKEW_MS || ageMs > MAX_BATCH_AGE_MS) {
    return { status: 'rejected', reason: 'stale_or_future_vision_frame', ageMs };
  }
  const detections = [];
  for (const item of input.detections) {
    if (!item || typeof item !== 'object') continue;
    const label = normalizeLabel(item.label);
    const score = item.score;
    if (!label || !finite(score) || score < 0 || score > 1 || !validBox(item)) continue;
    detections.push({
      label, score,
      box: {
        left: item.left, top: item.top, right: item.right, bottom: item.bottom
      }
    });
  }
  return {
    status: 'accepted',
    batch: {
      schema: 'minepilot.vision.v1',
      sequence: input.sequence,
      capturedAtMs: input.capturedAtMs,
      width: input.width,
      height: input.height,
      detections
    },
    ageMs
  };
}
function normalizeSegmentation(input, now = Date.now()) {
  if (!input || typeof input !== 'object' || input.schema !== 'minepilot.segmentation.v1')
    return { status: 'rejected', reason: 'unsupported_segmentation_schema' };
  const ageMs = now - input.capturedAtMs;
  if (!Number.isSafeInteger(input.sequence) || input.sequence <= 0 ||
      !finite(input.capturedAtMs) || ageMs < -MAX_FUTURE_SKEW_MS || ageMs > MAX_SEGMENTATION_AGE_MS ||
      !Number.isInteger(input.width) || input.width < 64 || input.width > 8192 ||
      !Number.isInteger(input.height) || input.height < 64 || input.height > 8192 ||
      input.gridWidth !== SEGMENTATION_GRID_WIDTH || input.gridHeight !== SEGMENTATION_GRID_HEIGHT ||
      !Array.isArray(input.categories) || input.categories.length < 2 || input.categories.length > 32 ||
      !Array.isArray(input.grid) || input.grid.length !== SEGMENTATION_GRID_WIDTH * SEGMENTATION_GRID_HEIGHT)
    return { status: 'rejected', reason: 'invalid_or_stale_segmentation', ageMs };
  const categories = [];
  const seen = new Set();
  for (const raw of input.categories) {
    if (typeof raw !== 'string' || !/^[a-zA-Z0-9 _:-]{1,40}$/.test(raw))
      return { status: 'rejected', reason: 'invalid_segmentation_label' };
    const label = normalizeLabel(raw);
    if (!label || seen.has(label))
      return { status: 'rejected', reason: 'duplicate_or_invalid_segmentation_label' };
    seen.add(label);
    categories.push(label);
  }
  if (categories.length < 2) return { status: 'rejected', reason: 'segmentation_labels_unavailable' };
  if (categories.filter(isMinecraftSceneLabel).length < 2)
    return { status: 'rejected', reason: 'non_minecraft_segmentation_label_map' };
  const grid = [];
  const counts = new Array(categories.length).fill(0);
  for (const raw of input.grid) {
    if (!Number.isInteger(raw) || raw < 0 || raw >= categories.length)
      return { status: 'rejected', reason: 'invalid_segmentation_category_index' };
    grid.push(raw);
    counts[raw]++;
  }
  const regions = { top: {}, middle: {}, bottom: {} };
  for (let y = 0; y < SEGMENTATION_GRID_HEIGHT; y++) {
    const region = y < 6 ? regions.top : y < 12 ? regions.middle : regions.bottom;
    for (let x = 0; x < SEGMENTATION_GRID_WIDTH; x++) {
      const label = categories[grid[y * SEGMENTATION_GRID_WIDTH + x]];
      region[label] = (region[label] ?? 0) + 1;
    }
  }
  const summary = categories.map((label, index) => ({
    label, cells: counts[index],
    fraction: Number((counts[index] / grid.length).toFixed(4))
  })).filter(item => item.cells > 0);
  return {
    status: 'accepted',
    snapshot: {
      status: 'observed', sequence: input.sequence, capturedAtMs: input.capturedAtMs,
      processedAtMs: now, width: input.width, height: input.height,
      gridWidth: SEGMENTATION_GRID_WIDTH, gridHeight: SEGMENTATION_GRID_HEIGHT,
      categories, grid, summary, regions
    },
    ageMs: Math.max(0, ageMs)
  };
}
function intersectionOverUnion(a, b) {
  const left = Math.max(a.left, b.left), top = Math.max(a.top, b.top);
  const right = Math.min(a.right, b.right), bottom = Math.min(a.bottom, b.bottom);
  const intersection = Math.max(0, right-left) * Math.max(0, bottom-top);
  const areaA = (a.right-a.left) * (a.bottom-a.top);
  const areaB = (b.right-b.left) * (b.bottom-b.top);
  const union = areaA + areaB - intersection;
  return union > 0 ? intersection / union : 0;
}
function wrappedDegrees(value) {
  let angle = value % 360;
  if (angle > 180) angle -= 360;
  if (angle < -180) angle += 360;
  return angle;
}
function entityLabel(entity) {
  const source = entity?.identifier ?? entity?.entityType ?? entity?.name ?? entity?.kind ?? '';
  return normalizeLabel(source);
}
function sameMob(label, entity) {
  const entityName = entityLabel(entity);
  if (!entityName) return false;
  if (entityName === label) return true;
  const aliases = {
    zombie: new Set(['zombie','husk','drowned','zombie_villager']),
    skeleton: new Set(['skeleton','stray','bogged','wither_skeleton']),
    spider: new Set(['spider','cave_spider'])
  };
  return aliases[label]?.has(entityName) === true;
}
function fuseDetections(detections, serverEntities, camera = {}) {
  const entities = (Array.isArray(serverEntities) ? serverEntities : [])
    .filter(entity => entity && entity.position &&
      ['x','y','z'].every(axis => finite(entity.position[axis])) &&
      finite(entity.ageMs) && entity.ageMs >= 0 && entity.ageMs <= 1500);
  const yaw = finite(camera.yaw) ? camera.yaw : null;
  const fov = finite(camera.horizontalFovDegrees)
    ? clamp(camera.horizontalFovDegrees, 45, 110) : 70;
  const claimed = new Set();
  return detections.map(detection => {
    const centerX = (detection.box.left + detection.box.right) / 2;
    const relativeScreenDegrees = (centerX - 0.5) * fov;
    const candidates = entities.filter(entity =>
      !claimed.has(String(entity.entityId ?? entity.id ?? '')) &&
      sameMob(detection.label, entity));
    let selected = null;
    // Never attach a screen detection to an entity merely because it is the
    // only nearby candidate. Require a usable camera pose and a bearing match.
    if (candidates.length > 0 && yaw !== null &&
        finite(camera.position?.x) && finite(camera.position?.z)) {
      let bestScore = Infinity;
      for (const entity of candidates) {
        const dx = entity.position.x - camera.position.x;
        const dz = entity.position.z - camera.position.z;
        if (Math.hypot(dx, dz) < 0.001) continue;
        const bearing = Math.atan2(dx, dz) * 180 / Math.PI;
        const relative = wrappedDegrees(bearing - yaw);
        // Some Bedrock adapters expose yaw with the opposite handedness.
        // Accept either bearing convention but only with a narrow angular match.
        const angularError = Math.min(
          Math.abs(wrappedDegrees(relative - relativeScreenDegrees)),
          Math.abs(wrappedDegrees(-relative - relativeScreenDegrees))
        );
        if (angularError < bestScore) { bestScore = angularError; selected = entity; }
      }
      if (bestScore > Math.max(10, fov * 0.18)) selected = null;
    }
    const entityId = selected ? String(selected.entityId ?? selected.id ?? '') : null;
    if (entityId) claimed.add(entityId);
    return {
      ...detection,
      relativeScreenDegrees: Number(relativeScreenDegrees.toFixed(1)),
      serverCorroborated: !!selected,
      ...(selected ? {
        serverEntityId: entityId,
        worldPosition: { x: selected.position.x, y: selected.position.y, z: selected.position.z },
        serverDistance: finite(selected.distance) ? selected.distance : null,
        serverObservationAgeMs: selected.ageMs
      } : {})
    };
  });
}

class VisualPerception {
  constructor(options = {}) {
    this.clock = options.clock ?? Date.now;
    this.maxBatchAgeMs = Math.max(250, Math.min(5000, options.maxBatchAgeMs ?? MAX_BATCH_AGE_MS));
    this.lastSequence = 0;
    this.nextTrackId = 1;
    this.tracks = new Map();
    this.latest = null;
    this.latestSegmentation = null;
    this.lastSegmentationSequence = 0;
    this.segmentationAccepted = 0;
    this.segmentationRejected = 0;
    this.rejected = 0;
    this.accepted = 0;
    this.closed = false;
  }
  ingest(input, context = {}) {
    if (this.closed) return { status: 'rejected', reason: 'vision_session_closed' };
    const now = this.clock();
    const normalized = normalizeBatch(input, now);
    if (normalized.status !== 'accepted') {
      this.rejected++;
      return normalized;
    }
    if (normalized.batch.sequence <= this.lastSequence) {
      this.rejected++;
      return { status: 'rejected', reason: 'duplicate_or_reordered_frame' };
    }
    const batch = normalized.batch;
    const detections = batch.detections.map(d => ({ ...d, box: { ...d.box } }));
    const usedTracks = new Set();
    for (const detection of detections) {
      let best = null, bestIou = 0.28;
      for (const track of this.tracks.values()) {
        if (usedTracks.has(track.id) || track.label !== detection.label ||
            now < track.lastSeenAt || now - track.lastSeenAt > 1200) continue;
        const overlap = intersectionOverUnion(track.box, detection.box);
        if (overlap > bestIou) { bestIou = overlap; best = track; }
      }
      if (!best) {
        best = { id: 'v' + this.nextTrackId++, label: detection.label };
      }
      best.box = { ...detection.box };
      best.lastSeenAt = batch.capturedAtMs;
      best.score = detection.score;
      usedTracks.add(best.id);
      this.tracks.set(best.id, best);
      detection.trackId = best.id;
    }
    for (const [id, track] of this.tracks) {
      if (now - track.lastSeenAt > 1500) this.tracks.delete(id);
    }
    while (this.tracks.size > MAX_TRACKS) this.tracks.delete(this.tracks.keys().next().value);
    const fused = fuseDetections(detections, context.serverEntities, {
      yaw: context.yaw,
      position: context.position,
      horizontalFovDegrees: context.horizontalFovDegrees
    });
    this.lastSequence = batch.sequence;
    this.accepted++;
    this.latest = {
      status: 'observed',
      sequence: batch.sequence,
      capturedAtMs: batch.capturedAtMs,
      processedAtMs: now,
      width: batch.width,
      height: batch.height,
      detections: fused
    };
    return { status: 'accepted', snapshot: this.snapshot(), ageMs: normalized.ageMs };
  }
  ingestSegmentation(input) {
    if (this.closed) return { status: 'rejected', reason: 'vision_session_closed' };
    const normalized = normalizeSegmentation(input, this.clock());
    if (normalized.status !== 'accepted') {
      this.segmentationRejected++;
      return normalized;
    }
    if (normalized.snapshot.sequence <= this.lastSegmentationSequence) {
      this.segmentationRejected++;
      return { status: 'rejected', reason: 'duplicate_or_reordered_segmentation' };
    }
    this.lastSegmentationSequence = normalized.snapshot.sequence;
    this.latestSegmentation = normalized.snapshot;
    this.segmentationAccepted++;
    return { status: 'accepted', snapshot: this.segmentationSnapshot(), ageMs: normalized.ageMs };
  }
  segmentationSnapshot() {
    if (!this.latestSegmentation) return {
      status: 'awaiting_model_segmentation', frameAgeMs: null,
      acceptedBatches: this.segmentationAccepted, rejectedBatches: this.segmentationRejected
    };
    const age = this.clock() - this.latestSegmentation.capturedAtMs;
    if (age < -MAX_FUTURE_SKEW_MS || age > MAX_SEGMENTATION_AGE_MS) return {
      status: 'stale', frameAgeMs: age, acceptedBatches: this.segmentationAccepted,
      rejectedBatches: this.segmentationRejected
    };
    return {
      ...this.latestSegmentation,
      frameAgeMs: Math.max(0, age),
      acceptedBatches: this.segmentationAccepted,
      rejectedBatches: this.segmentationRejected,
      grid: [...this.latestSegmentation.grid],
      categories: [...this.latestSegmentation.categories],
      summary: this.latestSegmentation.summary.map(item => ({ ...item })),
      regions: Object.fromEntries(Object.entries(this.latestSegmentation.regions)
        .map(([key, value]) => [key, { ...value }]))
    };
  }
  snapshot() {
    const now = this.clock();
    // Prune tracks on reads too, so an idle scene cannot retain stale objects.
    for (const [id, track] of this.tracks) {
      if (now < track.lastSeenAt || now - track.lastSeenAt > 1500) this.tracks.delete(id);
    }
    if (!this.latest) return {
      status: this.closed ? 'closed' : 'awaiting_model_observations',
      modelReady: false, frameAgeMs: null, detections: [], tracks: 0,
      segmentation: this.segmentationSnapshot(),
      acceptedBatches: this.accepted, rejectedBatches: this.rejected
    };
    const rawAgeMs = now - this.latest.capturedAtMs;
    if (rawAgeMs < -MAX_FUTURE_SKEW_MS || rawAgeMs > this.maxBatchAgeMs) return {
      status: 'stale', modelReady: true, frameAgeMs: rawAgeMs,
      detections: [], tracks: this.tracks.size, segmentation: this.segmentationSnapshot(),
      acceptedBatches: this.accepted, rejectedBatches: this.rejected
    };
    // A small cross-process wall-clock skew is accepted at ingestion; clamp
    // it to zero rather than making the just-accepted frame appear stale.
    const ageMs = Math.max(0, rawAgeMs);
    return {
      status: 'observed', modelReady: true, frameAgeMs: ageMs,
      sequence: this.latest.sequence, width: this.latest.width, height: this.latest.height,
      detections: this.latest.detections.map(d => ({ ...d, box: { ...d.box } })),
      segmentation: this.segmentationSnapshot(),
      tracks: this.tracks.size,
      acceptedBatches: this.accepted, rejectedBatches: this.rejected
    };
  }
  close() {
    this.closed = true;
    this.latest = null;
    this.latestSegmentation = null;
    this.lastSegmentationSequence = 0;
    this.tracks.clear();
    this.lastSequence = 0;
  }
}
module.exports = {
  VisualPerception, normalizeBatch, normalizeSegmentation, normalizeLabel, isMinecraftSceneLabel, intersectionOverUnion,
  fuseDetections, HOSTILE, MAX_DETECTIONS, MAX_TRACKS, MAX_SEGMENTATION_AGE_MS,
  SEGMENTATION_GRID_WIDTH, SEGMENTATION_GRID_HEIGHT
};
