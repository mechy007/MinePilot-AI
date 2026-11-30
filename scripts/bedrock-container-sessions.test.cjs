'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { BedrockContainerSessions } = require('./bedrock-container-sessions.cjs');

test('only server-observed container windows authorize non-player inventory addresses', () => {
  let now = 1000;
  const sessions = new BedrockContainerSessions({ clock: () => now });
  sessions.reset(0);
  const chest = { window_id: 2, container: { container_id: 'container' }, slot: 4 };
  const player = { window_id: 0, container: { container_id: 'hotbar_and_inventory' }, slot: 9 };
  assert.equal(sessions.isAddressOpen(player, { dimension: 0 }), true);
  assert.equal(sessions.isAddressOpen(chest, { dimension: 0 }), false);
  assert.equal(sessions.observeOpen({
    window_id: 2, window_type: 0, position: { x: 10, y: 64, z: 10 }, target_entity_id: 0n
  }, 0), true);
  assert.equal(sessions.isAddressOpen(chest, { dimension: 0 }), true);
  assert.equal(sessions.isAddressOpen({ ...chest, window_id: 3 }, { dimension: 0 }), false);
  assert.equal(sessions.isAddressOpen({ ...chest, container: { container_id: 'furnace_fuel' } }, { dimension: 0 }), false);
  assert.equal(sessions.isAddressOpen(chest, { dimension: 1 }), false);
  assert.equal(sessions.snapshot().openCount, 1);
});

test('window must remain fresh and a server close immediately revokes transfer access', () => {
  let now = 1000;
  const sessions = new BedrockContainerSessions({ clock: () => now, maxAgeMs: 10000 });
  sessions.reset(0);
  const chest = { window_id: 4, container: { container_id: 'container' }, slot: 0 };
  sessions.observeOpen({ container_id: 4, type: 0, pos: { x: 0, y: 64, z: 0 }, entity_unique_id: 0n }, 0);
  assert.equal(sessions.isAddressOpen(chest, { dimension: 0 }), true);
  now = 12001;
  assert.equal(sessions.isAddressOpen(chest, { dimension: 0 }), false);
  now = 13000;
  assert.equal(sessions.observeClose({ container_id: 4, container_type: 0, server_initiated_close: true }, 0), true);
  assert.equal(sessions.isAddressOpen(chest, { dimension: 0 }), false);
  assert.equal(sessions.snapshot().openCount, 0);
  assert.equal(sessions.snapshot().last.reason, 'server_closed_container_window');
});

test('dimension reset and malformed packets cannot preserve or manufacture open windows', () => {
  const sessions = new BedrockContainerSessions({ clock: () => 1000 });
  sessions.reset(0);
  assert.equal(sessions.observeOpen({
    window_id: 2, window_type: 0, position: { x: 0, y: 64, z: 0 }
  }, 0), true);
  assert.equal(sessions.observeOpen({
    window_id: 0, window_type: 0, position: { x: 0, y: 64, z: 0 }
  }, 0), false);
  assert.equal(sessions.observeOpen({
    window_id: 3, window_type: 999, position: { x: 0, y: 64, z: 0 }
  }, 0), false);
  sessions.reset(1, 'dimension_changed');
  assert.equal(sessions.snapshot().openCount, 0);
  assert.equal(sessions.isAddressOpen({
    window_id: 2, container: { container_id: 'container' }, slot: 0
  }, { dimension: 1 }), false);
});
