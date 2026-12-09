'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { VisualPerception } = require('../vision/perception.cjs');
const { evaluateVisualSafety } = require('../vision/fast-decision.cjs');
const { createVisualIntelligence } = require('../vision/index.cjs');

function frame(sequence, detections, capturedAtMs = 1000) {
  return { schema: 'minepilot.vision.v1', sequence, capturedAtMs, width: 960, height: 540, detections };
}
function detection(label, score, left, top, right, bottom) {
  return { label, score, left, top, right, bottom };
}

test('visual batches reject malformed, stale, reordered and oversized input', () => {
  let now = 1000;
  const vision = new VisualPerception({ clock: () => now });
  assert.equal(vision.ingest({}).reason, 'unsupported_vision_schema');
  const sanitized = vision.ingest(frame(1, [detection('zombie', 1, 0, 0, 1.2, 1)]));
  assert.equal(sanitized.status, 'accepted');
  assert.equal(sanitized.snapshot.detections.length, 0);
  assert.equal(vision.ingest(frame(2, Array.from({length: 33}, () => detection('zombie', .9, 0, 0, .4, .5)))).reason, 'invalid_vision_frame');
  assert.equal(vision.ingest(frame(2, [], -1500)).reason, 'stale_or_future_vision_frame');
  assert.equal(vision.ingest(frame(2, [])).status, 'accepted');
  assert.equal(vision.ingest(frame(2, [])).reason, 'duplicate_or_reordered_frame');
  now = 3501;
  assert.equal(vision.snapshot().status, 'stale');
});

test('tracking retains an identity across nearby frames and expires old tracks', () => {
  let now = 1000;
  const vision = new VisualPerception({ clock: () => now });
  const first = vision.ingest(frame(1, [detection('minecraft:creeper', .98, .2, .2, .5, .8)]));
  const id = first.snapshot.detections[0].trackId;
  now = 1100;
  const second = vision.ingest(frame(2, [detection('creeper', .97, .21, .2, .51, .8)], now));
  assert.equal(second.snapshot.detections[0].trackId, id);
  now = 3000;
  assert.equal(vision.snapshot().tracks, 0);
});

test('visual detection can corroborate a fresh server entity without inventing coordinates', () => {
  let now = 1000;
  const vision = new VisualPerception({ clock: () => now });
  const result = vision.ingest(frame(1, [detection('zombie', .96, .3, .1, .6, .9)]), {
    yaw: 45, position: {x: 0,y:64,z:0},
    serverEntities: [{ entityId: '42', identifier: 'minecraft:zombie', position: {x: 4,y:64,z:4}, distance: 5, ageMs: 20 }]
  });
  const item = result.snapshot.detections[0];
  assert.equal(item.serverCorroborated, true);
  assert.equal(item.serverEntityId, '42');
  assert.deepEqual(item.worldPosition, {x:4,y:64,z:4});
  const visualOnly = vision.ingest(frame(2, [detection('creeper', .99, .3, .1, .7, .9)], now+1));
  assert.equal(visualOnly.snapshot.detections[0].worldPosition, undefined);
  const noPose = new VisualPerception({ clock: () => now });
  const uncorrelated = noPose.ingest(frame(1, [detection('zombie', .96, .3, .1, .6, .9)]), {
    serverEntities: [{ entityId: '43', identifier: 'minecraft:zombie', position: {x: 4,y:64,z:4}, distance: 5, ageMs: 20 }]
  });
  assert.equal(uncorrelated.snapshot.detections[0].serverCorroborated, false);
  const typeOnly = new VisualPerception({ clock: () => now });
  const typeMatch = typeOnly.ingest(frame(1, [detection('zombie', .96, .3, .1, .6, .9)]), {
    yaw: 45, position: {x: 0,y:64,z:0},
    serverEntities: [{ entityId: '44', entityType: 'minecraft:zombie', position: {x: 4,y:64,z:4}, distance: 5, ageMs: 20 }]
  });
  assert.equal(typeMatch.snapshot.detections[0].serverCorroborated, true);
});

test('fast visual decision only stops autonomous motion for fresh high-confidence close-looking threats', () => {
  const base = { status:'observed', frameAgeMs:50, detections:[] };
  assert.equal(evaluateVisualSafety(base).action, 'none');
  assert.equal(evaluateVisualSafety({ ...base, frameAgeMs:900, detections:[
    {label:'creeper',score:.99,box:{left:.2,top:.1,right:.7,bottom:.9}}
  ]}).action, 'none');
  assert.equal(evaluateVisualSafety({ ...base, detections:[
    {label:'creeper',score:.90,box:{left:.2,top:.1,right:.7,bottom:.9}}
  ]}).action, 'none');
  const decision = evaluateVisualSafety({ ...base, detections:[
    {label:'creeper',score:.99,box:{left:.2,top:.1,right:.7,bottom:.9},serverCorroborated:false}
  ]});
  assert.equal(decision.action, 'stop_autonomous_motion');
  assert.equal(decision.requiresServerVerificationForFollowup, true);
  const lavaDecision = evaluateVisualSafety({ ...base, detections:[
    {label:'lava',score:.98,box:{left:.3,top:.5,right:.7,bottom:.98}}
  ]});
  assert.equal(lavaDecision.action, 'stop_autonomous_motion');
  assert.equal(lavaDecision.threat.kind, 'terrain_hazard');
  const distantHostile = evaluateVisualSafety({ ...base, detections:[
    {label:'creeper',score:.99,box:{left:.2,top:.1,right:.7,bottom:.9},
     serverCorroborated:true,serverDistance:8}
  ]});
  assert.equal(distantHostile.action, 'none');
});

test('visual intelligence is session scoped and clears its detections', () => {
  let now = 1000;
  const engine = createVisualIntelligence({ clock: () => now });
  assert.equal(engine.snapshot().status, 'awaiting_model_observations');
  engine.ingest(frame(1, [detection('zombie', .99, .2, .1, .7, .9)]));
  assert.equal(engine.snapshot().status, 'observed');
  engine.close();
  assert.equal(engine.snapshot().status, 'closed');
  assert.equal(engine.ingest(frame(2, [])).reason, 'vision_session_closed');
});
