'use strict';

const FOOD_ITEMS = new Set([
  'minecraft:apple', 'minecraft:golden_apple', 'minecraft:enchanted_golden_apple',
  'minecraft:bread', 'minecraft:carrot', 'minecraft:golden_carrot',
  'minecraft:baked_potato', 'minecraft:beetroot',
  'minecraft:melon_slice', 'minecraft:sweet_berries', 'minecraft:glow_berries',
  'minecraft:cookie', 'minecraft:pumpkin_pie', 'minecraft:dried_kelp',
  'minecraft:cooked_beef', 'minecraft:cooked_porkchop', 'minecraft:cooked_chicken',
  'minecraft:cooked_mutton', 'minecraft:cooked_rabbit', 'minecraft:cooked_cod',
  'minecraft:cooked_salmon'
]);

function validAddress(address) {
  return !!address && typeof address === 'object' && !Array.isArray(address) &&
    (typeof address.window_id === 'number' || typeof address.window_id === 'string') &&
    !!address.container && typeof address.container.container_id === 'string' &&
    Number.isInteger(address.slot) && address.slot >= 0 && address.slot <= 255;
}

function slotSnapshot(ledger, address, options = {}) {
  if (!validAddress(address))
    return { status: 'rejected', reason: 'invalid_inventory_slot_address' };
  const value = ledger?.getSlot?.(address, options);
  if (!value?.known) return { status: 'blocked', reason: value?.reason ?? 'inventory_slot_not_observed' };
  if (value.fresh !== true || value.fullSnapshotFresh !== true)
    return { status: 'blocked', reason: 'fresh_full_container_snapshot_required' };
  if (value.generation !== ledger.snapshot?.().generation)
    return { status: 'blocked', reason: 'inventory_generation_changed' };
  if (value.item?.hasStackId !== true || !Number.isInteger(value.item.stackId))
    return { status: 'blocked', reason: 'server_stack_network_id_required' };
  return { status: 'ready', slot: value };
}

function planContainerTransfer(ledger, sourceAddress, destinationAddress, count = 1, options = {}) {
  if (!ledger || typeof ledger.getSlot !== 'function')
    return { status: 'blocked', reason: 'inventory_ledger_unavailable', executable: false };
  if (!validAddress(sourceAddress) || !validAddress(destinationAddress))
    return { status: 'rejected', reason: 'invalid_inventory_slot_address', executable: false };
  if (sourceAddress.window_id === destinationAddress.window_id &&
      sourceAddress.container.container_id === destinationAddress.container.container_id &&
      (sourceAddress.container.dynamic_container_id ?? null) ===
        (destinationAddress.container.dynamic_container_id ?? null) &&
      sourceAddress.slot === destinationAddress.slot)
    return { status: 'rejected', reason: 'source_and_destination_are_same_slot', executable: false };
  if (!Number.isInteger(count) || count < 1 || count > 255)
    return { status: 'rejected', reason: 'invalid_transfer_count', executable: false };
  const source = slotSnapshot(ledger, sourceAddress, options);
  if (source.status !== 'ready') return { ...source, executable: false };
  const destination = slotSnapshot(ledger, destinationAddress, options);
  if (destination.status !== 'ready') return { ...destination, executable: false };
  if (source.slot.item.empty || source.slot.item.count < count)
    return { status: 'blocked', reason: 'transfer_source_stack_insufficient', executable: false };
  if (!destination.slot.item.empty || destination.slot.item.stackId !== 0)
    return { status: 'blocked', reason: 'transfer_destination_must_be_server_confirmed_empty', executable: false };
  const action = {
    type_id: 'take', count,
    source: { slot_type: { ...source.slot.container }, slot: source.slot.slot,
      stack_id: source.slot.item.stackId },
    destination: { slot_type: { ...destination.slot.container }, slot: destination.slot.slot,
      stack_id: destination.slot.item.stackId }
  };
  return {
    status: 'ready', reason: 'fresh_cross_container_transfer_plan',
    executable: false, execution: 'awaiting_bedrock_transaction_and_postcondition',
    action,
    sourceAddress: { ...sourceAddress, container: { ...sourceAddress.container } },
    destinationAddress: { ...destinationAddress, container: { ...destinationAddress.container } },
    sourceBefore: { networkId: source.slot.item.networkId, count: source.slot.item.count,
      metadata: source.slot.item.metadata, blockRuntimeId: source.slot.item.blockRuntimeId,
      slotRevision: source.slot.slotRevision },
    destinationBefore: { empty: true, slotRevision: destination.slot.slotRevision },
    sourceAfter: count === source.slot.item.count
      ? { empty: true, networkId: 0, count: 0 }
      : { empty: false, networkId: source.slot.item.networkId, count: source.slot.item.count - count,
          metadata: source.slot.item.metadata, blockRuntimeId: source.slot.item.blockRuntimeId },
    destinationAfter: { empty: false, networkId: source.slot.item.networkId, count,
      metadata: source.slot.item.metadata, blockRuntimeId: source.slot.item.blockRuntimeId },
    generation: source.slot.generation,
    sourceRevision: source.slot.slotRevision,
    destinationRevision: destination.slot.slotRevision
  };
}

function planDropItem(ledger, sourceAddress, count = 1, options = {}) {
  if (!ledger || typeof ledger.getSlot !== 'function' ||
      typeof ledger.playerInventory !== 'function' || typeof ledger.containerSnapshot !== 'function')
    return { status: 'blocked', reason: 'inventory_ledger_unavailable', executable: false };
  if (!validAddress(sourceAddress))
    return { status: 'rejected', reason: 'invalid_inventory_slot_address', executable: false };
  if (!Number.isInteger(count) || count < 1 || count > 255)
    return { status: 'rejected', reason: 'invalid_drop_count', executable: false };

  const maxAgeMs = options.maxAgeMs ?? 10000;
  const inventory = ledger.playerInventory({ maxAgeMs });
  if (!inventory.known || inventory.fresh !== true || inventory.fullSnapshotFresh !== true ||
      inventory.registryKnown !== true || inventory.unresolvedItemCount !== 0 ||
      inventory.slotCount !== 36 || inventory.container?.container_id !== 'hotbar_and_inventory')
    return { status: 'blocked', reason: 'fresh_resolved_36_slot_inventory_required', executable: false };

  const source = slotSnapshot(ledger, sourceAddress, { maxAgeMs });
  if (source.status !== 'ready') return { ...source, executable: false };
  if (source.slot.windowId !== inventory.windowId ||
      source.slot.container.container_id !== inventory.container.container_id ||
      source.slot.slot < 0 || source.slot.slot > 35)
    return { status: 'rejected', reason: 'drop_source_must_be_player_inventory', executable: false };
  if (source.slot.generation !== inventory.generation)
    return { status: 'blocked', reason: 'inventory_generation_changed', executable: false };
  if (source.slot.item.empty || source.slot.item.count < count)
    return { status: 'blocked', reason: 'drop_source_stack_insufficient', executable: false };

  const snapshot = ledger.containerSnapshot({
    window_id: inventory.windowId, container: inventory.container
  }, { maxAgeMs });
  const itemName = snapshot.slots?.[source.slot.slot]?.itemName;
  if (!snapshot.known || snapshot.fresh !== true || snapshot.unresolvedItemCount !== 0 ||
      typeof itemName !== 'string' || !/^minecraft:[a-z0-9_./-]{1,80}$/.test(itemName))
    return { status: 'blocked', reason: 'resolved_drop_item_required', executable: false };

  return {
    status: 'ready', reason: 'fresh_server_observed_drop_plan',
    executable: false, execution: 'awaiting_stack_response_and_inventory_postcondition',
    action: {
      type_id: 'drop', count, randomly: false,
      source: { slot_type: { ...source.slot.container }, slot: source.slot.slot,
        stack_id: source.slot.item.stackId }
    },
    itemName, count,
    sourceAddress: { ...sourceAddress, container: { ...sourceAddress.container } },
    sourceBefore: {
      networkId: source.slot.item.networkId, count: source.slot.item.count,
      metadata: source.slot.item.metadata, blockRuntimeId: source.slot.item.blockRuntimeId,
      slotRevision: source.slot.slotRevision
    },
    sourceAfter: count === source.slot.item.count
      ? { empty: true, networkId: 0, count: 0 }
      : { empty: false, networkId: source.slot.item.networkId,
          count: source.slot.item.count - count, metadata: source.slot.item.metadata,
          blockRuntimeId: source.slot.item.blockRuntimeId },
    generation: source.slot.generation
  };
}

function matchesExpected(actual, expected) {
  if (!actual?.known || actual.fresh !== true || actual.fullSnapshotFresh !== true ||
      !Number.isInteger(actual.slotRevision)) return false;
  const item = actual.item;
  if (expected.empty === true) return item.empty === true && item.networkId === 0 && item.count === 0;
  return item.empty === false && item.networkId === expected.networkId &&
    item.count === expected.count && item.metadata === expected.metadata &&
    item.blockRuntimeId === expected.blockRuntimeId;
}

function expectedSlotState(slot) {
  const item = slot?.item;
  if (!item) return null;
  return item.empty === true
    ? { empty: true, networkId: 0, count: 0 }
    : { empty: false, networkId: item.networkId, count: item.count,
        metadata: item.metadata, blockRuntimeId: item.blockRuntimeId };
}

function compatibleArmorItem(itemName, armorSlot) {
  if (typeof itemName !== 'string') return false;
  if (armorSlot === 0) return itemName.endsWith('_helmet');
  if (armorSlot === 1) return itemName.endsWith('_chestplate') || itemName === 'minecraft:elytra';
  if (armorSlot === 2) return itemName.endsWith('_leggings');
  if (armorSlot === 3) return itemName.endsWith('_boots');
  return false;
}

function planEquipmentChange(ledger, sourceAddress, destinationAddress, options = {}) {
  if (!ledger || typeof ledger.getSlot !== 'function' ||
      typeof ledger.playerInventory !== 'function' || typeof ledger.containerSnapshot !== 'function')
    return { status: 'blocked', reason: 'inventory_ledger_unavailable', executable: false };
  if (!validAddress(sourceAddress) || !validAddress(destinationAddress))
    return { status: 'rejected', reason: 'invalid_inventory_slot_address', executable: false };

  const maxAgeMs = options.maxAgeMs ?? 10000;
  const inventory = ledger.playerInventory({ maxAgeMs });
  if (!inventory.known || inventory.fresh !== true || inventory.fullSnapshotFresh !== true ||
      inventory.registryKnown !== true || inventory.unresolvedItemCount !== 0 ||
      inventory.slotCount !== 36)
    return { status: 'blocked', reason: 'fresh_resolved_36_slot_inventory_required', executable: false };

  const source = slotSnapshot(ledger, sourceAddress, { maxAgeMs });
  if (source.status !== 'ready') return { ...source, executable: false };
  if (source.slot.windowId !== inventory.windowId ||
      source.slot.container.container_id !== inventory.container.container_id ||
      source.slot.slot < 0 || source.slot.slot > 35)
    return { status: 'rejected', reason: 'equipment_source_must_be_player_inventory', executable: false };

  const destination = slotSnapshot(ledger, destinationAddress, { maxAgeMs });
  if (destination.status !== 'ready') return { ...destination, executable: false };
  const destinationContainer = destination.slot.container.container_id;
  if (destination.slot.windowId !== 'inventory' ||
      !['armor', 'offhand'].includes(destinationContainer))
    return { status: 'rejected', reason: 'equipment_destination_must_be_armor_or_offhand', executable: false };
  if (destinationContainer === 'armor' &&
      (!Number.isInteger(destination.slot.slot) || destination.slot.slot < 0 || destination.slot.slot > 3))
    return { status: 'rejected', reason: 'invalid_armor_slot', executable: false };
  if (destinationContainer === 'offhand' && destination.slot.slot !== 0)
    return { status: 'rejected', reason: 'invalid_offhand_slot', executable: false };
  if (source.slot.generation !== inventory.generation ||
      destination.slot.generation !== inventory.generation)
    return { status: 'blocked', reason: 'inventory_generation_changed', executable: false };
  if (source.slot.item.empty || source.slot.item.count < 1)
    return { status: 'blocked', reason: 'equipment_source_item_required', executable: false };
  if (destination.slot.item.empty && destination.slot.item.stackId !== 0)
    return { status: 'blocked', reason: 'server_confirmed_empty_equipment_slot_required', executable: false };

  const playerSnapshot = ledger.containerSnapshot({
    window_id: inventory.windowId, container: inventory.container
  }, { maxAgeMs });
  const itemName = playerSnapshot.slots?.[source.slot.slot]?.itemName;
  if (!playerSnapshot.known || playerSnapshot.fresh !== true ||
      playerSnapshot.unresolvedItemCount !== 0 || typeof itemName !== 'string')
    return { status: 'blocked', reason: 'resolved_equipment_item_required', executable: false };
  if (destinationContainer === 'armor' &&
      !compatibleArmorItem(itemName, destination.slot.slot))
    return { status: 'blocked', reason: 'item_incompatible_with_armor_slot', itemName, executable: false };

  const sourceBefore = expectedSlotState(source.slot);
  const destinationBefore = expectedSlotState(destination.slot);
  if (!sourceBefore || !destinationBefore)
    return { status: 'blocked', reason: 'equipment_slot_state_unavailable', executable: false };
  let action, sourceAfter, destinationAfter;
  if (destination.slot.item.empty) {
    action = {
      type_id: 'take', count: 1,
      source: { slot_type: { ...source.slot.container }, slot: source.slot.slot,
        stack_id: source.slot.item.stackId },
      destination: { slot_type: { ...destination.slot.container }, slot: destination.slot.slot,
        stack_id: destination.slot.item.stackId }
    };
    sourceAfter = source.slot.item.count === 1
      ? { empty: true, networkId: 0, count: 0 }
      : { empty: false, networkId: source.slot.item.networkId, count: source.slot.item.count - 1,
          metadata: source.slot.item.metadata, blockRuntimeId: source.slot.item.blockRuntimeId };
    destinationAfter = { empty: false, networkId: source.slot.item.networkId, count: 1,
      metadata: source.slot.item.metadata, blockRuntimeId: source.slot.item.blockRuntimeId };
  } else {
    if (sourceBefore.networkId === destinationBefore.networkId &&
        sourceBefore.count === destinationBefore.count &&
        sourceBefore.metadata === destinationBefore.metadata &&
        sourceBefore.blockRuntimeId === destinationBefore.blockRuntimeId)
      return { status: 'rejected', reason: 'equipment_swap_has_no_observable_change', executable: false };
    action = {
      type_id: 'swap',
      source: { slot_type: { ...source.slot.container }, slot: source.slot.slot,
        stack_id: source.slot.item.stackId },
      destination: { slot_type: { ...destination.slot.container }, slot: destination.slot.slot,
        stack_id: destination.slot.item.stackId }
    };
    sourceAfter = destinationBefore;
    destinationAfter = sourceBefore;
  }

  return {
    status: 'ready', reason: 'fresh_server_observed_equipment_change_plan',
    executable: false, execution: 'awaiting_stack_response_and_both_slot_postconditions',
    action, itemName, equipmentSlot: { containerId: destinationContainer, slot: destination.slot.slot },
    sourceAddress: { ...sourceAddress, container: { ...sourceAddress.container } },
    destinationAddress: { ...destinationAddress, container: { ...destinationAddress.container } },
    sourceBefore: { ...sourceBefore, slotRevision: source.slot.slotRevision },
    destinationBefore: { ...destinationBefore, slotRevision: destination.slot.slotRevision },
    sourceAfter, destinationAfter,
    generation: inventory.generation,
    sourceRevision: source.slot.slotRevision,
    destinationRevision: destination.slot.slotRevision
  };
}

class BedrockGameplayTransactionSuite {
  constructor(options = {}) {
    this.ledger = options.ledger;
    this.stackRequests = options.stackRequests;
    this.clock = options.clock ?? Date.now;
    this.getHunger = options.getHunger ?? (() => null);
    this.isAddressOpen = options.isAddressOpen ?? (() => true);
    this.coordinator = options.coordinator ?? null;
    this.listeners = new Set();
    this.timeoutMs = options.timeoutMs ?? 10000;
    this.retryDelayMs = Number.isInteger(options.retryDelayMs)
      ? Math.max(10, Math.min(1000, options.retryDelayMs)) : 100;
    this.maxSafeRetries = Number.isInteger(options.maxSafeRetries)
      ? Math.max(0, Math.min(2, options.maxSafeRetries)) : 1;
    this.onComplete = options.onComplete ?? (() => {});
    this.pending = null;
    this.last = { status: 'idle', reason: 'no_gameplay_transaction' };
    this.closed = false;
  }

  startTransfer(requestId, sourceAddress, destinationAddress, count = 1, confirmed = false, options = {}) {
    if (this.closed) return { status: 'rejected', reason: 'gameplay_transaction_suite_closed' };
    if (confirmed !== true) return { status: 'rejected', reason: 'confirmation_required' };
    if (this.pending) return { status: 'rejected', reason: 'gameplay_inventory_transaction_busy' };
    if (!this.stackRequests?.snapshot?.().enabled)
      return { status: 'blocked', reason: 'server_authoritative_inventory_not_negotiated' };
    if (!this.isAddressOpen(sourceAddress) || !this.isAddressOpen(destinationAddress))
      return { status: 'blocked', reason: 'server_open_container_session_required' };
    const plan = planContainerTransfer(this.ledger, sourceAddress, destinationAddress, count);
    if (plan.status !== 'ready') return plan;
    return this.dispatch(requestId, 'transfer', plan, [{
      type_id: 'take', count,
      source: plan.action.source, destination: plan.action.destination
    }], options);
  }

  startEquip(requestId, sourceAddress, destinationAddress, confirmed = false, options = {}) {
    if (this.closed) return { status: 'rejected', reason: 'gameplay_transaction_suite_closed' };
    if (confirmed !== true) return { status: 'rejected', reason: 'confirmation_required' };
    if (this.pending) return { status: 'rejected', reason: 'gameplay_inventory_transaction_busy' };
    if (!this.stackRequests?.snapshot?.().enabled)
      return { status: 'blocked', reason: 'server_authoritative_inventory_not_negotiated' };
    const plan = planEquipmentChange(this.ledger, sourceAddress, destinationAddress, options);
    if (plan.status !== 'ready') return plan;
    return this.dispatch(requestId, 'equip_item', plan, [plan.action], options);
  }

  startDrop(requestId, sourceAddress, count = 1, confirmed = false, options = {}) {
    if (this.closed) return { status: 'rejected', reason: 'gameplay_transaction_suite_closed' };
    if (confirmed !== true) return { status: 'rejected', reason: 'confirmation_required' };
    if (this.pending) return { status: 'rejected', reason: 'gameplay_inventory_transaction_busy' };
    if (!this.stackRequests?.snapshot?.().enabled)
      return { status: 'blocked', reason: 'server_authoritative_inventory_not_negotiated' };
    const plan = planDropItem(this.ledger, sourceAddress, count, options);
    if (plan.status !== 'ready') return plan;
    return this.dispatch(requestId, 'drop_item', plan, [plan.action], options);
  }

  startConsumeFood(requestId, sourceAddress, confirmed = false) {
    if (this.closed) return { status: 'rejected', reason: 'gameplay_transaction_suite_closed' };
    if (confirmed !== true) return { status: 'rejected', reason: 'confirmation_required' };
    if (this.pending) return { status: 'rejected', reason: 'gameplay_inventory_transaction_busy' };
    if (!this.stackRequests?.snapshot?.().enabled)
      return { status: 'blocked', reason: 'server_authoritative_inventory_not_negotiated' };
    const source = slotSnapshot(this.ledger, sourceAddress);
    if (source.status !== 'ready') return { ...source, executable: false };
    const inventory = this.ledger.playerInventory({ maxAgeMs: 10000 });
    if (!inventory.known || inventory.fresh !== true || inventory.fullSnapshotFresh !== true ||
        inventory.registryKnown !== true || inventory.unresolvedItemCount !== 0)
      return { status: 'blocked', reason: 'fresh_resolved_player_inventory_required' };
    if (source.slot.windowId !== 'inventory' ||
        !['hotbar_and_inventory','inventory'].includes(source.slot.container.container_id))
      return { status: 'rejected', reason: 'food_must_come_from_player_inventory' };
    const itemName = this.ledger.containerSnapshot({
      window_id: source.slot.windowId, container: source.slot.container
    }, { maxAgeMs: 10000 }).slots?.[source.slot.slot]?.itemName;
    if (!FOOD_ITEMS.has(itemName))
      return { status: 'blocked', reason: 'item_not_in_safe_food_allowlist', itemName: itemName ?? null };
    const hungerObservation = this.getHunger();
    const hungerBefore = typeof hungerObservation === 'number'
      ? hungerObservation : hungerObservation?.value;
    const hungerObservedAt = typeof hungerObservation === 'object'
      ? hungerObservation?.observedAt : null;
    if (!Number.isFinite(hungerBefore) || hungerBefore < 0 || hungerBefore > 20 ||
        !Number.isFinite(hungerObservedAt) || this.clock() < hungerObservedAt ||
        this.clock() - hungerObservedAt > 10000)
      return { status: 'blocked', reason: 'fresh_server_hunger_required' };
    if (hungerBefore >= 20)
      return { status: 'blocked', reason: 'hunger_already_full' };
    const plan = {
      status: 'ready', reason: 'safe_food_consume_plan',
      sourceAddress: { ...sourceAddress, container: { ...sourceAddress.container } },
      sourceBefore: { networkId: source.slot.item.networkId, count: source.slot.item.count,
        metadata: source.slot.item.metadata, blockRuntimeId: source.slot.item.blockRuntimeId,
        slotRevision: source.slot.slotRevision },
      sourceAfter: source.slot.item.count === 1
        ? { empty: true, networkId: 0, count: 0 }
        : { empty: false, networkId: source.slot.item.networkId, count: source.slot.item.count - 1,
            metadata: source.slot.item.metadata, blockRuntimeId: source.slot.item.blockRuntimeId },
      generation: source.slot.generation, hungerBefore, hungerObservedAt, itemName
    };
    return this.dispatch(requestId, 'consume_food', plan, [{
      type_id: 'consume', count: 1,
      source: { slot_type: { ...source.slot.container }, slot: source.slot.slot,
        stack_id: source.slot.item.stackId }
    }]);
  }

  dispatch(requestId, kind, plan, actions, options = {}) {
    if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(requestId))
      return { status: 'rejected', reason: 'invalid_gameplay_request_id' };
    let leaseOwner = null;
    let leaseToken = null;
    let ownsLease = false;
    const requestedOwner = options.actionOwner;
    if (this.coordinator) {
      const currentLease = this.coordinator.snapshot?.().lease;
      if (requestedOwner) {
        if (!currentLease || currentLease.owner !== requestedOwner)
          return { status: 'rejected', reason: 'parent_action_lease_not_owned',
            actionOwner: currentLease?.owner ?? null };
        leaseOwner = requestedOwner;
        leaseToken = currentLease.token;
      } else {
        leaseOwner = kind === 'consume_food' ? 'food_use'
          : kind === 'equip_item' ? 'equipment'
            : kind === 'drop_item' ? 'inventory_drop' : 'inventory_transfer';
        const lease = this.coordinator.acquireActionLease(leaseOwner, {
          priority: kind === 'consume_food' ? 'safety' : 'navigation',
          actionId: requestId, ttlMs: Math.min(15000, this.timeoutMs + 1000)
        });
        if (lease.status !== 'acquired')
          return { status: 'rejected', reason: lease.reason ?? 'shared_action_lease_unavailable',
            actionOwner: lease.owner ?? null };
        leaseToken = lease.lease.token;
        ownsLease = true;
      }
    }
    const pending = {
      requestId, kind, plan, startedAt: this.clock(),
      acknowledged: false, acknowledgedAt: null, cancelled: false, timer: null,
      retryTimer: null, attempts: 0, safeRetries: 0,
      firstDispatchedAt: null, lastDispatchedAt: null,
      leaseOwner, leaseToken, ownsLease
    };
    this.pending = pending;
    this.last = { status: 'awaiting_server_confirmation', reason: kind + '_request_queued',
      stage: 'queued', requestId, kind, serverAcknowledged: false,
      postconditionVerified: false, attempts: 0, safeRetries: 0,
      inputReceivedAt: pending.startedAt };
    pending.timer = setTimeout(() => {
      if (this.pending === pending)
        this.finish('rejected', kind + '_server_postcondition_timeout');
    }, this.timeoutMs);
    pending.timer.unref?.();
    if (ownsLease) {
      pending.leaseTimer = setInterval(() => {
        if (this.pending !== pending) return;
        const beat = this.coordinator.heartbeatActionLease(pending.leaseOwner,
          pending.leaseToken, Math.min(15000, this.timeoutMs + 1000));
        if (beat.status !== 'renewed') this.finish('rejected', 'inventory_transaction_action_lease_lost');
      }, 1000);
      pending.leaseTimer.unref?.();
    }
    this.sendAttempt(pending, actions);
    return { status: 'accepted', reason: kind + '_request_queued_waiting_for_server_postcondition',
      requestId, kind, attempts: pending.attempts, safeRetries: pending.safeRetries,
      awaitingServerConfirmation: true, executable: false };
  }

  preconditionsUnchanged(pending) {
    const plan = pending?.plan;
    if (!plan?.sourceAddress || !plan?.sourceBefore ||
        this.ledger?.snapshot?.().generation !== plan.generation) return false;
    const source = this.ledger.getSlot(plan.sourceAddress, { maxAgeMs: 10000 });
    if (!matchesExpected(source, plan.sourceBefore)) return false;
    if (plan.destinationAddress && plan.destinationBefore) {
      const destination = this.ledger.getSlot(plan.destinationAddress, { maxAgeMs: 10000 });
      if (!matchesExpected(destination, plan.destinationBefore)) return false;
    }
    return true;
  }

  sendAttempt(pending, actions) {
    if (this.pending !== pending) return false;
    if (!this.preconditionsUnchanged(pending))
      return this.finish('rejected', 'inventory_precondition_changed_before_dispatch');
    pending.attempts++;
    const attemptedAt = this.clock();
    const beforeRequestId = this.stackRequests?.snapshot?.().pendingRequestId ?? null;
    let request;
    try { request = this.stackRequests.send(actions, { timeoutMs: 5000 }); }
    catch (error) { request = Promise.reject(error); }
    const afterRequestId = this.stackRequests?.snapshot?.().pendingRequestId ?? null;
    const actuallyQueued = afterRequestId !== null && afterRequestId !== beforeRequestId;
    if (actuallyQueued) {
      pending.lastDispatchedAt = attemptedAt;
      if (pending.firstDispatchedAt === null) pending.firstDispatchedAt = attemptedAt;
    }
    this.last = { ...this.last, stage: actuallyQueued ? 'request_sent' : 'request_attempted',
      attempts: pending.attempts, safeRetries: pending.safeRetries,
      lastAttemptAt: attemptedAt };
    Promise.resolve(request).then(() => {
      if (this.pending !== pending) return;
      pending.acknowledged = true;
      pending.acknowledgedAt = this.clock();
      this.last = { ...this.last, stage: 'awaiting_authoritative_postcondition',
        serverAcknowledged: true, serverAckAt: pending.acknowledgedAt,
        attempts: pending.attempts, safeRetries: pending.safeRetries };
      this.check();
    }).catch(error => {
      if (this.pending !== pending) return;
      if (error?.outcome === 'busy' && pending.safeRetries < this.maxSafeRetries) {
        if (!this.preconditionsUnchanged(pending))
          return this.finish('rejected', 'inventory_precondition_changed_before_safe_retry');
        pending.safeRetries++;
        pending.retryDeadline = this.clock() + Math.min(5000, this.timeoutMs);
        this.last = { ...this.last, status: 'awaiting_server_confirmation',
          reason: 'stack_request_busy_safe_retry_scheduled', stage: 'safe_retry_wait',
          attempts: pending.attempts, safeRetries: pending.safeRetries, lastError: 'busy' };
        const retryWhenIdle = () => {
          pending.retryTimer = null;
          if (this.pending !== pending) return;
          if (this.stackRequests?.snapshot?.().pending === true) {
            if (this.clock() >= pending.retryDeadline)
              return this.finish('rejected', 'bedrock_inventory_action_busy_timeout');
            pending.retryTimer = setTimeout(retryWhenIdle, this.retryDelayMs);
            pending.retryTimer.unref?.();
            return;
          }
          if (!this.preconditionsUnchanged(pending))
            return this.finish('rejected', 'inventory_precondition_changed_before_safe_retry');
          this.sendAttempt(pending, actions);
        };
        pending.retryTimer = setTimeout(retryWhenIdle, this.retryDelayMs);
        pending.retryTimer.unref?.();
        return;
      }
      const reason = error?.outcome === 'server_rejected' ? 'bedrock_inventory_action_rejected'
        : error?.outcome === 'timeout' ? 'bedrock_inventory_action_timeout'
          : error?.outcome === 'unsupported' ? 'server_authoritative_inventory_not_negotiated'
            : error?.outcome === 'busy' ? 'bedrock_inventory_action_busy'
              : 'bedrock_inventory_action_failed';
      this.finish('rejected', reason);
    });
    return true;
  }

  check() {
    const pending = this.pending;
    if (!pending) return false;
    if (pending.leaseOwner && pending.leaseToken) {
      const lease = this.coordinator?.snapshot?.()?.lease;
      if (!lease || lease.owner !== pending.leaseOwner || lease.token !== pending.leaseToken)
        return this.finish('rejected', 'inventory_transaction_action_lease_lost');
    }
    if (!pending.acknowledged || pending.cancelled ||
        this.ledger?.snapshot?.().generation !== pending.plan.generation) return false;
    const source = this.ledger.getSlot(pending.plan.sourceAddress, { maxAgeMs: 10000 });
    const sourceMatches = matchesExpected(source, pending.plan.sourceAfter) &&
      source.slotRevision > pending.plan.sourceBefore.slotRevision;
    let complete = sourceMatches;
    if (pending.kind === 'transfer' || pending.kind === 'equip_item') {
      const destination = this.ledger.getSlot(pending.plan.destinationAddress, { maxAgeMs: 10000 });
      complete = sourceMatches && matchesExpected(destination, pending.plan.destinationAfter) &&
        destination.slotRevision > pending.plan.destinationBefore.slotRevision;
    } else if (pending.kind === 'drop_item') {
      // The matching ItemStackResponse is only a protocol acknowledgement.
      // Completion also requires a fresh server slot revision with the exact
      // expected decrement; a timeout is never retried because a drop is not idempotent.
      complete = sourceMatches;
    } else if (pending.kind === 'consume_food') {
      const hungerObservation = this.getHunger();
      const hungerAfter = typeof hungerObservation === 'number'
        ? hungerObservation : hungerObservation?.value;
      const hungerObservedAt = typeof hungerObservation === 'object'
        ? hungerObservation?.observedAt : null;
      complete = sourceMatches && Number.isFinite(hungerAfter) &&
        Number.isFinite(hungerObservedAt) && hungerObservedAt > pending.plan.hungerObservedAt &&
        this.clock() >= hungerObservedAt && this.clock() - hungerObservedAt <= 10000 &&
        hungerAfter > pending.plan.hungerBefore;
    }
    if (!complete) return false;
    const completedAt = this.clock();
    const details = {
      status: 'ok', reason: pending.kind + '_server_ack_and_postcondition_verified',
      requestId: pending.requestId, kind: pending.kind,
      serverAcknowledged: true, postconditionVerified: true,
      attempts: pending.attempts, safeRetries: pending.safeRetries,
      inputReceivedAt: pending.startedAt,
      firstDispatchedAt: pending.firstDispatchedAt,
      lastDispatchedAt: pending.lastDispatchedAt,
      serverAckAt: pending.acknowledgedAt,
      postconditionVerifiedAt: completedAt, completedAt,
      ...(pending.kind === 'equip_item' ? {
        equipmentSlot: { ...pending.plan.equipmentSlot }, itemName: pending.plan.itemName
      } : {})
    };
    if (pending.kind === 'consume_food')
      details.food = pending.plan.itemName;
    this.finish('ok', details.reason, details);
    return true;
  }

  cancelForWindow(windowId, reason = 'container_window_closed') {
    const pending = this.pending;
    if (!pending || pending.kind !== 'transfer') return false;
    const affected = [pending.plan.sourceAddress, pending.plan.destinationAddress]
      .some(address => Number(address.window_id) === Number(windowId));
    return affected ? this.cancel(reason) : false;
  }

  addCompletionListener(listener) {
    if (typeof listener !== 'function') throw new TypeError('completion_listener_required');
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  observeInventory() { return this.check(); }
  observeVitals() { return this.check(); }

  finish(status, reason, details = null) {
    const pending = this.pending;
    if (!pending) return false;
    this.pending = null;
    if (pending.timer) clearTimeout(pending.timer);
    if (pending.retryTimer) clearTimeout(pending.retryTimer);
    if (pending.leaseTimer) clearInterval(pending.leaseTimer);
    if (pending.ownsLease && pending.leaseOwner && pending.leaseToken)
      this.coordinator?.releaseActionLease?.(pending.leaseOwner, pending.leaseToken, reason);
    const completedAt = this.clock();
    this.last = details ?? {
      status, reason, requestId: pending.requestId, kind: pending.kind,
      serverAcknowledged: pending.acknowledged === true,
      postconditionVerified: false,
      attempts: pending.attempts, safeRetries: pending.safeRetries,
      inputReceivedAt: pending.startedAt,
      firstDispatchedAt: pending.firstDispatchedAt,
      lastDispatchedAt: pending.lastDispatchedAt,
      serverAckAt: pending.acknowledgedAt,
      postconditionVerifiedAt: null, completedAt
    };
    try { this.onComplete({ ...this.last }); } catch {}
    for (const listener of [...this.listeners]) {
      try { listener({ ...this.last }); } catch {}
    }
    return true;
  }

  cancel(reason = 'cancelled') {
    if (!this.pending) return false;
    this.pending.cancelled = true;
    return this.finish('rejected', reason);
  }

  close(reason = 'session_closed') {
    if (this.closed) return;
    this.closed = true;
    this.cancel(reason);
    this.listeners.clear();
  }

  snapshot() {
    return {
      version: 'minepilot.bedrock-gameplay-transactions.v1',
      closed: this.closed,
      pending: this.pending ? {
        requestId: this.pending.requestId, kind: this.pending.kind,
        acknowledged: this.pending.acknowledged, cancelled: this.pending.cancelled,
        attempts: this.pending.attempts, safeRetries: this.pending.safeRetries,
        stage: this.last.stage ?? 'queued',
        ageMs: Math.max(0, this.clock() - this.pending.startedAt)
      } : null,
      last: { ...this.last }
    };
  }
}

module.exports = {
  BedrockGameplayTransactionSuite, planContainerTransfer, planDropItem, planEquipmentChange, FOOD_ITEMS,
  matchesExpected, validAddress
};
