import assert from 'node:assert/strict';
import test from 'node:test';
import { LayerTwoPlanner } from '../src/gameplay/layer-two.js';

const start = { x: 0, y: 64, z: 0 };
const world = { position: start, dimension: 0, spawned: true, chunks: 3, safetyHold: false };

test('follow requires one exact, fresh, visible name and never selects nearest implicitly', () => {
  let now = 1000;
  const planner = new LayerTwoPlanner(() => now);
  planner.observePlayer('42', 'Friend One', { x: 15, y: 64, z: 0 }, 0);
  planner.observePlayer('43', 'Stranger', { x: 2, y: 64, z: 0 }, 0);
  assert.equal(planner.follow('NearMe', world).reason, 'player_not_visible');
  assert.equal(planner.follow('friend one', world).reason, 'follow_plan_only');
  const route = planner.preview(world);
  assert.equal(route.goal, 'follow');
  assert.equal(route.targetName, 'Friend One');
  assert.equal(route.status, 'route_unverified');
  assert.equal(route.heading, 270);
  assert.equal(route.nextPoint?.x, 7);
  assert.equal(route.executed, false);
  now += 8001;
  assert.equal(planner.preview(world).reason, 'player_position_stale');
  assert.equal(planner.knownPlayers(world).length, 0);
});

test('follow stops at configured distance but never sends gameplay packets', () => {
  const planner = new LayerTwoPlanner(() => 1000);
  planner.observePlayer('42', 'Friend', { x: 2.5, y: 64, z: 0 }, 0);
  assert.equal(planner.follow('friend', world).status, 'accepted');
  assert.equal(planner.preview(world).status, 'at_target');
  assert.equal(planner.preview(world).executed, false);
  planner.movePlayer('42', { x: 6, y: 64, z: 0 });
  assert.equal(planner.preview(world).reason, 'direct_route_needs_collision_data');
  planner.removePlayer('42');
  assert.equal(planner.preview(world).status, 'waiting_for_target');
});

test('disallows ambiguous names, invalid names, wrong dimensions, and stale actor observations', () => {
  const planner = new LayerTwoPlanner(() => 1000);
  assert.equal(planner.observePlayer('untrusted', 'Friend', start, 0), false);
  assert.equal(planner.observePlayer('41', '<script>', start, 0), false);
  assert.equal(planner.observePlayer('41', 'Friend', start, 1), true);
  assert.equal(planner.follow('Friend', world).reason, 'player_not_visible');
  assert.equal(planner.observePlayer('42', 'Friend', start, 0), true);
  assert.equal(planner.observePlayer('43', 'friend', start, 0), true);
  assert.equal(planner.follow('Friend', world).reason, 'ambiguous_player');
  assert.equal(planner.follow('!invalid!', world).reason, 'invalid_player_name');
});

test('return home uses the user-marked position only in the same dimension', () => {
  const planner = new LayerTwoPlanner(() => 1000);
  assert.equal(planner.returnHome(world).reason, 'home_unavailable');
  assert.equal(planner.markHome(world).status, 'ok');
  const away = { ...world, position: { x: 6, y: 64, z: 0 } };
  assert.equal(planner.returnHome(away).status, 'accepted');
  assert.equal(planner.preview(away).status, 'route_unverified');
  assert.equal(planner.preview(away).heading, 90);
  assert.equal(planner.preview(world).status, 'at_target');
  const nether = { ...away, dimension: 1 };
  assert.equal(planner.preview(nether).reason, 'different_dimension');
  assert.equal(planner.returnHome(nether).reason, 'home_unavailable');
});

test('follow keeps elevated targets as bounded 3-D route goals while safety gates remain active', () => {
  const planner = new LayerTwoPlanner(() => 1000);
  planner.observePlayer('42', 'Friend', { x: 10, y: 68, z: 0 }, 0);
  planner.follow('Friend', world);
  const preview = planner.preview(world);
  assert.equal(preview.status, 'route_unverified');
  assert.equal(preview.reason, 'direct_route_needs_collision_data');
  assert.ok(preview.nextPoint);
  assert.ok(preview.nextPoint.y > world.position.y);
  assert.ok(preview.nextPoint.x > world.position.x);
  assert.ok((preview.distance ?? 0) > 0);
  assert.equal(planner.preview({ ...world, safetyHold: true }).status, 'paused_by_safety');
  assert.equal(planner.preview({ ...world, chunks: 0 }).status, 'awaiting_world');
  assert.equal(planner.preview({ ...world, position: null }).status, 'awaiting_world');
});

test('return-home can produce a vertical-only local goal for verified ladder or water routing', () => {
  const planner = new LayerTwoPlanner(() => 1000);
  planner.markHome(world);
  const below = { ...world, position: { x: 0, y: 68, z: 0 } };
  assert.equal(planner.returnHome(below).status, 'accepted');
  const preview = planner.preview(below);
  assert.equal(preview.status, 'route_unverified');
  assert.equal(preview.heading, null);
  assert.ok(preview.nextPoint);
  assert.equal(preview.nextPoint.x, below.position.x);
  assert.equal(preview.nextPoint.z, below.position.z);
  assert.ok(preview.nextPoint.y < below.position.y);
});

test('equipment observation is bot-only, bounded and does not modify inventory', () => {
  const planner = new LayerTwoPlanner(() => 1000);
  assert.equal(planner.observeEquipment(10, 1), false);
  assert.equal(planner.observeEquipment(2, 'not-an-item'), false);
  assert.equal(planner.observeEquipment(2, 42), true);
  assert.deepEqual(planner.snapshot(world).equipment,
    { known: true, slot: 2, itemId: '42', seenAt: 1000 });
  planner.reset();
  assert.equal(planner.snapshot(world).equipment.known, false);
});

test('explicit stay and cancel affect planning, not simulated movement', () => {
  const planner = new LayerTwoPlanner(() => 1000);
  assert.equal(planner.stay().status, 'accepted');
  assert.equal(planner.preview(world).status, 'stay');
  planner.cancel();
  assert.equal(planner.preview(world).status, 'idle');
  planner.markHome(world);
  planner.dimensionChanged();
  assert.equal(planner.snapshot(world).homeKnown, false);
});

test('reused runtime entity IDs cannot redirect an existing named follow goal to strangers', () => {
  const planner = new LayerTwoPlanner(() => 1000);
  planner.observePlayer('42', 'Original', { x: 15, y: 64, z: 0 }, 0);
  assert.equal(planner.follow('Original', world).status, 'accepted');
  planner.removePlayer('42');
  planner.observePlayer('42', 'Imposter', { x: 5, y: 64, z: 0 }, 0);
  assert.equal(planner.preview(world).status, 'waiting_for_target');
  assert.equal(planner.preview(world).executed, false);
});
test('Xbox gamertag display suffix can be selected using exact observed name', () => {
  const planner = new LayerTwoPlanner(() => 1000);
  assert.equal(planner.observePlayer('42', 'Player#1234', { x: 10, y: 64, z: 0 }, 0), true);
  assert.equal(planner.follow('Player#1234', world).status, 'accepted');
});
