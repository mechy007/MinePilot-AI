'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { BedrockGameplayBridge } = require('./bedrock-gameplay-bridge.cjs');

class Client extends EventEmitter {
  sent = [];
  queue(packet, value) { this.sent.push({ packet, value }); }
}

test('explicit ODYSSEY crafting dispatch starts a recursive Bedrock workflow; preview remains separate', () => {
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client).start();
  client.emit('start_game', {
    runtime_entity_id: 123n,
    player_position: { x: 8.5, y: 64, z: 10.5 },
    dimension: 0,
    current_tick: 100n,
    movement_authority: 1
  });
  client.emit('spawn');
  client.emit('level_chunk', { x: 0, z: 0, dimension: 0 });
  bridge.layerEight = null;
  bridge.itemStackNetManager = true;
  let inventoryItems = [{ empty: false, slot: 0, itemName: 'minecraft:oak_log', count: 1 }];
  bridge.inventoryLedger = {
    playerInventory: () => ({
      known: true, fresh: true, fullSnapshotFresh: true, registryKnown: true,
      unresolvedItemCount: 0, generation: 1, revision: 1, observedAt: Date.now(),
      items: inventoryItems.map(item => ({ ...item }))
    }),
    snapshot: () => ({ player: { known: true, fresh: true, items: [] }, windows: [] })
  };
  bridge.recipeCatalog = { recipes: [
    { supported: true, id: 'oak_planks', networkId: 11, resultItem: 'minecraft:oak_planks',
      resultCount: 4, ingredients: [{ name: 'minecraft:oak_log', count: 1 }] },
    { supported: true, id: 'crafting_table', networkId: 12, resultItem: 'minecraft:crafting_table',
      resultCount: 1, ingredients: [{ name: 'minecraft:oak_planks', count: 4 }] }
  ] };
  const calls = [];
  bridge.startCraftRecipe = (raw, args) => {
    calls.push({ raw: { ...raw }, args: { ...args } });
    bridge.pendingCraft = { requestId: raw.requestId };
    bridge.lastCraft = { requestId: raw.requestId, status: 'awaiting_server_confirmation' };
    return { status: 'accepted' };
  };

  const preview = bridge.execute({
    version: 'minepilot.gameplay.v1', requestId: 'craft-preview',
    action: 'native_skill_start', confirmed: true, skillId: 'odyssey_craft_crafting_table'
  });
  assert.equal(preview.executable, false);
  assert.equal(preview.dispatchAllowed, false);
  assert.equal(calls.length, 0);

  const started = bridge.execute({
    version: 'minepilot.gameplay.v1', requestId: 'craft-run',
    action: 'native_skill_start', confirmed: true, execute: true,
    skillId: 'odyssey_craft_crafting_table'
  });
  assert.equal(started.status, 'running');
  assert.equal(started.accepted, true);
  assert.equal(started.executable, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args.resultItem, 'minecraft:oak_planks');

  bridge.pendingCraft = null;
  inventoryItems = [{ empty: false, slot: 0, itemName: 'minecraft:oak_planks', count: 4 }];
  bridge.lastCraft = {
    requestId: calls[0].raw.requestId, status: 'ok',
    serverAcknowledged: true, inventoryVerified: true
  };
  bridge.tickLearning();
  const afterFirstAck = bridge.snapshot();
  assert.equal(calls.length, 2, JSON.stringify({ workflow: afterFirstAck.odysseyWorkflow,
    crafting: afterFirstAck.crafting, learningRuntime: afterFirstAck.learningRuntime }));
  assert.equal(calls[1].args.resultItem, 'minecraft:crafting_table');

  bridge.pendingCraft = null;
  inventoryItems = [{ empty: false, slot: 0, itemName: 'minecraft:crafting_table', count: 1 }];
  bridge.lastCraft = {
    requestId: calls[1].raw.requestId, status: 'ok',
    serverAcknowledged: true, inventoryVerified: true
  };
  bridge.tickLearning();
  const status = bridge.snapshot().odysseyWorkflow;
  assert.equal(status.status, 'completed');
  assert.equal(status.stepIndex, status.stepCount);
  bridge.stop();
});

test('ODYSSEY execution rejects non-crafting families until their Bedrock executor exists', () => {
  const client = new Client();
  const bridge = new BedrockGameplayBridge(client).start();
  client.emit('start_game', {
    runtime_entity_id: 123n,
    player_position: { x: 8.5, y: 64, z: 10.5 },
    dimension: 0,
    current_tick: 100n,
    movement_authority: 1
  });
  client.emit('spawn');
  client.emit('level_chunk', { x: 0, z: 0, dimension: 0 });
  bridge.layerEight = null;
  const result = bridge.execute({
    version: 'minepilot.gameplay.v1', requestId: 'combat-run',
    action: 'native_skill_start', confirmed: true, execute: true,
    skillId: 'odyssey_kill_one_zombie'
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.executable, false);
  assert.equal(result.reason, 'bedrock_executor_not_registered');
  bridge.stop();
});
