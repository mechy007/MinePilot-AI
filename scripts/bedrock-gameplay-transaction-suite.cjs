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

function matchesExpected(actual, expected) {
  if (!actual?.known || actual.fresh !== true || actual.fullSnapshotFresh !== true ||
      !Number.isInteger(actual.slotRevision)) return false;
  const item = actual.item;
  if (expected.empty === true) return item.empty === true && item.networkId === 0 && item.count === 0;
  return item.empty === false && item.networkId === expected.networkId &&
    item.count === expected.count && item.metadata === expected.metadata &&
    item.blockRuntimeId === expected.blockRuntimeId;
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
        leaseOwner = kind === 'consume_food' ? 'food_use' : 'inventory_transfer';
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
      acknowledged: false, cancelled: false, timer: null, leaseOwner, leaseToken, ownsLease
    };
    this.pending = pending;
    this.last = { status: 'awaiting_server_confirmation', reason: kind + '_request_sent',
      requestId, kind, serverAcknowledged: false, postconditionVerified: false };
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
    this.stackRequests.send(actions, { timeoutMs: 5000 }).then(() => {
      if (this.pending !== pending) return;
      pending.acknowledged = true;
      this.last = { ...this.last, serverAcknowledged: true };
      this.check();
    }).catch(error => {
      if (this.pending !== pending) return;
      const reason = error?.outcome === 'server_rejected' ? 'bedrock_inventory_action_rejected'
        : error?.outcome === 'timeout' ? 'bedrock_inventory_action_timeout'
          : error?.outcome === 'unsupported' ? 'server_authoritative_inventory_not_negotiated'
            : error?.outcome === 'busy' ? 'bedrock_inventory_action_busy'
              : 'bedrock_inventory_action_failed';
      this.finish('rejected', reason);
    });
    return { status: 'accepted', reason: kind + '_request_queued_waiting_for_server_postcondition',
      requestId, kind, awaitingServerConfirmation: true, executable: false };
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
    if (pending.kind === 'transfer') {
      const destination = this.ledger.getSlot(pending.plan.destinationAddress, { maxAgeMs: 10000 });
      complete = sourceMatches && matchesExpected(destination, pending.plan.destinationAfter) &&
        destination.slotRevision > pending.plan.destinationBefore.slotRevision;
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
    const details = {
      status: 'ok', reason: pending.kind + '_server_ack_and_postcondition_verified',
      requestId: pending.requestId, kind: pending.kind,
      serverAcknowledged: true, postconditionVerified: true,
      completedAt: this.clock()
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
    if (pending.leaseTimer) clearInterval(pending.leaseTimer);
    if (pending.ownsLease && pending.leaseOwner && pending.leaseToken)
      this.coordinator?.releaseActionLease?.(pending.leaseOwner, pending.leaseToken, reason);
    this.last = details ?? {
      status, reason, requestId: pending.requestId, kind: pending.kind,
      serverAcknowledged: pending.acknowledged === true,
      postconditionVerified: false, completedAt: this.clock()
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
        ageMs: Math.max(0, this.clock() - this.pending.startedAt)
      } : null,
      last: { ...this.last }
    };
  }
}

module.exports = {
  BedrockGameplayTransactionSuite, planContainerTransfer, FOOD_ITEMS,
  matchesExpected, validAddress
};
