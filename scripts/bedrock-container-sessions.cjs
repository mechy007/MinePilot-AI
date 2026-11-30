'use strict';

const MAX_WINDOWS = 16;
const WINDOW_TYPE_CONTAINERS = Object.freeze({
  0: new Set(['container', 'barrel', 'shulker']),
  1: new Set(['crafting_input', 'crafting_output', 'hotbar_and_inventory', 'inventory']),
  2: new Set(['furnace_ingredient', 'furnace_fuel', 'furnace_output']),
  3: new Set(['enchanting_input', 'enchanting_lapis']),
  4: new Set(['brewing_input', 'brewing_result', 'brewing_fuel']),
  5: new Set(['anvil_input', 'anvil_material', 'anvil_result']),
  6: new Set(['container']),
  7: new Set(['container']),
  8: new Set(['container']),
  9: new Set(['container']),
  10: new Set(['container']),
  11: new Set(['container']),
  12: new Set(['horse_equip', 'armor']),
  15: new Set(['trade_ingredient1', 'trade_ingredient2', 'trade_result']),
  18: new Set(['armor']),
  19: new Set(['hotbar_and_inventory', 'offhand']),
  20: new Set(['compcreate_input', 'compcreate_output']),
  21: new Set(['elemconstruct_output']),
  22: new Set(['matreduce_input', 'matreduce_output']),
  23: new Set(['labtable_input']),
  24: new Set(['loom_input', 'loom_dye', 'loom_material', 'loom_result']),
  26: new Set(['grindstone_input', 'grindstone_additional', 'grindstone_result']),
  27: new Set(['blast_furnace_ingredient', 'furnace_fuel', 'furnace_output']),
  28: new Set(['smoker_ingredient', 'furnace_fuel', 'furnace_output']),
  29: new Set(['stonecutter_input', 'stonecutter_result']),
  30: new Set(['cartography_input', 'cartography_additional', 'cartography_result']),
  33: new Set(['smithing_table_template', 'smithing_table_input',
    'smithing_table_material', 'smithing_table_result']),
  34: new Set(['container', 'barrel', 'shulker']),
  36: new Set(['crafter'])
});

function numberWindowId(value) {
  if (typeof value === 'string' && /^-?\d+$/.test(value)) value = Number(value);
  return Number.isInteger(value) && value >= 1 && value <= 127 ? value : null;
}

function validPosition(value) {
  return !!value && typeof value === 'object' &&
    ['x', 'y', 'z'].every(axis => Number.isInteger(value[axis])) &&
    Math.abs(value.x) <= 30000000 && Math.abs(value.z) <= 30000000 &&
    value.y >= -256 && value.y <= 512;
}

function playerInventoryAddress(address) {
  const window = address?.window_id;
  const container = address?.container?.container_id;
  return (window === 0 || window === '0' || window === 'inventory') &&
    ['hotbar_and_inventory', 'inventory', 'armor', 'offhand'].includes(container);
}

class BedrockContainerSessions {
  constructor(options = {}) {
    this.clock = options.clock ?? Date.now;
    this.maxAgeMs = options.maxAgeMs ?? 30000;
    this.maxWindows = options.maxWindows ?? MAX_WINDOWS;
    this.dimension = null;
    this.open = new Map();
    this.last = { status: 'idle', reason: 'no_container_events' };
  }

  reset(dimension = null, reason = 'container_session_reset') {
    this.dimension = Number.isInteger(dimension) ? dimension : null;
    this.open.clear();
    this.last = { status: 'closed', reason, at: this.clock() };
  }

  observeOpen(packet, dimension = this.dimension) {
    const id = numberWindowId(packet?.window_id ?? packet?.container_id);
    const type = packet?.window_type ?? packet?.type ?? packet?.container_type;
    const position = packet?.position ?? packet?.pos;
    const targetEntityId = packet?.target_entity_id ?? packet?.entity_unique_id ??
      packet?.target_actor_id ?? null;
    if (id === null || !Number.isInteger(type) || !WINDOW_TYPE_CONTAINERS[type] ||
        !validPosition(position) || !Number.isInteger(dimension) ||
        (targetEntityId !== null && typeof targetEntityId !== 'bigint' &&
          (!Number.isSafeInteger(targetEntityId) || targetEntityId < 0))) {
      this.last = { status: 'rejected', reason: 'invalid_server_container_open', at: this.clock() };
      return false;
    }
    const now = this.clock();
    const entry = {
      windowId: id, type, position: { ...position }, dimension,
      targetEntityId: targetEntityId === null ? null : String(targetEntityId),
      openedAt: now, lastEventAt: now, serverObserved: true
    };
    this.open.delete(id);
    this.open.set(id, entry);
    while (this.open.size > this.maxWindows) this.open.delete(this.open.keys().next().value);
    this.last = { status: 'open', reason: 'server_container_open_observed',
      windowId: id, type, dimension, at: now };
    return true;
  }

  observeClose(packet, dimension = this.dimension) {
    const id = numberWindowId(packet?.window_id ?? packet?.container_id);
    if (id === null) {
      this.last = { status: 'rejected', reason: 'invalid_server_container_close', at: this.clock() };
      return false;
    }
    const current = this.open.get(id);
    if (!current) {
      this.last = { status: 'ignored', reason: 'container_window_not_open', windowId: id, at: this.clock() };
      return false;
    }
    if (Number.isInteger(dimension) && current.dimension !== dimension) return false;
    const serverInitiated = packet?.server_initiated_close === true ||
      packet?.server_initiated === true;
    this.open.delete(id);
    this.last = { status: 'closed', reason: serverInitiated
      ? 'server_closed_container_window' : 'container_window_closed',
      windowId: id, at: this.clock() };
    return true;
  }

  isAddressOpen(address, options = {}) {
    if (!address || typeof address !== 'object') return false;
    if (playerInventoryAddress(address)) return true;
    const id = numberWindowId(address.window_id);
    if (id === null) return false;
    const entry = this.open.get(id);
    const dimension = options.dimension ?? this.dimension;
    if (!entry || entry.serverObserved !== true || entry.dimension !== dimension) return false;
    const age = this.clock() - entry.openedAt;
    if (age < 0 || age > this.maxAgeMs) return false;
    const allowed = WINDOW_TYPE_CONTAINERS[entry.type];
    return !!allowed?.has(address.container?.container_id);
  }

  cancelForWindow(windowId, reason = 'container_window_closed') {
    const id = numberWindowId(windowId);
    if (id === null) return null;
    const entry = this.open.get(id) ?? null;
    this.open.delete(id);
    return entry ? { ...entry, reason } : null;
  }

  snapshot() {
    const now = this.clock();
    const open = [...this.open.values()].map(entry => ({
      ...entry, position: { ...entry.position },
      ageMs: Math.max(0, now - entry.openedAt),
      fresh: now >= entry.openedAt && now - entry.openedAt <= this.maxAgeMs
    }));
    return {
      version: 'minepilot.bedrock-container-sessions.v1',
      dimension: this.dimension, open, openCount: open.length,
      last: { ...this.last }
    };
  }
}

module.exports = { BedrockContainerSessions, WINDOW_TYPE_CONTAINERS, playerInventoryAddress };
