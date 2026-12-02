'use strict';

const FACE = Object.freeze({
  0: { dx: 0, dy: -1, dz: 0, click: { x: 0.5, y: 0, z: 0.5 } },
  1: { dx: 0, dy: 1, dz: 0, click: { x: 0.5, y: 1, z: 0.5 } },
  2: { dx: 0, dy: 0, dz: -1, click: { x: 0.5, y: 0.5, z: 0 } },
  3: { dx: 0, dy: 0, dz: 1, click: { x: 0.5, y: 0.5, z: 1 } },
  4: { dx: -1, dy: 0, dz: 0, click: { x: 0, y: 0.5, z: 0.5 } },
  5: { dx: 1, dy: 0, dz: 0, click: { x: 1, y: 0.5, z: 0.5 } }
});
const MAX_REACH = 4.75;
const MAX_AGE_MS = 10000;
const TIMEOUT_MS = 10000;
const { getBedrockSkillCoordinator } = require('./bedrock-skill-coordinator.cjs');

function intPosition(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    ['x','y','z'].every(axis => Number.isInteger(value[axis])) &&
    Math.abs(value.x) <= 30000000 && Math.abs(value.z) <= 30000000 &&
    value.y >= -256 && value.y <= 512;
}

function validPlayerPosition(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    ['x','y','z'].every(axis => Number.isFinite(value[axis])) &&
    Math.abs(value.x) <= 30000000 && Math.abs(value.z) <= 30000000 &&
    value.y >= -256 && value.y <= 512;
}

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function networkItemDescriptor(item) {
  if (!item || item.empty || !Number.isInteger(item.networkId) ||
      item.networkId <= 0 || !Number.isInteger(item.count) || item.count <= 0 ||
      item.hasStackId !== true || !Number.isInteger(item.stackId) ||
      !Number.isInteger(item.metadata) || !Number.isInteger(item.blockRuntimeId))
    return null;
  return {
    network_id: item.networkId,
    count: item.count,
    metadata: item.metadata,
    has_stack_id: true,
    stack_id: item.stackId,
    block_runtime_id: item.blockRuntimeId
  };
}

function expectedBlockRuntimeIds(terrain, blockName) {
  if (!(terrain?.registry instanceof Map) || typeof blockName !== 'string') return [];
  return [...terrain.registry.entries()]
    .filter(([, entry]) => entry?.name === blockName)
    .map(([runtimeId]) => runtimeId)
    .filter(Number.isInteger);
}

function buildPlacementPacket(input) {
  if (!intPosition(input?.supportPosition) || !Number.isInteger(input?.face) ||
      !Object.hasOwn(FACE, input.face) || !intPosition(input?.targetPosition) ||
      !Number.isInteger(input?.selectedSlot) || input.selectedSlot < 0 || input.selectedSlot > 8 ||
      !input?.item || !Number.isInteger(input?.supportRuntimeId) ||
      input.supportRuntimeId < 0 || input.supportRuntimeId > 0xffffffff ||
      !input?.fromPosition || !['x','y','z'].every(axis =>
        Number.isFinite(input.fromPosition[axis]) && Math.abs(input.fromPosition[axis]) <= 30000000))
    throw new TypeError('invalid_bedrock_survival_placement_packet_input');
  const descriptor = networkItemDescriptor(input.item);
  if (!descriptor) throw new TypeError('server_network_item_descriptor_required');
  return {
    legacy_request_id: 0,
    transaction: {
      transaction_type: 'item_use',
      actions: [],
      action_type: 0,
      trigger_type: 1,
      position: { ...input.supportPosition },
      face: input.face,
      slot: input.selectedSlot,
      hand: 0,
      item: descriptor,
      from_position: { ...input.fromPosition },
      click_position: { ...FACE[input.face].click },
      target_block_id: input.supportRuntimeId,
      client_interact_prediction: 1,
      client_cooldown_state: 0
    }
  };
}

class BedrockSurvivalPlacement {
  constructor(world, options = {}) {
    if (!world || !world.client || !world.inventoryLedger || !world.terrain)
      throw new TypeError('authenticated Bedrock world, inventory ledger and terrain are required');
    this.world = world;
    this.clock = options.clock ?? world.clock ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
    this.pending = null;
    this.last = { status: 'idle', reason: 'no_survival_placement' };
    this.closed = false;
    this.coordinator = getBedrockSkillCoordinator(world, { clock: this.clock });
    this.actionLeaseToken = null;
  }

  start(requestId, supportPosition, face, confirmed = false, expectedItemName = null) {
    const world = this.world;
    if (this.closed || world.closed) return { status: 'rejected', reason: 'world_interaction_closed' };
    if (confirmed !== true) return { status: 'rejected', reason: 'confirmation_required' };
    if (this.pending) return { status: 'rejected', reason: 'survival_placement_busy' };
    if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(requestId))
      return { status: 'rejected', reason: 'invalid_gameplay_request_id' };
    if (world.itemStackNetManager !== true)
      return { status: 'blocked', reason: 'server_authoritative_inventory_not_negotiated' };
    if (world.playerGameMode !== 'survival')
      return { status: 'blocked', reason: 'survival_game_mode_required' };
    if (world.spawned !== true || !intPosition(supportPosition) || !Number.isInteger(face) ||
        !Object.hasOwn(FACE, face) || !validPlayerPosition(world.position) ||
        !Number.isInteger(world.dimension))
      return { status: 'blocked', reason: 'fresh_survival_world_and_target_required' };
    if (world.positionUsable?.() !== true)
      return { status: 'blocked', reason: 'fresh_server_position_required' };
    if (world.manualInputState?.active === true ||
        world.movement?.snapshot?.()?.manualActive === true ||
        world.autonomy?.snapshot?.()?.active === true ||
        world.gameplayAgent?.snapshot?.()?.active === true ||
        world.pendingCraft || world.pendingResourceGather || world.pendingBlockPlacement ||
        world.gameplayTransactions?.snapshot?.()?.pending)
      return { status: 'rejected', reason: 'another_gameplay_action_owns_the_world' };
    const targetPosition = {
      x: supportPosition.x + FACE[face].dx,
      y: supportPosition.y + FACE[face].dy,
      z: supportPosition.z + FACE[face].dz
    };
    if (targetPosition.y < -64 || targetPosition.y > 319)
      return { status: 'rejected', reason: 'target_outside_bedrock_build_height' };
    if (distance(world.position, targetPosition) > MAX_REACH)
      return { status: 'rejected', reason: 'placement_target_out_of_reach' };
    const supportAge = world.terrain.observationAge?.(world.dimension,
      supportPosition.x, supportPosition.y, supportPosition.z);
    const targetAge = world.terrain.observationAge?.(world.dimension,
      targetPosition.x, targetPosition.y, targetPosition.z);
    if (!Number.isFinite(supportAge) || !Number.isFinite(targetAge) ||
        supportAge < 0 || targetAge < 0 || supportAge > MAX_AGE_MS || targetAge > MAX_AGE_MS)
      return { status: 'blocked', reason: 'fresh_support_and_target_block_observations_required' };
    const supportName = world.terrain.blockName(world.dimension,
      supportPosition.x, supportPosition.y, supportPosition.z);
    if (!supportName || world.terrain.kind(world.dimension,
      supportPosition.x, supportPosition.y, supportPosition.z) !== 'solid')
      return { status: 'blocked', reason: 'known_full_solid_support_block_required' };
    if (world.terrain.blockName(world.dimension,
      targetPosition.x, targetPosition.y, targetPosition.z) !== 'minecraft:air')
      return { status: 'blocked', reason: 'known_air_target_cell_required' };
    const supportRuntimeId = world.terrain.blockId(world.dimension,
      supportPosition.x, supportPosition.y, supportPosition.z);
    if (!Number.isInteger(supportRuntimeId))
      return { status: 'blocked', reason: 'support_block_runtime_id_unavailable' };
    const selectedSlot = world.selectedHotbarSlot;
    if (!Number.isInteger(selectedSlot) || selectedSlot < 0 || selectedSlot > 8 ||
        !Number.isFinite(world.lastEquipmentAt) || this.clock() < world.lastEquipmentAt ||
        this.clock() - world.lastEquipmentAt > MAX_AGE_MS ||
        world.lastEquipmentSlot !== selectedSlot)
      return { status: 'blocked', reason: 'fresh_server_confirmed_held_item_required' };
    const inventory = world.inventoryLedger.containerSnapshot({
      window_id: 0, container: { container_id: 'hotbar_and_inventory' }
    }, { maxAgeMs: MAX_AGE_MS });
    if (inventory.known !== true || inventory.fresh !== true || inventory.fullSnapshotFresh !== true ||
        inventory.generation !== world.inventoryLedger.snapshot().generation ||
        inventory.unresolvedItemCount !== 0)
      return { status: 'blocked', reason: 'fresh_resolved_player_inventory_required' };
    const held = inventory.slots[selectedSlot];
    if (typeof expectedItemName === 'string' && held?.itemName !== expectedItemName)
      return { status: 'blocked', reason: 'expected_held_block_mismatch',
        expectedItemName, observedItemName: held?.itemName ?? null };
    if (!held || held.empty || held.fresh !== true ||
        held.networkId !== world.lastEquipmentNetworkId ||
        held.slotRevision < 1 || typeof held.itemName !== 'string' ||
        !expectedBlockRuntimeIds(world.terrain, held.itemName).length)
      return { status: 'blocked', reason: 'server_confirmed_placeable_block_not_held' };
    if (!Number.isInteger(held.blockRuntimeId) ||
        world.terrain.registry?.get(held.blockRuntimeId)?.name !== held.itemName)
      return { status: 'blocked', reason: 'held_block_runtime_id_not_resolved' };
    const descriptor = networkItemDescriptor(held);
    if (!descriptor) return { status: 'blocked', reason: 'held_item_descriptor_unavailable' };
    const packet = buildPlacementPacket({
      supportPosition, targetPosition, face, selectedSlot, item: held,
      supportRuntimeId, fromPosition: world.position
    });
    const pending = {
      requestId, dimension: world.dimension,
      supportPosition: { ...supportPosition }, targetPosition,
      supportName, expectedBlockName: held.itemName,
      selectedSlot, networkId: held.networkId, countBefore: held.count,
      inventoryGeneration: inventory.generation, slotRevision: held.slotRevision,
      startedAt: this.clock(), blockVerified: false, inventoryVerified: false, timer: null
    };
    const lease = this.coordinator.acquireActionLease('survival_placement', {
      priority: 60, actionId: requestId, ttlMs: Math.min(15000, this.timeoutMs + 1000)
    });
    if (lease.status !== 'acquired')
      return { status: 'rejected', reason: lease.reason ?? 'shared_action_lease_unavailable',
        actionOwner: lease.owner ?? null };
    this.actionLeaseToken = lease.lease.token;
    try {
      world.client.queue('inventory_transaction', packet);
    } catch {
      this.coordinator.releaseActionLease('survival_placement', this.actionLeaseToken, 'item_use_transaction_write_failed');
      this.actionLeaseToken = null;
      return { status: 'rejected', reason: 'bedrock_item_use_transaction_write_failed' };
    }
    pending.timer = setTimeout(() => {
      if (this.pending === pending) this.finish('rejected', 'survival_placement_postcondition_timeout');
    }, this.timeoutMs);
    pending.timer.unref?.();
    pending.leaseTimer = setInterval(() => {
      if (this.pending !== pending) return;
      const renewed = this.coordinator.heartbeatActionLease('survival_placement',
        this.actionLeaseToken, Math.min(15000, this.timeoutMs + 1000));
      if (renewed.status !== 'renewed') this.finish('rejected', 'survival_placement_action_lease_lost');
    }, 1500);
    pending.leaseTimer.unref?.();
    this.pending = pending;
    this.last = {
      status: 'awaiting_server_confirmation', reason: 'survival_placement_transaction_sent',
      requestId, targetPosition: { ...targetPosition }, blockVerified: false, inventoryVerified: false
    };
    return {
      status: 'accepted', reason: 'survival_placement_sent_waiting_for_server_block_and_inventory',
      requestId, targetPosition: { ...targetPosition }, block: held.itemName,
      awaitingServerConfirmation: true, executable: true
    };
  }

  observeBlockUpdate(packet, dimension) {
    const pending = this.pending;
    if (!pending || pending.dimension !== dimension) return false;
    if (!this.ownsActionLease()) {
      this.finish('rejected', 'survival_placement_action_lease_lost');
      return false;
    }
    const pos = packet?.position;
    if (!pos || pos.x !== pending.targetPosition.x || pos.y !== pending.targetPosition.y ||
        pos.z !== pending.targetPosition.z) return false;
    const observedName = this.world.terrain.blockName(dimension, pos.x, pos.y, pos.z);
    if (observedName !== pending.expectedBlockName) return false;
    pending.blockVerified = true;
    this.check();
    return true;
  }

  observeInventory() {
    const pending = this.pending;
    if (!pending) return false;
    if (!this.ownsActionLease()) return this.finish('rejected', 'survival_placement_action_lease_lost');
    if (this.world.inventoryLedger.snapshot().generation !== pending.inventoryGeneration)
      return this.finish('rejected', 'inventory_generation_changed');
    const current = this.world.inventoryLedger.getSlot({
      window_id: 0, container: { container_id: 'hotbar_and_inventory' }, slot: pending.selectedSlot
    }, { maxAgeMs: MAX_AGE_MS });
    if (!current?.known || current.fresh !== true || current.fullSnapshotFresh !== true ||
        !Number.isInteger(current.slotRevision) || current.slotRevision <= pending.slotRevision)
      return false;
    const item = current.item;
    const consumedExactlyOne = pending.countBefore === 1
      ? item.empty === true && item.networkId === 0 && item.count === 0
      : item.empty === false && item.networkId === pending.networkId &&
        item.count === pending.countBefore - 1;
    if (!consumedExactlyOne) return false;
    pending.inventoryVerified = true;
    return this.check();
  }

  ownsActionLease() {
    const lease = this.coordinator?.snapshot?.()?.lease;
    return !!this.actionLeaseToken && lease?.owner === 'survival_placement' &&
      lease?.token === this.actionLeaseToken;
  }

  check() {
    const pending = this.pending;
    if (!pending || !pending.blockVerified || !pending.inventoryVerified) return false;
    if (!this.ownsActionLease()) return this.finish('rejected', 'survival_placement_action_lease_lost');
    const targetName = this.world.terrain.blockName(pending.dimension,
      pending.targetPosition.x, pending.targetPosition.y, pending.targetPosition.z);
    if (targetName !== pending.expectedBlockName) return false;
    return this.finish('ok', 'survival_placement_server_block_and_inventory_verified', {
      status: 'ok', reason: 'survival_placement_server_block_and_inventory_verified',
      requestId: pending.requestId, targetPosition: { ...pending.targetPosition },
      block: pending.expectedBlockName, serverBlockVerified: true,
      serverInventoryVerified: true, postconditionVerified: true,
      completedAt: this.clock()
    });
  }

  finish(status, reason, details = null) {
    const pending = this.pending;
    if (!pending) return false;
    this.pending = null;
    if (pending.timer) clearTimeout(pending.timer);
    if (pending.leaseTimer) clearInterval(pending.leaseTimer);
    this.last = details ?? {
      status, reason, requestId: pending.requestId,
      blockVerified: pending.blockVerified, inventoryVerified: pending.inventoryVerified,
      completedAt: this.clock()
    };
    if (this.actionLeaseToken) {
      this.coordinator.releaseActionLease('survival_placement', this.actionLeaseToken,
        status === 'ok' ? 'survival_placement_verified' : reason);
      this.actionLeaseToken = null;
    }
    this.coordinator.recordOutcome('survival_block_placement',
      status === 'ok' ? 'verified' : (reason.includes('preempted') || reason.includes('cancelled') ? 'interrupted' : 'failed'),
      { requestId: pending.requestId, reason, blockVerified: pending.blockVerified,
        inventoryVerified: pending.inventoryVerified });
    try { this.world.recordSurvivalPlacementCompletion?.({ ...this.last }); } catch {}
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
      version: 'minepilot.bedrock-survival-placement.v1',
      closed: this.closed,
      pending: this.pending ? {
        requestId: this.pending.requestId, targetPosition: { ...this.pending.targetPosition },
        blockVerified: this.pending.blockVerified, inventoryVerified: this.pending.inventoryVerified,
        ageMs: Math.max(0, this.clock() - this.pending.startedAt)
      } : null,
      last: { ...this.last }
    };
  }
}

module.exports = { BedrockSurvivalPlacement, buildPlacementPacket, networkItemDescriptor };
