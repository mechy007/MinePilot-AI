'use strict';

const { getBedrockSkillCoordinator } = require('./bedrock-skill-coordinator.cjs');
const { networkItemDescriptor } = require('./bedrock-survival-placement.cjs');

const REACH = 4.75;
const MAX_AGE_MS = 10000;
const TIMEOUT_MS = 7000;
const CONTAINER_BLOCKS = Object.freeze({
  'minecraft:chest': new Set([0]),
  'minecraft:trapped_chest': new Set([0]),
  'minecraft:barrel': new Set([0]),
  'minecraft:shulker_box': new Set([0]),
  'minecraft:furnace': new Set([2]),
  'minecraft:blast_furnace': new Set([27]),
  'minecraft:smoker': new Set([28]),
  'minecraft:crafting_table': new Set([1]),
  'minecraft:brewing_stand': new Set([4]),
  'minecraft:anvil': new Set([5]),
  'minecraft:chipped_anvil': new Set([5]),
  'minecraft:damaged_anvil': new Set([5]),
  'minecraft:dispenser': new Set([6]),
  'minecraft:dropper': new Set([7]),
  'minecraft:hopper': new Set([8]),
  'minecraft:grindstone': new Set([26]),
  'minecraft:stonecutter_block': new Set([29]),
  'minecraft:cartography_table': new Set([30]),
  'minecraft:smithing_table': new Set([33])
});

const FACES = Object.freeze({
  0: { click: { x: 0.5, y: 0, z: 0.5 } },
  1: { click: { x: 0.5, y: 1, z: 0.5 } },
  2: { click: { x: 0.5, y: 0.5, z: 0 } },
  3: { click: { x: 0.5, y: 0.5, z: 1 } },
  4: { click: { x: 0, y: 0.5, z: 0.5 } },
  5: { click: { x: 1, y: 0.5, z: 0.5 } }
});

function validBlockPosition(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    ['x','y','z'].every(key => Number.isInteger(value[key])) &&
    Math.abs(value.x) <= 30000000 && Math.abs(value.z) <= 30000000 &&
    value.y >= -64 && value.y <= 319;
}

function distance(a, b) {
  return Math.hypot(a.x-b.x, a.y-b.y, a.z-b.z);
}

function emptyItemDescriptor() {
  return {
    network_id: 0, count: 0, metadata: 0, has_stack_id: true,
    stack_id: 0, block_runtime_id: 0
  };
}

function buildOpenContainerPacket(input) {
  if (!validBlockPosition(input?.position) || !Number.isInteger(input?.face) ||
      !Object.hasOwn(FACES, input.face) || !Number.isInteger(input?.selectedSlot) ||
      input.selectedSlot < 0 || input.selectedSlot > 8 ||
      !input?.item || !Number.isInteger(input?.targetBlockId) ||
      input.targetBlockId < 0 || input.targetBlockId > 0xffffffff ||
      !input?.fromPosition || !['x','y','z'].every(key =>
        Number.isFinite(input.fromPosition[key]) && Math.abs(input.fromPosition[key]) <= 30000000))
    throw new TypeError('invalid_bedrock_container_open_transaction');
  const descriptor = input.item.empty === true
    ? emptyItemDescriptor() : networkItemDescriptor(input.item);
  if (!descriptor) throw new TypeError('server_inventory_item_descriptor_required');
  return {
    legacy_request_id: 0,
    transaction: {
      transaction_type: 'item_use',
      actions: [],
      action_type: 1,
      trigger_type: 1,
      position: { ...input.position },
      face: input.face,
      slot: input.selectedSlot,
      hand: 0,
      item: descriptor,
      from_position: { ...input.fromPosition },
      click_position: { ...FACES[input.face].click },
      target_block_id: input.targetBlockId,
      client_interact_prediction: 1,
      client_cooldown_state: 0
    }
  };
}

class BedrockContainerOpenExecutor {
  constructor(world, options = {}) {
    if (!world?.client || !world?.terrain || !world?.inventoryLedger || !world?.containerSessions)
      throw new TypeError('authenticated world, terrain, inventory ledger and container sessions required');
    this.world = world;
    this.clock = options.clock ?? world.clock ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
    this.coordinator = getBedrockSkillCoordinator(world, { clock: this.clock });
    this.pending = null;
    this.leaseToken = null;
    this.last = { status: 'idle', reason: 'no_container_open_request' };
    this.closed = false;
  }

  start(requestId, position, face = 1, confirmed = false) {
    const world = this.world;
    if (this.closed || world.closed) return { status: 'rejected', reason: 'container_open_executor_closed' };
    if (confirmed !== true) return { status: 'rejected', reason: 'confirmation_required' };
    if (this.pending) return { status: 'rejected', reason: 'container_open_request_busy' };
    if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(requestId))
      return { status: 'rejected', reason: 'invalid_gameplay_request_id' };
    if (world.itemStackNetManager !== true)
      return { status: 'blocked', reason: 'server_authoritative_inventory_not_negotiated' };
    if (world.playerGameMode !== 'survival' || world.spawned !== true ||
        !validBlockPosition(position) || !Number.isInteger(face) || !Object.hasOwn(FACES, face) ||
        !Number.isInteger(world.dimension) || !world.positionUsable?.())
      return { status: 'blocked', reason: 'fresh_survival_world_and_target_required' };
    if (world.manualInputState?.active === true || world.movement?.snapshot?.()?.manualActive === true ||
        world.autonomy?.snapshot?.()?.active === true ||
        world.gameplayAgent?.snapshot?.()?.active === true ||
        world.pendingCraft || world.pendingResourceGather || world.pendingBlockPlacement ||
        world.gameplayTransactions?.snapshot?.()?.pending ||
        world.survivalPlacement?.snapshot?.()?.pending)
      return { status: 'rejected', reason: 'another_gameplay_action_owns_the_world' };
    if (distance(world.position, position) > REACH)
      return { status: 'rejected', reason: 'container_out_of_reach' };
    const blockAge = world.terrain.observationAge?.(world.dimension, position.x, position.y, position.z);
    if (!Number.isFinite(blockAge) || blockAge < 0 || blockAge > MAX_AGE_MS)
      return { status: 'blocked', reason: 'fresh_server_container_block_observation_required' };
    const blockName = world.terrain.blockName(world.dimension, position.x, position.y, position.z);
    const allowedTypes = CONTAINER_BLOCKS[blockName];
    if (!allowedTypes)
      return { status: 'blocked', reason: 'observed_block_is_not_a_supported_container', blockName };
    const targetBlockId = world.terrain.blockId(world.dimension, position.x, position.y, position.z);
    if (!Number.isInteger(targetBlockId))
      return { status: 'blocked', reason: 'container_block_runtime_id_unavailable' };
    const selectedSlot = world.selectedHotbarSlot;
    if (!Number.isInteger(selectedSlot) || selectedSlot < 0 || selectedSlot > 8 ||
        !Number.isFinite(world.lastEquipmentAt) || this.clock() < world.lastEquipmentAt ||
        this.clock() - world.lastEquipmentAt > MAX_AGE_MS ||
        world.lastEquipmentSlot !== selectedSlot)
      return { status: 'blocked', reason: 'fresh_server_confirmed_held_item_required' };
    const inventory = world.inventoryLedger.containerSnapshot({
      window_id: 0, container: { container_id: 'hotbar_and_inventory' }
    }, { maxAgeMs: MAX_AGE_MS });
    if (!inventory.known || !inventory.fresh || !inventory.fullSnapshotFresh ||
        inventory.unresolvedItemCount !== 0 || inventory.generation !== world.inventoryLedger.snapshot().generation)
      return { status: 'blocked', reason: 'fresh_resolved_player_inventory_required' };
    const held = inventory.slots[selectedSlot];
    if (!held || held.fresh !== true ||
        held.networkId !== world.lastEquipmentNetworkId)
      return { status: 'blocked', reason: 'held_item_not_server_confirmed' };
    const packet = buildOpenContainerPacket({
      position, face, selectedSlot, item: held, targetBlockId,
      fromPosition: world.position
    });
    const lease = this.coordinator.acquireActionLease('container_open', {
      priority: 45, actionId: requestId, ttlMs: Math.min(12000, this.timeoutMs + 1000)
    });
    if (lease.status !== 'acquired')
      return { status: 'rejected', reason: lease.reason ?? 'shared_action_lease_unavailable',
        actionOwner: lease.owner ?? null };
    this.leaseToken = lease.lease.token;
    try {
      world.client.queue('inventory_transaction', packet);
    } catch {
      this.coordinator.releaseActionLease('container_open', this.leaseToken, 'item_use_transaction_write_failed');
      this.leaseToken = null;
      return { status: 'rejected', reason: 'bedrock_container_open_transaction_write_failed' };
    }
    const pending = {
      requestId, position: { ...position }, dimension: world.dimension,
      blockName, allowedTypes, startedAt: this.clock(), timer: null, leaseTimer: null
    };
    pending.timer = setTimeout(() => {
      if (this.pending === pending) this.finish('rejected', 'server_container_open_timeout');
    }, this.timeoutMs);
    pending.timer.unref?.();
    pending.leaseTimer = setInterval(() => {
      if (this.pending !== pending) return;
      const renewed = this.coordinator.heartbeatActionLease('container_open',
        this.leaseToken, Math.min(12000, this.timeoutMs + 1000));
      if (renewed.status !== 'renewed') this.finish('rejected', 'container_open_action_lease_lost');
    }, 1200);
    pending.leaseTimer.unref?.();
    this.pending = pending;
    this.last = { status: 'awaiting_server_confirmation',
      reason: 'waiting_for_server_container_open_event', requestId, blockName };
    return { status: 'accepted', reason: 'container_use_sent_waiting_for_server_open',
      requestId, blockName, awaitingServerConfirmation: true, executorStarted: true };
  }

  observeOpen(packet, dimension) {
    const pending = this.pending;
    if (!pending) return false;
    if (!this.ownsLease()) {
      this.finish('rejected', 'container_open_action_lease_lost');
      return false;
    }
    const position = packet?.position ?? packet?.pos;
    const type = packet?.window_type ?? packet?.type ?? packet?.container_type;
    const id = packet?.window_id ?? packet?.container_id;
    if (dimension !== pending.dimension || !validBlockPosition(position) ||
        position.x !== pending.position.x || position.y !== pending.position.y ||
        position.z !== pending.position.z || !pending.allowedTypes.has(type) ||
        !Number.isInteger(id) || id < 1 || id > 127) return false;
    const observed = this.world.containerSessions.snapshot().open.find(window =>
      window.windowId === id && window.dimension === pending.dimension &&
      window.position.x === position.x && window.position.y === position.y &&
      window.position.z === position.z);
    if (!observed) return false;
    return this.finish('ok', 'server_container_open_verified', {
      status: 'ok', reason: 'server_container_open_verified', kind: 'container_open',
      requestId: pending.requestId, windowId: id, containerType: type,
      position: { ...position }, serverOpenVerified: true,
      postconditionVerified: true, openedAt: observed.openedAt, completedAt: this.clock()
    });
  }

  ownsLease() {
    const lease = this.coordinator.snapshot()?.lease;
    return !!this.leaseToken && lease?.owner === 'container_open' && lease?.token === this.leaseToken;
  }

  finish(status, reason, details = null) {
    const pending = this.pending;
    if (!pending) return false;
    this.pending = null;
    if (pending.timer) clearTimeout(pending.timer);
    if (pending.leaseTimer) clearInterval(pending.leaseTimer);
    if (this.leaseToken) {
      this.coordinator.releaseActionLease('container_open', this.leaseToken, reason);
      this.leaseToken = null;
    }
    this.last = details ?? {
      status, reason, requestId: pending.requestId, serverOpenVerified: false,
      completedAt: this.clock()
    };
    this.coordinator.recordOutcome('container_open', status === 'ok' ? 'verified'
      : reason.includes('preempted') ? 'interrupted' : 'failed', {
      requestId: pending.requestId, reason, serverOpenVerified: status === 'ok'
    });
    try { this.world.recordContainerOpenCompletion?.({ ...this.last }); } catch {}
    return true;
  }

  cancel(reason = 'cancelled') { return this.finish('rejected', reason); }
  close(reason = 'session_closed') {
    if (this.closed) return;
    this.closed = true;
    this.cancel(reason);
  }
  snapshot() {
    return {
      version: 'minepilot.bedrock-container-open.v1', closed: this.closed,
      pending: this.pending ? {
        requestId: this.pending.requestId, position: { ...this.pending.position },
        blockName: this.pending.blockName, ageMs: Math.max(0, this.clock() - this.pending.startedAt)
      } : null,
      last: { ...this.last }
    };
  }
}

module.exports = { BedrockContainerOpenExecutor, buildOpenContainerPacket, CONTAINER_BLOCKS };
