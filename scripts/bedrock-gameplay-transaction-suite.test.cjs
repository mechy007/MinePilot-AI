'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const { BedrockInventoryLedger } = require('./bedrock-inventory-ledger.cjs');
const { BedrockStackRequestManager } = require('./bedrock-stack-request-manager.cjs');
const { BedrockGameplayTransactionSuite, planContainerTransfer, planDropItem, planEquipmentChange } =
  require('./bedrock-gameplay-transaction-suite.cjs');

class Client extends EventEmitter {
  sent = [];
  queue(name, payload) { this.sent.push({ name, payload }); }
}

const item = (network_id, count, stack_id) => ({
  network_id, count, metadata: 0, has_stack_id: true, stack_id, block_runtime_id: 0
});
const empty = () => item(0, 0, 0);
const full = (window_id, container, input) => ({
  window_id, container, input, storage_item: empty()
});
const responseFor = client => {
  const request = client.sent.filter(packet => packet.name === 'item_stack_request').at(-1)
    ?.payload.requests[0];
  assert.ok(request);
  client.emit('item_stack_response', { responses: [{ request_id: request.request_id, status: 'ok', containers: [] }] });
};

test('plans exact cross-container transfer using server-issued source and empty-destination stack IDs', () => {
  const ledger = new BedrockInventoryLedger({ clock: () => 1000 });
  const player = { container_id: 'hotbar_and_inventory' };
  const chest = { container_id: 'container', dynamic_container_id: 7 };
  ledger.observeItemRegistry({ itemstates: [{ runtime_id: 5, name: 'minecraft:oak_log' }] });
  ledger.observeContent(full(0, player, Array.from({ length: 36 }, (_, i) => i === 9
    ? item(5, 12, 31) : empty())));
  ledger.observeContent(full(2, chest, Array.from({ length: 27 }, (_, i) => i === 3
    ? empty() : empty())));
  const plan = planContainerTransfer(ledger,
    { window_id: 0, container: player, slot: 9 },
    { window_id: 2, container: chest, slot: 3 }, 4);
  assert.equal(plan.status, 'ready');
  assert.equal(plan.executable, false);
  assert.equal(plan.action.type_id, 'take');
  assert.equal(plan.action.source.slot_type.container_id, 'hotbar_and_inventory');
  assert.equal(plan.action.destination.slot_type.container_id, 'container');
});

test('transfer only completes after matching Bedrock acknowledgement and two fresh slot postconditions', async () => {
  const client = new Client();
  const ledger = new BedrockInventoryLedger({ clock: () => 1000 });
  const player = { container_id: 'hotbar_and_inventory' };
  const chest = { container_id: 'container', dynamic_container_id: 7 };
  ledger.observeItemRegistry({ itemstates: [{ runtime_id: 5, name: 'minecraft:oak_log' }] });
  const playerSlots = Array.from({ length: 36 }, () => empty());
  playerSlots[9] = item(5, 12, 31);
  const chestSlots = Array.from({ length: 27 }, () => empty());
  ledger.observeContent(full(0, player, playerSlots));
  ledger.observeContent(full(2, chest, chestSlots));
  const manager = new BedrockStackRequestManager(client, { isEnabled: () => true });
  const completions = [];
  const suite = new BedrockGameplayTransactionSuite({
    ledger, stackRequests: manager, clock: () => 1000,
    onComplete: detail => completions.push(detail)
  });
  const result = suite.startTransfer('chest-transfer-1',
    { window_id: 0, container: player, slot: 9 },
    { window_id: 2, container: chest, slot: 0 }, 4, true);
  assert.equal(result.status, 'accepted');
  assert.equal(completions.length, 0);
  const request = client.sent[0].payload.requests[0];
  assert.equal(request.actions[0].type_id, 'take');
  // The request acknowledgement alone cannot finish the gameplay action.
  responseFor(client);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(completions.length, 0);
  const movedPlayer = [...playerSlots];
  movedPlayer[9] = item(5, 8, 42);
  const movedChest = [...chestSlots];
  movedChest[0] = item(5, 4, 43);
  ledger.observeContent(full(0, player, movedPlayer));
  ledger.observeContent(full(2, chest, movedChest));
  assert.equal(suite.observeInventory(), true);
  assert.equal(suite.snapshot().last.status, 'ok');
  assert.equal(suite.snapshot().last.postconditionVerified, true);
  assert.equal(completions.length, 1);
  manager.close();
  suite.close();
});

test('container transfer refuses stale or closed server window ownership', () => {
  const client = new Client();
  const ledger = new BedrockInventoryLedger({ clock: () => 1000 });
  const player = { container_id: 'hotbar_and_inventory' };
  const chest = { container_id: 'container', dynamic_container_id: 7 };
  ledger.observeItemRegistry({ itemstates: [{ runtime_id: 5, name: 'minecraft:oak_log' }] });
  const playerSlots = Array.from({ length: 36 }, () => empty());
  playerSlots[9] = item(5, 5, 31);
  ledger.observeContent(full(0, player, playerSlots));
  ledger.observeContent(full(2, chest, Array.from({ length: 27 }, () => empty())));
  const manager = new BedrockStackRequestManager(client, { isEnabled: () => true });
  const suite = new BedrockGameplayTransactionSuite({
    ledger, stackRequests: manager, clock: () => 1000,
    isAddressOpen: address => address.window_id === 0 || address.window_id === 'inventory'
  });
  const result = suite.startTransfer('closed-window', 
    { window_id: 0, container: player, slot: 9 },
    { window_id: 2, container: chest, slot: 0 }, 2, true);
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'server_open_container_session_required');
  assert.equal(client.sent.length, 0);
  manager.close();
  suite.close();
});

test('drop planner requires a resolved fresh player slot and builds a non-random Bedrock drop request', () => {
  const ledger = new BedrockInventoryLedger({ clock: () => 1000 });
  const player = { container_id: 'hotbar_and_inventory' };
  ledger.observeItemRegistry({ itemstates: [{ runtime_id: 5, name: 'minecraft:oak_log' }] });
  const slots = Array.from({ length: 36 }, () => empty());
  slots[4] = item(5, 7, 41);
  ledger.observeContent(full(0, player, slots));
  const plan = planDropItem(ledger,
    { window_id: 0, container: player, slot: 4 }, 3);
  assert.equal(plan.status, 'ready');
  assert.equal(plan.executable, false);
  assert.equal(plan.itemName, 'minecraft:oak_log');
  assert.equal(plan.action.type_id, 'drop');
  assert.equal(plan.action.count, 3);
  assert.equal(plan.action.randomly, false);
  assert.equal(plan.action.source.stack_id, 41);
  assert.equal(plan.sourceAfter.count, 4);
});

test('drop requires explicit confirmation and completes only after response plus exact server slot decrement', async () => {
  const client = new Client();
  const ledger = new BedrockInventoryLedger({ clock: () => 1000 });
  const player = { container_id: 'hotbar_and_inventory' };
  ledger.observeItemRegistry({ itemstates: [{ runtime_id: 5, name: 'minecraft:oak_log' }] });
  const before = Array.from({ length: 36 }, () => empty());
  before[4] = item(5, 7, 41);
  ledger.observeContent(full(0, player, before));
  const manager = new BedrockStackRequestManager(client, { isEnabled: () => true });
  const suite = new BedrockGameplayTransactionSuite({ ledger, stackRequests: manager, clock: () => 1000 });
  const address = { window_id: 0, container: player, slot: 4 };
  assert.equal(suite.startDrop('drop-unconfirmed', address, 3, false).reason, 'confirmation_required');
  const result = suite.startDrop('drop-1', address, 3, true);
  assert.equal(result.status, 'accepted');
  assert.equal(client.sent[0].payload.requests[0].actions[0].type_id, 'drop');
  assert.equal(client.sent[0].payload.requests[0].actions[0].count, 3);
  responseFor(client);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(suite.snapshot().last.status, 'awaiting_server_confirmation');
  const after = [...before];
  after[4] = item(5, 4, 42);
  ledger.observeContent(full(0, player, after));
  assert.equal(suite.observeInventory(), true);
  assert.equal(suite.snapshot().last.status, 'ok');
  assert.equal(suite.snapshot().last.kind, 'drop_item');
  assert.equal(suite.snapshot().last.serverAcknowledged, true);
  assert.equal(suite.snapshot().last.postconditionVerified, true);
  manager.close();
  suite.close();
});

test('consume-food action is allowlisted only for fresh safe food and low hunger, then verifies hunger plus inventory', async () => {
  const client = new Client();
  const ledger = new BedrockInventoryLedger({ clock: () => 1000 });
  const player = { container_id: 'hotbar_and_inventory' };
  ledger.observeItemRegistry({ itemstates: [{ runtime_id: 7, name: 'minecraft:bread' }] });
  const slots = Array.from({ length: 36 }, () => empty());
  slots[0] = item(7, 2, 71);
  ledger.observeContent(full(0, player, slots));
  const manager = new BedrockStackRequestManager(client, { isEnabled: () => true });
  let now = 1000;
  let hunger = { value: 8, observedAt: 1000 };
  const suite = new BedrockGameplayTransactionSuite({
    ledger, stackRequests: manager, getHunger: () => hunger, clock: () => now
  });
  const result = suite.startConsumeFood('eat-bread-1',
    { window_id: 0, container: player, slot: 0 }, true);
  assert.equal(result.status, 'accepted');
  assert.equal(client.sent[0].payload.requests[0].actions[0].type_id, 'consume');
  assert.equal(client.sent[0].payload.requests[0].actions[0].count, 1);
  responseFor(client);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(suite.snapshot().last.status, 'awaiting_server_confirmation');
  const after = [...slots];
  after[0] = item(7, 1, 72);
  now = 1001;
  ledger.observeContent(full(0, player, after));
  hunger = { value: 14, observedAt: 1001 };
  assert.equal(suite.observeInventory(), true);
  assert.equal(suite.snapshot().last.status, 'ok');
  assert.equal(suite.snapshot().last.food, 'minecraft:bread');
  manager.close();
  suite.close();
});

test('food use refuses hunger-full, unknown hunger, non-food, stale and unconfirmed attempts', () => {
  const client = new Client();
  const ledger = new BedrockInventoryLedger({ clock: () => 1000 });
  const player = { container_id: 'hotbar_and_inventory' };
  ledger.observeItemRegistry({ itemstates: [
    { runtime_id: 7, name: 'minecraft:bread' },
    { runtime_id: 8, name: 'minecraft:diamond' }
  ] });
  const slots = Array.from({ length: 36 }, () => empty());
  slots[0] = item(7, 2, 71);
  slots[1] = item(8, 1, 81);
  ledger.observeContent(full(0, player, slots));
  const manager = new BedrockStackRequestManager(client, { isEnabled: () => true });
  const suite = new BedrockGameplayTransactionSuite({
    ledger, stackRequests: manager, getHunger: () => ({ value: 20, observedAt: 1000 }), clock: () => 1000
  });
  assert.equal(suite.startConsumeFood('eat-no-confirm',
    { window_id: 0, container: player, slot: 0 }, false).reason, 'confirmation_required');
  assert.equal(suite.startConsumeFood('eat-full',
    { window_id: 0, container: player, slot: 0 }, true).reason, 'hunger_already_full');
  assert.equal(suite.startConsumeFood('eat-diamond',
    { window_id: 0, container: player, slot: 1 }, true).reason, 'item_not_in_safe_food_allowlist');
  const staleSuite = new BedrockGameplayTransactionSuite({
    ledger, stackRequests: manager, getHunger: () => ({ value: 8, observedAt: 1000 }),
    clock: () => 20000
  });
  assert.equal(staleSuite.startConsumeFood('eat-stale-hunger',
    { window_id: 0, container: player, slot: 0 }, true).reason, 'fresh_server_hunger_required');
  const unknownSuite = new BedrockGameplayTransactionSuite({
    ledger, stackRequests: manager, getHunger: () => null, clock: () => 1000
  });
  assert.equal(unknownSuite.startConsumeFood('eat-unknown-hunger',
    { window_id: 0, container: player, slot: 0 }, true).reason, 'fresh_server_hunger_required');
  assert.equal(client.sent.length, 0);
  manager.close();
  suite.close();
  staleSuite.close();
  unknownSuite.close();
});

test('transfer planner fails closed on stale inventory, missing stack IDs and occupied destination', () => {
  let now = 1000;
  const ledger = new BedrockInventoryLedger({ clock: () => now });
  const player = { container_id: 'hotbar_and_inventory' };
  const slots = Array.from({ length: 36 }, () => empty());
  slots[0] = item(5, 3, 50);
  slots[1] = item(5, 1, 51);
  ledger.observeContent(full(0, player, slots));
  const source = { window_id: 0, container: player, slot: 0 };
  const destination = { window_id: 0, container: player, slot: 1 };
  assert.equal(planContainerTransfer(ledger, source, destination, 1).reason,
    'transfer_destination_must_be_server_confirmed_empty');
  now = 20000;
  assert.equal(planContainerTransfer(ledger, source,
    { window_id: 0, container: player, slot: 2 }, 1).reason,
    'fresh_full_container_snapshot_required');
});


test('armor equipment move requires a fresh player and armor snapshot and verifies both slot deltas', async () => {
  const client = new Client();
  let now = 1000;
  const ledger = new BedrockInventoryLedger({ clock: () => now });
  const player = { container_id: 'hotbar_and_inventory' };
  const armor = { container_id: 'armor' };
  ledger.observeItemRegistry({ itemstates: [{ runtime_id: 11, name: 'minecraft:diamond_helmet' }] });
  const playerSlots = Array.from({ length: 36 }, () => empty());
  playerSlots[10] = item(11, 2, 111);
  const armorSlots = Array.from({ length: 4 }, () => empty());
  ledger.observeContent(full(0, player, playerSlots));
  ledger.observeContent(full(0, armor, armorSlots));

  const source = { window_id: 0, container: player, slot: 10 };
  const destination = { window_id: 0, container: armor, slot: 0 };
  const plan = planEquipmentChange(ledger, source, destination);
  assert.equal(plan.status, 'ready');
  assert.equal(plan.action.type_id, 'take');
  assert.equal(plan.action.count, 1);
  assert.equal(plan.equipmentSlot.containerId, 'armor');

  const manager = new BedrockStackRequestManager(client, { isEnabled: () => true });
  const suite = new BedrockGameplayTransactionSuite({ ledger, stackRequests: manager, clock: () => now });
  const result = suite.startEquip('equip-diamond-helmet', source, destination, true);
  assert.equal(result.status, 'accepted');
  assert.equal(client.sent[0].payload.requests[0].actions[0].type_id, 'take');
  responseFor(client);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(suite.snapshot().last.status, 'awaiting_server_confirmation');

  const movedPlayer = [...playerSlots];
  movedPlayer[10] = item(11, 1, 112);
  const equippedArmor = [...armorSlots];
  equippedArmor[0] = item(11, 1, 113);
  now = 1010;
  ledger.observeContent(full(0, player, movedPlayer));
  ledger.observeContent(full(0, armor, equippedArmor));
  assert.equal(suite.observeInventory(), true);
  const completed = suite.snapshot().last;
  assert.equal(completed.status, 'ok');
  assert.equal(completed.kind, 'equip_item');
  assert.equal(completed.serverAcknowledged, true);
  assert.equal(completed.postconditionVerified, true);
  assert.equal(completed.equipmentSlot.containerId, 'armor');
  manager.close();
  suite.close();
});

test('occupied armor slot uses a verified swap and rejects incompatible armor destinations', () => {
  const ledger = new BedrockInventoryLedger({ clock: () => 1000 });
  const player = { container_id: 'hotbar_and_inventory' };
  const armor = { container_id: 'armor' };
  ledger.observeItemRegistry({ itemstates: [
    { runtime_id: 11, name: 'minecraft:diamond_helmet' },
    { runtime_id: 12, name: 'minecraft:iron_helmet' },
    { runtime_id: 13, name: 'minecraft:diamond_chestplate' }
  ] });
  const playerSlots = Array.from({ length: 36 }, () => empty());
  playerSlots[10] = item(11, 1, 111);
  const armorSlots = Array.from({ length: 4 }, () => empty());
  armorSlots[0] = item(12, 1, 121);
  ledger.observeContent(full(0, player, playerSlots));
  ledger.observeContent(full(0, armor, armorSlots));

  const source = { window_id: 0, container: player, slot: 10 };
  const helmetSlot = { window_id: 0, container: armor, slot: 0 };
  const plan = planEquipmentChange(ledger, source, helmetSlot);
  assert.equal(plan.status, 'ready');
  assert.equal(plan.action.type_id, 'swap');
  assert.equal(plan.sourceAfter.networkId, 12);
  assert.equal(plan.destinationAfter.networkId, 11);
  assert.equal(planEquipmentChange(ledger, source,
    { window_id: 0, container: armor, slot: 1 }).reason, 'item_incompatible_with_armor_slot');
});

test('inventory transaction retries one known-not-sent busy request only while its authoritative preconditions stay unchanged', async () => {
  const client = new Client();
  const ledger = new BedrockInventoryLedger({ clock: () => 1000 });
  const player = { container_id: 'hotbar_and_inventory' };
  ledger.observeItemRegistry({ itemstates: [{ runtime_id: 5, name: 'minecraft:oak_log' }] });
  const playerSlots = Array.from({ length: 36 }, () => empty());
  playerSlots[9] = item(5, 12, 31);
  ledger.observeContent(full(0, player, playerSlots));

  const manager = new BedrockStackRequestManager(client, { isEnabled: () => true });
  const busyRequest = manager.send([{ type_id: 'take', count: 1,
    source: { slot_type: { container_id: 'hotbar_and_inventory' }, slot: 9, stack_id: 31 },
    destination: { slot_type: { container_id: 'hotbar_and_inventory' }, slot: 0, stack_id: 0 }
  }]);
  const suite = new BedrockGameplayTransactionSuite({
    ledger, stackRequests: manager, clock: () => 1000, retryDelayMs: 10, maxSafeRetries: 1
  });
  const source = { window_id: 0, container: player, slot: 9 };
  const destination = { window_id: 0, container: player, slot: 0 };
  const result = suite.startTransfer('safe-busy-retry', source, destination, 4, true);
  assert.equal(result.status, 'accepted');
  await Promise.resolve();
  client.emit('item_stack_response', { responses: [{ request_id: -1, status: 'ok' }] });
  await busyRequest;
  await new Promise(resolve => setTimeout(resolve, 25));

  const requests = client.sent.filter(packet => packet.name === 'item_stack_request');
  assert.equal(requests.length, 2, 'the busy request was retried once after the other request cleared');
  assert.equal(requests[1].payload.requests[0].request_id, -3);
  responseFor(client);
  await Promise.resolve();
  await Promise.resolve();
  const moved = [...playerSlots];
  moved[9] = item(5, 8, 41);
  moved[0] = item(5, 4, 42);
  ledger.observeContent(full(0, player, moved));
  assert.equal(suite.observeInventory(), true);
  assert.equal(suite.snapshot().last.status, 'ok');
  assert.equal(suite.snapshot().last.attempts, 2);
  assert.equal(suite.snapshot().last.safeRetries, 1);
  manager.close();
  suite.close();
});


test('offhand equipment planning uses the server-observed offhand container and one-item take', () => {
  const ledger = new BedrockInventoryLedger({ clock: () => 1000 });
  const player = { container_id: 'hotbar_and_inventory' };
  const offhand = { container_id: 'offhand' };
  ledger.observeItemRegistry({ itemstates: [{ runtime_id: 21, name: 'minecraft:shield' }] });
  const playerSlots = Array.from({ length: 36 }, () => empty());
  playerSlots[12] = item(21, 1, 211);
  ledger.observeContent(full(0, player, playerSlots));
  ledger.observeContent(full(0, offhand, [empty()]));
  const plan = planEquipmentChange(ledger,
    { window_id: 0, container: player, slot: 12 },
    { window_id: 0, container: offhand, slot: 0 });
  assert.equal(plan.status, 'ready');
  assert.equal(plan.action.type_id, 'take');
  assert.equal(plan.action.count, 1);
  assert.equal(plan.equipmentSlot.containerId, 'offhand');
});

test('busy retry is cancelled when the server inventory changes before the request can be sent', async () => {
  const client = new Client();
  const ledger = new BedrockInventoryLedger({ clock: () => 1000 });
  const player = { container_id: 'hotbar_and_inventory' };
  ledger.observeItemRegistry({ itemstates: [{ runtime_id: 5, name: 'minecraft:oak_log' }] });
  const playerSlots = Array.from({ length: 36 }, () => empty());
  playerSlots[9] = item(5, 12, 31);
  ledger.observeContent(full(0, player, playerSlots));
  const manager = new BedrockStackRequestManager(client, { isEnabled: () => true });
  const busyRequest = manager.send([{ type_id: 'take', count: 1,
    source: { slot_type: { container_id: 'hotbar_and_inventory' }, slot: 9, stack_id: 31 },
    destination: { slot_type: { container_id: 'hotbar_and_inventory' }, slot: 0, stack_id: 0 }
  }]);
  const suite = new BedrockGameplayTransactionSuite({
    ledger, stackRequests: manager, clock: () => 1000, retryDelayMs: 10, maxSafeRetries: 1
  });
  const result = suite.startTransfer('stale-busy-retry',
    { window_id: 0, container: player, slot: 9 },
    { window_id: 0, container: player, slot: 0 }, 4, true);
  assert.equal(result.status, 'accepted');
  await Promise.resolve();
  const changed = [...playerSlots];
  changed[9] = item(5, 11, 32);
  ledger.observeContent(full(0, player, changed));
  client.emit('item_stack_response', { responses: [{ request_id: -1, status: 'ok' }] });
  await busyRequest;
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(client.sent.filter(packet => packet.name === 'item_stack_request').length, 1);
  assert.equal(suite.snapshot().last.reason, 'inventory_precondition_changed_before_safe_retry');
  manager.close();
  suite.close();
});
