'use strict';

/**
 * Live Bedrock gameplay session mirror and private, single-command IPC.
 * Uses the SAME client as the Xbox/NetherNet Android friend-world runner.
 * Source is original; no Minecraft addon implementation is embedded.
 */
const { readFileSync, writeFileSync, renameSync, unlinkSync, statSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { executeBedrockObservation } = require('./bedrock-odyssey-observation-executor.cjs');
const { startBedrockOdysseyCraftWorkflow, tickBedrockOdysseyCraftWorkflow,
  cancelBedrockOdysseyCraftWorkflow, snapshotBedrockOdysseyCraftWorkflow } =
  require('./bedrock-odyssey-craft-workflow.cjs');
const { planBedrockOdysseyDependencyWorkflow, startBedrockOdysseyDependencyWorkflow,
  tickBedrockOdysseyDependencyWorkflow, cancelBedrockOdysseyDependencyWorkflow,
  snapshotBedrockOdysseyDependencyWorkflow, summarizeBedrockOdysseyDependencyEngine } =
  require('./bedrock-odyssey-dependency-engine.cjs');
const { cancelBedrockOdysseyExecution } = require('./bedrock-odyssey-execution-engine.cjs');
const { BedrockActionTimeManager } = require('./bedrock-action-time-manager.cjs');
const { normalizeBedrockBlockId, validateBedrockBlockPosition, isBedrockAirBlock, buildBedrockSetBlockCommand } = require('./bedrock-block-placement.cjs');
const { BedrockStackRequestManager } = require('./bedrock-stack-request-manager.cjs');
const { BedrockInventoryLedger } = require('./bedrock-inventory-ledger.cjs');
const { BedrockRecipeCatalog, sumItem } = require('./bedrock-recipe-catalog.cjs');
const { BedrockGameplayTransactionSuite } = require('./bedrock-gameplay-transaction-suite.cjs');
const { BedrockSurvivalPlacement } = require('./bedrock-survival-placement.cjs');
const { BedrockContainerSessions } = require('./bedrock-container-sessions.cjs');
const { BedrockContainerOpenExecutor } = require('./bedrock-container-open.cjs');
const { getBedrockSkillCoordinator } = require('./bedrock-skill-coordinator.cjs');
const { buildFirstPersonScene } = require('./bedrock-first-person-scene.cjs');
const { BedrockTerrainCheck } = require('./bedrock-terrain-check.cjs');
const { BedrockBlockBreakExecutor } = require('./bedrock-block-break.cjs');
const { gameplaySkillManifest, tickLearningEngine, tickBedrockSkillEcosystem, startLearningTask, stopLearningTask, startLocalAutopilot, stopLocalAutopilot, proposeLearningSkill, learningEngineFor, evaluateCapabilities, odysseyCapabilityStates, startBedrockNativeSkill, executeBedrockNativeObservation, planBedrockNativeOdysseySkill } = require('./bedrock-skill-manifest.cjs');
const { DEFINITIONS: NATIVE_SKILL_DEFINITIONS } = require('./bedrock-native-skill-system.cjs');
const { createRuntimeExtensions } = require('./runtime/bedrock/index.cjs');
const { PositionFeedback } = require('./runtime/bedrock/navigation/position-feedback.cjs');
const { BedrockNemotronStrategicPlanner } = require('./bedrock-nemotron-strategic-planner.cjs');
const { BedrockMissionCoordinator } = require('./bedrock-mission-coordinator.cjs');
const { resolveAddonCommand } = require('./bedrock-addon-command-compatibility.cjs');
const { BedrockAutomaticMode } = require('./bedrock-gameplay-agent.cjs');

const MAX_COMMAND_BYTES = 2048;
const MAX_VISIBLE_PLAYERS = 64;
const MAX_CHUNKS = 128;
const COMMAND_ACTIONS = new Set(['status', 'inspect', 'wait', 'stay', 'set_home', 'plan_follow', 'plan_return', 'plan_collect', 'inspect_block', 'plan_food', 'plan_shelter', 'plan_craft_planks', 'plan_workflow', 'review_checkpoint', 'advisor_mode', 'advisor_review', 'nemotron_mode', 'nemotron_review', 'mission_start', 'mission_preview', 'mission_stop', 'stop_movement', 'manual_move', 'manual_stop', 'immediate_respawn', 'autonomy_follow', 'follow_player', 'autonomy_stop', 'agent_start', 'agent_stop', 'verified_step', 'experimental_break', 'learning_start', 'native_skill_start', 'learning_stop', 'learning_propose', 'learning_autopilot_start', 'learning_autopilot_stop', 'odyssey_observe', 'odyssey_execute', 'plan_obtain', 'addon_compatibility', 'automatic_mode_start', 'automatic_mode_stop']);
const finitePosition = value => value && typeof value === 'object' &&
  ['x', 'y', 'z'].every(key => typeof value[key] === 'number' &&
    Number.isFinite(value[key]) && Math.abs(value[key]) <= 30_000_000);
const ident = id => id == null ? null : String(id);
const safePoint = point => finitePosition(point)
  ? Object.fromEntries(['x', 'y', 'z'].map(axis => [axis, Math.round(point[axis] * 1000) / 1000]))
  : null;
const validDimension = value => {
  // The pinned 1.26.60 StartGame schema decodes a string enum, while ChangeDimension uses integers.
  const normalized = typeof value === 'string'
    ? ({ overworld: 0, nether: 1, end: 2 })[value] : value;
  return Number.isInteger(normalized) && normalized >= 0 && normalized <= 2 ? normalized : null;
};
const validTick = value => {
  try {
    const tick = BigInt(value ?? -1);
    return tick >= 0n && tick <= 18446744073709551615n ? tick : null;
  } catch { return null; }
};

function atomicJson(file, obj) {
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temp, JSON.stringify(obj), { flag: 'wx', mode: 0o600 });
    renameSync(temp, file);
  } catch (error) {
    try { unlinkSync(temp); } catch {}
    throw error;
  }
}

class BedrockGameplayBridge {
  constructor(client, options = {}) {
    if (!client || typeof client.on !== 'function' || typeof client.removeListener !== 'function') {
      throw new TypeError('Bedrock client is required');
    }
    this.client = client;
    this.clock = options.clock ?? Date.now;
    this.skillCoordinator = options.skillCoordinator ?? getBedrockSkillCoordinator(this, { clock: this.clock });
    this.actionTimeManager = options.actionTimeManager ?? new BedrockActionTimeManager({ clock: this.clock });
    this.commandPath = options.commandPath ?? null;
    this.receiptPath = options.receiptPath ?? null;
    this.manualInputPath = options.manualInputPath ?? null;
    this.visualObservationPath = options.visualObservationPath ?? null;
    this.segmentationObservationPath = options.segmentationObservationPath ?? null;
    this.lastSegmentationSequence = 0;
    this.lastVisualSequence = 0;
    this.lastVisualDecision = { action: 'none', reason: 'awaiting_visual_observation' };
    this.lastManualInputRequestId = null;
    this.lastManualInputFingerprint = null;
    this.pendingManualMovement = null;
    this.manualInputState = { active: false, status: 'idle', reason: 'no_manual_input', expiresAt: null };
    this.movement = options.movement ?? null;
    this.movementPresence = { state: 'idle', reason: 'not_started', attempts: 0, lastAttemptAt: null };
    this.lastMovementStartAttemptAt = -Infinity;
    this.layerOne = options.layerOne ?? null;
    this.layerTwo = options.layerTwo ?? null;
    this.layerThree = options.layerThree ?? null;
    this.layerFour = options.layerFour ?? null;
    this.layerFive = options.layerFive ?? null;
    this.layerSix = options.layerSix ?? null;
    this.layerSeven = options.layerSeven ?? null;
    this.layerEight = options.layerEight ?? null;
    this.addonNavigation = options.addonNavigation ?? null;
    this.terrain = options.terrain ?? null;
    this.terrainCheck = options.terrainCheck ?? new BedrockTerrainCheck();
    this.routePlanner = options.routePlanner ?? null;
    this.registryResolver = options.registryResolver ?? null;
    this.navigationRoute = null;
    this.subchunkRequestKeys = new Map();
    this.subchunkPollingModes = new Map();
    this.subchunkRequestsSent = 0;
    this.subchunksRequested = 0;
    this.subchunkRequestErrors = 0;
    this.subchunkResponsePackets = 0;
    this.subchunkResponseEntries = 0;
    this.subchunkResponseSuccesses = 0;
    this.subchunkResponseAllAir = 0;
    this.subchunkResponseFailures = 0;
    this.subchunkLastResponse = null;
    this.blockNetworkIdsAreHashes = false;
    this.serverCustomBlockPropertiesCount = 0;
    this.autonomy = options.autonomy ?? null;
    this.blockBreaker = options.blockBreaker ??
      (this.movement && this.terrain ? new BedrockBlockBreakExecutor({ clock: this.clock }) : null);
    if (typeof this.movement?.setBlockExecutor === 'function' && this.blockBreaker)
      this.movement.setBlockExecutor(this.blockBreaker);
    this.lifeSenses = options.lifeSenses ?? null;
    this.intelligence = options.intelligence ?? null;
    this.gameplayAgent = options.gameplayAgent ?? null;
    this.automaticMode = options.automaticMode ?? new BedrockAutomaticMode({ clock: this.clock });
    this.nemotronPlanner = options.nemotronPlanner ?? (options.nemotronClient
      ? new BedrockNemotronStrategicPlanner({ client: options.nemotronClient, clock: this.clock }) : null);
    this.nemotronStartedAgent = false;
    this.nemotronStartedMission = null;
    this.missionCoordinator = options.missionCoordinator ?? new BedrockMissionCoordinator({ clock: this.clock });
    this.nemotronPlanner?.onDecision && (this.nemotronPlanner.onDecision = plan => this.applyNemotronDecision(plan));
    this.setInterval = options.setInterval ?? setInterval;
    this.clearInterval = options.clearInterval ?? clearInterval;
    this.spawned = false;
    this.closed = false;
    this.self = null;
    this.position = null;
    this.yaw = null;
    this.pitch = null;
    this.dimension = null;
    this.movementAuthority = null;
    this.movementAuthoritySource = 'unknown';
    this.serverTick = null;
    this.serverTickObservedAt = null;
    this.receivedChunks = new Map();
    this.players = new Map();
    this.playerNames = new Map();
    this.corrections = 0;
    this.lastWorldAt = null;
    this.lastServerPositionAt = null;
    this.positionFeedback = options.positionFeedback ?? new PositionFeedback({ clock: this.clock });
    this.lastReceipt = null;
    this.playerGameMode = 'unknown';
    this.worldGameMode = 'unknown';
    this.difficulty = null;
    this.itemStackNetManager = null;
    this.commandsEnabled = false;
    this.permissionLevel = 'visitor';
    this.pendingBlockPlacement = null;
    this.lastBlockPlacement = null;
    this.inventoryLedger = options.inventoryLedger ?? new BedrockInventoryLedger({ clock: this.clock });
    this.stackRequests = new BedrockStackRequestManager(this.client, {
      isEnabled: () => this.itemStackNetManager === true, timeoutMs: 5000
    });
    this.containerSessions = options.containerSessions ?? new BedrockContainerSessions({ clock: this.clock });
    this.containerOpenExecutor = options.containerOpenExecutor ??
      (this.terrain && this.inventoryLedger
        ? new BedrockContainerOpenExecutor(this, { clock: this.clock }) : null);
    this.pendingGameplayTransactionCompletions = new Map();
    this.gameplayTransactions = options.gameplayTransactions ?? new BedrockGameplayTransactionSuite({
      ledger: this.inventoryLedger,
      stackRequests: this.stackRequests,
      isAddressOpen: address => this.containerSessions.isAddressOpen(address, { dimension: this.dimension }),
      clock: this.clock,
      getHunger: () => Number.isFinite(this.lifeSenses?.hunger) && Number.isFinite(this.lifeSenses?.vitalObservedAt?.hunger)
        ? { value: this.lifeSenses.hunger, observedAt: this.lifeSenses.vitalObservedAt.hunger } : null,
      onComplete: detail => this.recordGameplayTransactionCompletion(detail)
    });
    this.recipeCatalog = options.recipeCatalog ?? new BedrockRecipeCatalog({ clock: this.clock });
    this.runtimeExtensions = options.runtimeExtensions ?? createRuntimeExtensions({
      clock: this.clock,
      experienceDirectory: options.experienceDirectory,
      experienceSessionId: options.experienceSessionId
    });
    this.pendingCraft = null;
    this.lastCraft = null;
    this.pendingResourceGather = null;
    this.pendingResourceGatherIntent = null;
    this.lastResourceGather = null;
    this.selectedHotbarSlot = null;
    this.lastEquipmentAt = null;
    this.lastEquipmentSlot = null;
    this.lastEquipmentNetworkId = null;
    this.pendingHotbarSelection = null;
    this.lastHotbarSelection = null;
    this.survivalPlacement = options.survivalPlacement ??
      (this.terrain && this.inventoryLedger ? new BedrockSurvivalPlacement(this, { clock: this.clock }) : null);
    this.craftingTableSetup = null;
    this.spawnTrace = { respawnSeen: 0, respawnAcknowledged: 0,
      loadingCompleted: false, loadingPacketsSent: 0, handshakeErrors: 0 };
    this.lastRespawnState = null;
    this.lastServerRespawnPacket = null;
    this.respawnRecovery = { state: 'alive', deaths: 0, requests: 0,
      actionRequests: 0, recovered: 0, attempts: 0, lastActionAt: 0,
      firstRequestAt: 0, nextActionAt: 0, serverState: null,
      spawnObserved: false, healthConfirmed: false, immediateRequested: false,
      position: null, resumeTask: null, resumeResult: null, error: null };
    this.watch = null;
    this.controlWatch = null;
    this.commandPollMs = Number.isFinite(options.commandPollMs) ? Math.max(10, Math.min(100, Math.round(options.commandPollMs))) : 25;
    this.controlTickMs = Number.isFinite(options.controlTickMs) ? Math.max(50, Math.min(250, Math.round(options.controlTickMs))) : 100;
    this.learningTickStatus = { state: 'not_started', reason: 'runtime_tick_not_started' };
    this.controlTickStatus = { state: 'not_started', reason: 'control_tick_not_started' };
    this.lastIntelligenceDecision = null;
    this.lastAddonNavigationSnapshot = null;
    this.commandTelemetry = { received: 0, byAction: {}, last: null, events: [] };
    this.packetTelemetry = { received: 0, errors: 0, byType: {}, lastType: null,
      lastAt: null, lastSummary: null, lastError: null, events: [], sent: 0,
      sentByType: {}, lastSentType: null, lastSentSummary: null, sentErrors: 0 };
    this.manualActionLeaseToken = null;
    this.originalQueue = null;
    this.queueTelemetryWrapper = null;
    this.listeners = [];
  }
  bind(event, callback) {
    // Keep bounded packet telemetry for post-session diagnosis. Never retain raw
    // packet bodies, authentication material, account identifiers or player names.
    const wrapped = payload => {
      const telemetry = this.packetTelemetry;
      telemetry.received++;
      telemetry.byType[event] = Math.min(1000000000, (telemetry.byType[event] ?? 0) + 1);
      telemetry.lastType = event;
      telemetry.lastAt = this.clock();
      const summary = {};
      if (payload && typeof payload === 'object') {
        for (const key of ['state', 'mode', 'dimension', 'x', 'y', 'z', 'time',
          'current_tick', 'tick', 'sub_chunk_count', 'highest_subchunk_count', 'sub_chunk_limit',
          'runtime_entity_id', 'entity_runtime_id', 'runtime_id',
          'player_position', 'position', 'rotation', 'velocity', 'delta', 'yaw', 'pitch',
          'movement_authority', 'on_ground', 'teleport', 'window_id', 'container_id',
          'slot', 'selected_slot', 'select_slot', 'count', 'network_id', 'block_id',
          'block_position', 'action_type', 'movement_type', 'flags', 'health', 'food',
          'saturation', 'difficulty', 'enable_commands', 'permission_level']) {
          const value = payload[key];
          if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)) ||
              (typeof value === 'string' && value.length <= 96) ||
              (value && typeof value === 'object' && !Array.isArray(value) &&
                ['x','y','z'].every(axis => Number.isFinite(value[axis])))) {
            summary[key] = value && typeof value === 'object'
              ? { x: value.x, y: value.y, z: value.z } : value;
          }
        }
        if (payload.item && typeof payload.item === 'object') {
          const item = {};
          for (const key of ['network_id', 'id', 'count', 'aux', 'metadata']) {
            const value = payload.item[key];
            if (typeof value === 'number' && Number.isFinite(value)) item[key] = value;
          }
          if (Object.keys(item).length) summary.item = item;
        }
        if (Array.isArray(payload.entries)) summary.entryCount = payload.entries.length;
        if (Array.isArray(payload.records)) summary.recordCount = payload.records.length;
        if (Array.isArray(payload.attributes)) {
          summary.attributeCount = payload.attributes.length;
          summary.attributes = payload.attributes.slice(0, 32).flatMap(attribute => {
            if (!attribute || typeof attribute !== 'object') return [];
            const item = {};
            if (typeof attribute.name === 'string' && /^[a-zA-Z0-9_.:-]{1,80}$/.test(attribute.name))
              item.attribute = attribute.name;
            for (const key of ['current', 'min', 'max', 'value']) {
              if (typeof attribute[key] === 'number' && Number.isFinite(attribute[key]))
                item[key] = attribute[key];
            }
            return Object.keys(item).length ? [item] : [];
          });
        }
      }
      telemetry.lastSummary = summary;
      telemetry.events.push({ at: telemetry.lastAt, direction: 'in', type: event, summary });
      if (telemetry.events.length > 64) telemetry.events.shift();
      try { this.runtimeExtensions?.recordPacket?.('in', event, summary); } catch {}
      try {
        callback(payload);
      } catch (error) {
        telemetry.errors++;
        telemetry.lastError = {
          event,
          name: ['TypeError','RangeError','SyntaxError','AbortError'].includes(error?.name)
            ? error.name : 'Error',
          at: this.clock()
        };
        throw error;
      } finally {
        try { this.runtimeExtensions?.observePacket?.(event, payload, this); }
        catch (error) {
          telemetry.errors++;
          telemetry.lastError = { event, name: ['TypeError','RangeError','SyntaxError'].includes(error?.name)
            ? error.name : 'Error', at: this.clock(), source: 'runtime_extension' };
          // Auxiliary integrations must never interrupt the authenticated session.
          this.runtimeExtensions?.recordSystem?.('packet_projection_error', { event });
        }
      }
    };
    this.client.on(event, wrapped);
    this.listeners.push([event, wrapped]);
  }
  start() {
    if (this.closed || this.watch || this.listeners.length) throw new Error('Bridge already used');
    if (typeof this.client.queue === 'function') {
      const original = this.client.queue;
      const telemetry = this.packetTelemetry;
      const bridge = this;
      this.originalQueue = original;
      this.queueTelemetryWrapper = function (...args) {
        const type = typeof args[0] === 'string' ? args[0] : 'unknown';
        telemetry.sent++;
        telemetry.sentByType[type] = Math.min(1000000000, (telemetry.sentByType[type] ?? 0) + 1);
        telemetry.lastSentType = type;
        const packet = args[1];
        const summary = {};
        if (packet && typeof packet === 'object') {
          for (const key of ['position', 'delta', 'move_vector', 'raw_move_vector',
            'analogue_move_vector', 'input_data', 'input_mode', 'play_mode',
            'interaction_model', 'yaw', 'pitch', 'head_yaw', 'tick', 'runtime_entity_id']) {
            const value = packet[key];
            if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)) ||
                (typeof value === 'string' && value.length <= 64) ||
                (Array.isArray(value) && value.length <= 64) ||
                (value && typeof value === 'object' && !Array.isArray(value) &&
                  ['x','y','z'].every(axis => Number.isFinite(value[axis])))) {
              summary[key] = value;
            }
          }
        }
        telemetry.lastSentSummary = summary;
        telemetry.events.push({ at: this.clock ? this.clock() : Date.now(),
          direction: 'out', type, summary });
        if (telemetry.events.length > 64) telemetry.events.shift();
        try {
          const queued = original.apply(this, args);
          try { bridge.runtimeExtensions?.recordPacket?.('out', type, summary); } catch {}
          return queued;
        } catch (error) {
          telemetry.sentErrors++;
          throw error;
        }
      };
      this.client.queue = this.queueTelemetryWrapper;
    }
    this.bind('start_game', p => this.startGame(p));
    this.bind('spawn', () => this.onSpawn());
    this.bind('respawn', p => this.onRespawn(p));
    this.bind('set_player_game_type', p => this.gameModeChange(p));
    this.bind('update_player_game_type', p => this.gameModeChange(p));
    this.bind('set_movement_authority', p => this.authorityChange(p));
    this.bind('level_chunk', p => {
      this.chunk(p);
      this.terrain?.levelChunk(p);
      this.observeSubchunkPollingChunk(p);
    });
    this.bind('subchunk', p => {
      this.observeSubchunkResponse(p);
      this.terrain?.subChunk(p);
    });
    // Support the canonical packet spelling used by alternate SDK adapters.
    this.bind('sub_chunk', p => {
      this.observeSubchunkResponse(p);
      this.terrain?.subChunk(p);
    });
    this.bind('move_player', p => this.move(p));
    this.bind('correct_player_move_prediction', p => this.correction(p));
    this.bind('set_entity_motion', p => this.motion(p));
    this.bind('container_open', p => {
      const opened = this.containerSessions?.observeOpen?.(p, this.dimension) === true;
      if (opened) this.containerOpenExecutor?.observeOpen?.(p, this.dimension);
    });
    this.bind('container_close', p => {
      const id = p?.window_id ?? p?.container_id;
      if (this.containerSessions?.observeClose?.(p, this.dimension))
        this.gameplayTransactions?.cancelForWindow?.(id, 'server_closed_container_window');
    });
    this.bind('inventory_slot', p => {
      this.inventoryLedger?.observeSlot?.(p);
      // Stack transactions may be acknowledged before Bedrock emits per-slot
      // inventory deltas. Reconcile after every authoritative slot update too;
      // the ledger still enforces the original full-snapshot freshness window.
      this.checkPendingCraft();
      this.gameplayTransactions?.observeInventory?.();
      this.survivalPlacement?.observeInventory?.();
      this.layerThree?.observeInventorySlot(p);
      // A slot delta may complete a pending gather only when the full-snapshot
      // freshness gate still passes inside checkPendingResourceGather().
      this.checkPendingResourceGather();
    });
    this.bind('inventory_content', p => {
      this.inventoryLedger?.observeContent?.(p);
      this.layerOne?.onInventory(p);
      this.layerThree?.observeInventory(p);
      this.layerFour?.observeInventory(this.layerThree?.inventoryItems() ?? { known: false, observedAt: null, counts: {} });
      this.layerFive?.observeInventory(this.layerThree?.inventoryItems() ?? { known: false, observedAt: null, counts: {} });
      this.layerSix?.observeContainer(p);
      this.checkPendingCraft();
      this.gameplayTransactions?.observeInventory?.();
      this.survivalPlacement?.observeInventory?.();
      this.checkPendingResourceGather();
    });
    this.bind('item_registry', p => {
      this.inventoryLedger?.observeItemRegistry(p);
      this.recipeCatalog?.observeItemRegistry(p);
      this.layerThree?.observeItemRegistry(p);
      this.layerFour?.observeInventory(this.layerThree?.inventoryItems() ?? { known: false, observedAt: null, counts: {} });
      this.layerFive?.observeInventory(this.layerThree?.inventoryItems() ?? { known: false, observedAt: null, counts: {} });
    });
    this.bind('crafting_data', p => this.recipeCatalog?.observeCraftingData(p));
    this.bind('set_time', p => this.layerFour?.observeTime(p?.time));
    this.bind('command_output', p => this.onCommandOutput(p));
    this.bind('update_block', p => {
      this.blockBreaker?.observedBlock(p, this.dimension);
      this.observePendingResourceBlock(p);
      this.terrain?.updateBlock(p, this.dimension);
      this.survivalPlacement?.observeBlockUpdate?.(p, this.dimension);
      this.observeBlockPlacement(p);
      this.layerThree?.observeBlock(p, this.dimension);
      this.layerFive?.observeBlockUpdate(p, this.dimension);
      this.layerSix?.observeBlock(p, this.dimension);
    });
    this.bind('add_item_entity', p => this.layerThree?.observeDrop(p, this.dimension));
    this.bind('take_item_entity', p => this.layerThree?.observeTake(p, this.self));
    this.bind('update_attributes', p => this.attributes(p));
    this.bind('set_health', p => {
      this.observeHealth(p?.health);
      this.gameplayTransactions?.observeVitals?.();
    });

    this.bind('add_player', p => this.addPlayer(p));
    // Passive observation, never assume raw numeric entity types are hostile.
    this.bind('add_actor', p => this.lifeSenses?.observeEntity(p));
    this.bind('move_actor_absolute', p => this.lifeSenses?.moveEntity(p));
    this.bind('move_actor_delta', p => this.lifeSenses?.moveEntity(p));
    this.bind('player_list', p => this.playerList(p));
    this.bind('mob_equipment', p => this.equipment(p));
    this.bind('player_hotbar', p => this.playerHotbar(p));
    this.bind('remove_actor', p => this.removeActor(p));
    this.bind('remove_entity', p => this.removeActor(p));
    this.bind('change_dimension', p => this.dimensionChange(p));
    this.bind('close', () => this.stop());
    if (this.commandPath && this.receiptPath) {
      // Keep file IPC responsive without forcing expensive world/intelligence
      // work at the same frequency. The gameplay safety loop remains separate.
      this.watch = this.setInterval(() => this.poll(), this.commandPollMs);
      this.controlWatch = this.setInterval(() => {
        if (this.closed) return;
        this.tickControlPlane();
        this.tickRespawnRecovery();
        this.tickLearning();
      }, this.controlTickMs);
      this.watch.unref?.();
      this.controlWatch.unref?.();
    }
    return this;
  }
  startGame(packet) {
    if (!packet || typeof packet !== 'object') return;
    this.automaticMode?.stop('new_world_session');
    stopLocalAutopilot(this, 'new_world_session');
    this.gameplayAgent?.stop?.('new_world_session');
    this.cancelPendingBlockPlacement('new_world_session');
    this.cancelCraftingTableSetup('new_world_session');
    cancelBedrockOdysseyCraftWorkflow(this, 'new_world_session');
    this.cancelPendingCraft('new_world_session');
    this.cancelResourceGather('new_world_session');
    this.recipeCatalog?.reset();
    this.commandsEnabled = packet.enable_commands === true;
    this.permissionLevel = typeof packet.permission_level === 'string' ? packet.permission_level : 'visitor';
    this.self = ident(packet.runtime_entity_id ?? packet.entity_runtime_id);
    this.selfUnique = ident(packet.entity_id);
    this.position = safePoint(packet.player_position);
    const startRotation = packet.rotation;
    this.pitch = Number.isFinite(startRotation?.x) ? startRotation.x : null;
    this.yaw = Number.isFinite(startRotation?.z) ? startRotation.z :
      Number.isFinite(startRotation?.y) ? startRotation.y : null;
    this.lastServerPositionAt = this.position ? this.clock() : null;
    this.positionFeedback.reset();
    if (this.position) this.positionFeedback.observe(this.position, { at: this.lastServerPositionAt, source: 'start_game' });
    this.dimension = validDimension(packet.dimension);
    this.skillCoordinator?.invalidateDimension?.(this.dimension);
    this.blockNetworkIdsAreHashes = packet.block_network_ids_are_hashes === true;
    this.serverCustomBlockPropertiesCount = Array.isArray(packet.block_properties)
      ? Math.min(1024, packet.block_properties.length) : 0;
    this.itemStackNetManager = typeof packet.enable_item_stack_net_manager === 'boolean'
      ? packet.enable_item_stack_net_manager : null;
    this.inventoryLedger?.reset();
    this.survivalPlacement?.cancel?.('new_world_session');
    this.containerOpenExecutor?.cancel?.('new_world_session');
    this.craftingTableSetup = null;
    this.gameplayTransactions?.cancel?.('new_world_session');
    this.containerSessions?.reset?.(this.dimension, 'new_world_session');
    this.selectedHotbarSlot = null;
    this.lastEquipmentAt = null;
    this.lastEquipmentSlot = null;
    this.lastEquipmentNetworkId = null;
    this.pendingHotbarSelection = null;
    this.lastHotbarSelection = null;
    this.terrain?.reset(this.dimension);
    this.terrainCheck?.reset?.();
    this.intelligence?.reset(this.dimension);
    this.navigationRoute = null;
    this.lastIntelligenceDecision = null;
    this.lastAddonNavigationSnapshot = null;
    if (this.registryResolver && this.terrain) {
      try {
        const mapped = this.registryResolver(packet);
        if (mapped) this.terrain.setRegistry(mapped);
        else this.terrain.setRegistry(new Map());
      } catch { this.terrain.setRegistry(new Map()); }
    }
    this.playerGameMode = this.modeName(packet.player_gamemode);
    this.worldGameMode = this.modeName(packet.world_gamemode);
    this.difficulty = Number.isInteger(packet.difficulty) && packet.difficulty >= 0 &&
      packet.difficulty <= 3 ? packet.difficulty : null;
    this.spawnTrace = { respawnSeen: 0, respawnAcknowledged: 0,
      loadingCompleted: false, loadingPacketsSent: 0, handshakeErrors: 0 };
    this.lastRespawnState = null;
    this.respawnRecovery = { state: 'alive', deaths: 0, requests: 0,
      actionRequests: 0, recovered: 0, attempts: 0, lastActionAt: 0,
      firstRequestAt: 0, nextActionAt: 0, serverState: null,
      spawnObserved: false, healthConfirmed: false, position: null, resumeTask: null,
      resumeResult: null, error: null };
    // Protocol 1.26.60 uses server-authoritative movement; the old
    // set_movement_authority packet was deprecated in 1.21.90.
    const authority = packet.movement_authority;
    const explicit = Number.isInteger(authority) && [0, 1, 2].includes(authority)
      ? authority : ({ client: 0, server: 1, server_with_rewind: 2 })[authority];
    this.movementAuthority = explicit ??
      (Number.isInteger(packet.rewind_history_size) && packet.rewind_history_size > 0 ? 2 : 1);
    this.movementAuthoritySource = explicit == null ? 'protocol_1_26_default' : 'explicit';
    this.serverTick = validTick(packet.current_tick);
    this.serverTickObservedAt = this.serverTick!=null?this.clock():null;
    this.players.clear();
    this.receivedChunks.clear();
    this.subchunkRequestKeys.clear();
    this.subchunkPollingModes.clear();
    this.subchunkRequestsSent = 0;
    this.subchunksRequested = 0;
    this.subchunkRequestErrors = 0;
    this.subchunkResponsePackets = 0;
    this.subchunkResponseEntries = 0;
    this.subchunkResponseSuccesses = 0;
    this.subchunkResponseAllAir = 0;
    this.subchunkResponseFailures = 0;
    this.subchunkLastResponse = null;
    this.lastWorldAt = this.clock();
    this.spawned = false;
    this.movementPresence = { state: 'idle', reason: 'world_reset', attempts: 0, lastAttemptAt: null };
    this.lastMovementStartAttemptAt = -Infinity;
    if (typeof this.movement?.resetSession === 'function') this.movement.resetSession();
    else this.movement?.stop();
    this.layerOne?.reset();
    this.layerTwo?.reset();
    this.layerThree?.reset();
    this.layerFour?.reset();
    this.layerFive?.reset();
    this.layerSix?.reset();
    this.layerSeven?.reset();
    this.addonNavigation?.reset();
    this.autonomy?.stop('world_reset');
    this.blockBreaker?.abort('world_reset');
    if (Number.isInteger(packet.time)) this.layerFour?.observeTime(packet.time);
    this.playerNames.clear();
    this.lifeSenses?.reset(this.dimension);
    if (this.position) this.layerOne?.onServerPosition(this.position);
  }
  modeName(mode) {
    if (typeof mode === 'number' && Number.isInteger(mode))
      mode = ({ 0: 'survival', 1: 'creative', 2: 'adventure',
        3: 'survival_spectator', 4: 'creative_spectator',
        5: 'fallback', 6: 'spectator' })[mode];
    return ['survival', 'creative', 'adventure','survival_spectator',
      'creative_spectator','fallback','spectator'].includes(mode) ? mode : 'unknown';
  }
  gameModeChange(packet) {
    if (this.closed) return;
    // set_player_game_type is local-player only; update_player_game_type carries
    // a player unique id. Never attribute another player's game mode to ours.
    if (packet?.player_unique_id != null && this.selfUnique != null &&
      ident(packet.player_unique_id) !== this.selfUnique) return;
    if (packet?.player_unique_id != null && this.selfUnique == null) return;
    const next = this.modeName(packet?.gamemode);
    if (next !== 'unknown') this.playerGameMode = next;
  }
  respawnRetryDelay(attempt) {
    const safeAttempt = Number.isInteger(attempt) && attempt > 0 ? attempt : 1;
    return Math.min(1800 * (2 ** Math.min(safeAttempt - 1, 16)), 10000);
  }
  sendClientReadyToSpawn(position, now = this.clock()) {
    const recovery = this.respawnRecovery;
    if (!finitePosition(position)) {
      recovery.error = 'server_respawn_position_unavailable';
      recovery.lastActionAt = now;
      recovery.nextActionAt = now + this.respawnRetryDelay(recovery.requests + 1);
      return false;
    }
    recovery.requests++;
    recovery.lastActionAt = now;
    recovery.nextActionAt = now + this.respawnRetryDelay(recovery.requests);
    try {
      this.client.queue('respawn', {
        state: 2, position: safePoint(position), runtime_entity_id: BigInt(this.self)
      });
      recovery.state = 'client_ready_sent';
      recovery.error = null;
      this.spawnTrace.respawnAcknowledged++;
      return true;
    } catch {
      this.spawnTrace.handshakeErrors++;
      recovery.error = 'client_ready_write_failed';
      return false;
    }
  }
  sendRespawnAction(position) {
    const recovery = this.respawnRecovery;
    const now = this.clock();
    if (!finitePosition(position)) {
      recovery.error = 'server_respawn_position_unavailable';
      recovery.lastActionAt = now;
      recovery.nextActionAt = now + this.respawnRetryDelay(recovery.attempts + 1);
      return false;
    }
    // Retry indefinitely with capped exponential backoff; never flood a host.
    recovery.attempts++;
    recovery.lastActionAt = now;
    recovery.nextActionAt = now + this.respawnRetryDelay(recovery.attempts);
    try {
      const blockPos = {
        x: Math.floor(position.x), y: Math.floor(position.y), z: Math.floor(position.z)
      };
      this.client.queue('player_action', {
        runtime_entity_id: BigInt(this.self), action: 'respawn',
        position: blockPos, result_position: blockPos, face: 0
      });
      recovery.actionRequests++;
      recovery.state = 'respawn_action_sent';
      recovery.immediateRequested = false;
      recovery.error = null;
      return true;
    } catch {
      this.spawnTrace.handshakeErrors++;
      recovery.error = 'respawn_action_write_failed';
      return false;
    }
  }
  tickRespawnRecovery() {
    const recovery = this.respawnRecovery;
    if (this.closed || recovery.state === 'alive') return false;
    const now = this.clock();
    if (!Number.isFinite(now) || (!recovery.immediateRequested && now < recovery.firstRequestAt)) return false;
    const position = recovery.position;
    if (!finitePosition(position)) return false;
    if (recovery.state === 'dead_waiting_for_server') {
      if (now < recovery.nextActionAt ||
          (recovery.serverState !== 0 && recovery.serverState !== 1)) return false;
      const sent = this.sendClientReadyToSpawn(position, now);
      if (sent && recovery.serverState === 1) return this.sendRespawnAction(position) || sent;
      return sent;
    }
    if (recovery.state === 'client_ready_sent') {
      if (recovery.serverState === 1 &&
          (recovery.attempts === 0 || now >= recovery.nextActionAt))
        return this.sendRespawnAction(position);
      if (now < recovery.nextActionAt) return false;
      if (recovery.serverState === 0) return this.sendClientReadyToSpawn(position, now);
      return false;
    }
    if (recovery.state === 'respawn_action_sent' &&
        (recovery.immediateRequested || now >= recovery.nextActionAt))
      return this.sendRespawnAction(position);
    return false;
  }
  requestImmediateRespawn() {
    const recovery = this.respawnRecovery;
    if (this.closed) return { status: 'rejected', reason: 'session_closed' };
    if (recovery.state === 'alive')
      return { status: 'rejected', reason: 'bot_not_dead' };
    const now = this.clock();
    if (!Number.isFinite(now))
      return { status: 'rejected', reason: 'respawn_clock_unavailable' };
    // Latch the user's intent even if the server has not supplied its spawn
    // state/position yet. The recovery tick dispatches as soon as it can.
    recovery.immediateRequested = true;
    recovery.firstRequestAt = now;
    recovery.nextActionAt = now;
    const sent = this.tickRespawnRecovery();
    return sent
      ? { status: 'ok', reason: 'immediate_respawn_requested', awaitingServerConfirmation: true }
      : { status: 'accepted', reason: 'immediate_respawn_waiting_for_server_state',
          awaitingServerConfirmation: true };
  }
  restoreRespawnTask(task) {
    const recovery = this.respawnRecovery;
    if (!task) return false;
    let planned;
    if (task.goal === 'follow' && typeof task.playerName === 'string' && task.playerName) {
      planned = this.layerTwo?.follow?.(task.playerName, this.gameplayWorld());
    } else if (task.goal === 'return') {
      planned = this.layerTwo?.returnHome?.(this.gameplayWorld());
    } else {
      recovery.resumeResult = 'unsupported_resume_goal';
      return false;
    }
    if (planned?.status !== 'accepted') {
      recovery.resumeResult = planned?.reason ?? 'resume_target_not_valid';
      return false;
    }
    if (task.autonomous === true) {
      const resumed = this.autonomy?.enable?.(this, { confirmed: true });
      recovery.resumeResult = resumed?.status === 'accepted'
        ? 'autonomous_task_resumed' : (resumed?.reason ?? 'resume_movement_not_ready');
      return resumed?.status === 'accepted';
    }
    recovery.resumeResult = 'navigation_plan_restored';
    return true;
  }
  completeRespawnRecovery() {
    const recovery = this.respawnRecovery;
    if (this.closed || recovery.state === 'alive' || !recovery.healthConfirmed ||
        !finitePosition(recovery.position) || !recovery.spawnObserved) return false;
    const position = safePoint(recovery.position);
    const resumeTask = recovery.resumeTask;
    this.position = position;
    this.lastServerPositionAt = this.clock();
    this.layerOne?.onServerPosition(this.position);
    recovery.recovered++;
    recovery.state = 'alive';
    recovery.attempts = 0;
    recovery.requests = 0;
    recovery.lastActionAt = 0;
    recovery.firstRequestAt = 0;
    recovery.nextActionAt = 0;
    recovery.serverState = null;
    recovery.spawnObserved = false;
    recovery.healthConfirmed = false;
    recovery.immediateRequested = false;
    recovery.position = null;
    this.lastServerRespawnPacket = null;
    recovery.resumeTask = null;
    recovery.error = null;
    this.spawned = true;
    this.ensureMovementPresence(true);
    this.restoreRespawnTask(resumeTask);
    return true;
  }
  observeHealth(health) {
    if (this.closed || !Number.isFinite(health) || !this.self) return;
    if (health <= 0) {
      this.cancelPendingBlockPlacement('player_died');
      this.gameplayTransactions?.cancel?.('player_died');
      this.survivalPlacement?.cancel?.('player_died');
      this.containerOpenExecutor?.cancel?.('player_died');
      this.containerSessions?.reset?.(this.dimension, 'player_died');
      if (!this.spawned || this.respawnRecovery.state !== 'alive') return;
      const follow = this.layerTwo?.preview?.(this.gameplayWorld());
      const autonomous = this.autonomy?.snapshot?.()?.active === true;
      const resumeTask = follow && ['follow', 'return'].includes(follow.goal)
        ? { goal: follow.goal, playerName: follow.targetName ?? null, autonomous }
        : null;
      const now = this.clock();
      // Bedrock can deliver the spawn-state packet before the zero-health
      // attribute update. Preserve a recent packet so that event ordering
      // cannot erase the only server-provided spawn position for this death.
      const priorRespawn = this.lastServerRespawnPacket &&
        Number.isFinite(this.lastServerRespawnPacket.at) &&
        now >= this.lastServerRespawnPacket.at &&
        now - this.lastServerRespawnPacket.at <= 2000
          ? this.lastServerRespawnPacket : null;
      this.respawnRecovery.state = priorRespawn?.state === 1
        ? 'client_ready_sent' : 'dead_waiting_for_server';
      this.respawnRecovery.deaths++;
      this.respawnRecovery.attempts = 0;
      this.respawnRecovery.requests = priorRespawn?.state === 1 ? 1 : 0;
      this.respawnRecovery.lastActionAt = 0;
      this.respawnRecovery.firstRequestAt = now + 4000;
      this.respawnRecovery.nextActionAt = this.respawnRecovery.firstRequestAt;
      this.respawnRecovery.serverState = priorRespawn &&
        (priorRespawn.state === 0 || priorRespawn.state === 1) ? priorRespawn.state : null;
      this.respawnRecovery.spawnObserved = priorRespawn?.state === 1 &&
        finitePosition(priorRespawn.position);
      this.respawnRecovery.healthConfirmed = false;
      this.respawnRecovery.immediateRequested = false;
      this.respawnRecovery.position = priorRespawn?.position ?? null;
      this.lastServerRespawnPacket = null;
      this.respawnRecovery.resumeTask = resumeTask;
      this.respawnRecovery.resumeResult = null;
      this.respawnRecovery.error = null;
      this.lastRespawnState = null;
      this.gameplayAgent?.stop?.('player_died');
      this.spawned = false;
      this.movementPresence = { ...this.movementPresence, state: 'waiting', reason: 'player_died' };
      this.autonomy?.stop('player_died');
      this.blockBreaker?.abort('player_died');
      this.cancelResourceGather('player_died');
      this.movement?.stopPresence?.('player_died');
      this.movement?.stop?.('player_died', { silent: true });
      this.layerTwo?.cancel?.();
      this.addonNavigation?.emergencyStop?.();
      return;
    }
    if (this.respawnRecovery.state !== 'alive') {
      // Health and Respawn packets may arrive in either order. Health alone
      // cannot release movement; wait for this death's server spawn position.
      this.respawnRecovery.healthConfirmed = true;
      this.completeRespawnRecovery();
    } else {
      // Do not retain normal join evidence as stale proof for a later death.
      this.lastServerRespawnPacket = null;
    }
  }
  onRespawn(packet) {
    if (this.closed || !packet || !Number.isInteger(packet.state)) return;
    const incomingId = ident(packet.runtime_entity_id);
    if (incomingId && incomingId !== '0') this.self = incomingId;
    this.spawnTrace.respawnSeen++;
    this.lastRespawnState = packet.state;
    const position = finitePosition(packet.position) ? safePoint(packet.position) : null;
    this.lastServerRespawnPacket = { state: packet.state, position, at: this.clock() };
    if (!this.self || typeof this.client.queue !== 'function') return;
    const recovery = this.respawnRecovery;
    if (recovery.state !== 'alive') {
      if (packet.state !== 0 && packet.state !== 1) return;
      recovery.serverState = packet.state;
      if (position) {
        recovery.position = position;
        if (packet.state === 1) {
          recovery.spawnObserved = true;
          this.position = { ...position };
          this.lastServerPositionAt = this.clock();
          this.positionFeedback.observe(position, { at: this.lastServerPositionAt, source: 'respawn' });
          this.layerOne?.onServerPosition(this.position);
        }
      } else {
        recovery.error = 'server_respawn_position_unavailable';
      }
      if (packet.state === 0 && recovery.state !== 'dead_waiting_for_server') {
        // The host returned to SearchingForSpawn. Re-enter the ready phase
        // instead of resending PlayerAction(respawn) forever. Reset the
        // action-cycle counter so the next ReadyToSpawn can be acknowledged.
        recovery.state = 'dead_waiting_for_server';
        recovery.attempts = 0;
        recovery.spawnObserved = false;
      }
      if (this.completeRespawnRecovery()) return;
      this.tickRespawnRecovery();
      return;
    }
    // Normal first join / non-death handshake remains unchanged.
    if (packet.state !== 1 || !position) return;
    try {
      this.client.queue('respawn', {
        state: 2, position, runtime_entity_id: BigInt(this.self)
      });
      this.spawnTrace.respawnAcknowledged++;
      this.position = { ...position };
      this.lastServerPositionAt = this.clock();
      this.positionFeedback.observe(position, { at: this.lastServerPositionAt, source: 'respawn' });
      this.layerOne?.onServerPosition(this.position);
    } catch { this.spawnTrace.handshakeErrors++; }
  }
  onSpawn() {
    if (this.closed) return;
    if (this.respawnRecovery.state !== 'alive') {
      this.respawnRecovery.spawnObserved = true;
      this.completeRespawnRecovery();
      return;
    }
    this.spawned = true;
    if (this.spawnTrace.loadingCompleted || typeof this.client.queue !== 'function') {
      // The health+Respawn recovery path may already have re-anchored the
      // movement stream before the SDK emits its companion spawn event.
      if (this.spawnTrace.loadingCompleted &&
          this.movement?.snapshot?.()?.presenceActive !== true)
        this.ensureMovementPresence(true);
      return;
    }
    try {
      this.client.queue('serverbound_loading_screen', { type: 1 });
      this.spawnTrace.loadingPacketsSent++;
      this.client.queue('serverbound_loading_screen', { type: 2 });
      this.spawnTrace.loadingPacketsSent++;
      this.spawnTrace.loadingCompleted = true;
      this.ensureMovementPresence(true);
    } catch { this.spawnTrace.handshakeErrors++; }
  }
  authorityChange(packet) {
    if (this.closed) return;
    const authority = packet?.movement_authority;
    const next = Number.isInteger(authority) && authority >= 0 && authority <= 2 ? authority :
      ({ client: 0, server: 1, server_with_rewind: 2 })[authority] ?? null;
    if (next === null) return;
    if (this.movementAuthority !== next) {
      // Changing movement prediction authority invalidates the active writer.
      this.movement?.stop?.('movement_authority_changed', { silent: true });
      this.movementAuthority = next;
      this.movementAuthoritySource = 'explicit_authority_update';
      if (this.spawned && [1,2].includes(next)) this.ensureMovementPresence(true);
      else {
        this.movement?.stopPresence?.('authority_changed');
        this.movementPresence = { ...this.movementPresence, state: 'waiting',
          reason: next === 0 ? 'client_authoritative_movement_not_supported' : 'authority_changed' };
      }
    }
  }
  attributes(packet) {
    const id = ident(packet?.runtime_entity_id ?? packet?.runtime_id);
    if (!id || id !== this.self || !Array.isArray(packet?.attributes)) return;
    const values = {};
    for (const attr of packet.attributes.slice(0, 64)) {
      if (!Number.isFinite(attr?.current)) continue;
      if (attr.name === 'minecraft:health') values.health = attr.current;
      if (attr.name === 'minecraft:player.hunger') values.hunger = attr.current;
      if (attr.name === 'minecraft:player.max_health') values.maxHealth = attr.current;
      if (attr.name === 'minecraft:player.air_supply' || attr.name === 'minecraft:air_supply') values.air = attr.current;
    }
    this.lifeSenses?.observeVitals(values);
    if (values.health !== undefined) this.observeHealth(values.health);
    this.gameplayTransactions?.observeVitals?.();
    const firstWarning = this.layerOne?.onVitals(values);
    const survival = this.layerFour?.observeVitals(values);
    if (firstWarning || survival?.becameCritical || this.layerFour?.critical) this.movement?.stop();
  }
  positionStatus() {
    const age = this.lastServerPositionAt == null
      ? null : this.clock() - this.lastServerPositionAt;
    const motion = this.movement?.snapshot?.() ?? {};
    const sessionReady = !this.closed && this.spawned && this.self != null &&
      this.position != null && Number.isInteger(this.dimension) &&
      [1, 2].includes(this.movementAuthority) &&
      typeof this.serverTick === 'bigint' && this.receivedChunks.size > 0;
    if (!sessionReady || age == null || !Number.isFinite(age) || age < 0)
      return { usable: false, mode: 'position_unknown', ageMs: age };
    if (motion.unconfirmedMovement === true)
      return { usable: false, mode: 'awaiting_server_position', ageMs: age };
    if (age <= 7000)
      return { usable: true, mode: 'server_fresh', ageMs: age };
    // Bedrock may stay silent when the client is stationary. Keep the spawn
    // anchor only while the input stream is neutral; after movement, require
    // a fresh server correction before autonomy can trust the new position.
    if (motion.presenceActive === true && motion.nonNeutralFrames === 0 &&
        Number.isInteger(motion.presenceFrames) && motion.presenceFrames > 0)
      return { usable: true, mode: 'idle_spawn_anchor', ageMs: age };
    return { usable: false, mode: 'server_position_stale', ageMs: age };
  }
  positionUsable() { return this.positionStatus().usable; }
  isIdlePositionAnchor() { return this.positionStatus().mode === 'idle_spawn_anchor'; }
  gameplayWorld() {
    return { position: this.position, dimension: this.dimension, spawned: this.spawned,
      chunks: this.receivedChunks.size,
      safetyHold: (this.layerOne?.snapshot()?.safetyHold ?? false) || (this.layerFour?.critical ?? false) };
  }
  readinessInput() {
    const age = this.lastServerPositionAt == null ? null :
      Math.max(0, this.clock() - this.lastServerPositionAt);
    return {
      spawned: this.spawned, hasSelfEntity: this.self != null,
      hasPosition: this.position !== null, positionAgeMs: age,
      positionUsable: this.positionUsable(),
      idlePositionAnchor: this.isIdlePositionAnchor(),
      receivedChunkHeaders: this.receivedChunks.size,
      movementAuthority: this.movementAuthority,
      blocksDecoded: (this.terrain?.snapshot().decodedSections ?? 0)>0,
      movementCorrections: this.corrections, sessionClosed: this.closed
    };
  }
  advisorWorld() {
    const world = this.gameplayWorld();
    const survival = this.layerFour?.snapshot();
    return {
      spawned: world.spawned, positionKnown: world.position !== null,
      chunks: world.chunks, safetyHold: world.safetyHold,
      survivalLevel: survival?.level ?? 'unknown',
      survivalReason: survival?.reason ?? 'unavailable',
      foodOptions: survival?.foodOptions?.length ?? 0,
      taskStatus: survival?.taskStatus ?? 'none',
      followStatus: this.layerTwo?.preview(world).status ?? 'idle',
      resourceStatus: this.layerThree?.preview(world).status ?? 'idle',
      buildStatus: this.layerFive?.snapshot(world).state ?? 'idle',
      workflowStatus: this.layerSix?.snapshot(world).state ?? 'idle',
      playerGameMode: this.playerGameMode === 'fallback' ? this.worldGameMode : this.playerGameMode,
      loadingPacketsSent: this.spawnTrace?.loadingPacketsSent ?? 0,
      loadingErrors: this.spawnTrace?.handshakeErrors ?? 0,
      movementAuthority: this.movementAuthority,
      isNight: survival?.isNight ?? null
    };
  }
  playerList(packet) {
    if (this.closed || !packet || typeof packet !== 'object') return;
    // Bedrock may send AddPlayer before PlayerList. Reconcile both packet
    // orders so an initially unnamed actor gains its gamertag when available.
    const payload = packet.records ?? packet.entries;
    const entries = Array.isArray(payload) ? payload :
      payload && typeof payload === 'object'
        ? (Array.isArray(payload.records) ? payload.records : payload.entries)
        : null;
    if (!Array.isArray(entries)) return;
    const action = packet.action_type ?? packet.action ?? payload?.type ?? payload?.action;
    const removal = action === 'remove' || action === 1;
    for (const p of entries.slice(0, MAX_VISIBLE_PLAYERS)) {
      const uuid = typeof p.uuid === 'string' ? p.uuid : null;
      if (!uuid || uuid.length > 64) continue;
      if (removal) {
        this.playerNames.delete(uuid);
        for (const [id, player] of this.players) {
          if (player.uuid !== uuid) continue;
          this.players.delete(id);
          this.layerTwo?.removePlayer(id);
        }
        continue;
      }
      const name = p.username;
      if (typeof name !== 'string' || !/^[a-zA-Z0-9_ #.-]{1,32}$/.test(name)) continue;
      if (this.playerNames.size >= MAX_VISIBLE_PLAYERS && !this.playerNames.has(uuid)) continue;
      this.playerNames.set(uuid, name);
      for (const [id, player] of this.players) {
        if (player.uuid !== uuid) continue;
        player.username = name;
        this.layerTwo?.observePlayer(id, name, player.position, this.dimension);
      }
    }
  }
  playerHotbar(packet) {
    if (this.closed || (packet?.window_id !== 0 && packet?.window_id !== 'inventory') ||
        packet?.select_slot !== true || !Number.isInteger(packet?.selected_slot) ||
        packet.selected_slot < 0 || packet.selected_slot > 8) return;
    this.selectedHotbarSlot = packet.selected_slot;
    const verified = this.lastHotbarSelection;
    if (verified?.status === 'verified' && verified.slot !== packet.selected_slot) {
      this.lastHotbarSelection = { ...verified, status: 'invalidated',
        reason: 'server_hotbar_slot_changed' };
    }
    if (this.pendingHotbarSelection?.slot === packet.selected_slot)
      this.pendingHotbarSelection.playerHotbarAckAt = this.clock();
  }
  equipment(packet) {
    if (this.closed || ident(packet?.runtime_entity_id ?? packet?.runtime_id) !== this.self) return;
    const selected = packet?.selected_slot;
    const itemId = packet?.item?.network_id ?? packet?.item?.id ?? null;
    this.layerTwo?.observeEquipment(selected ?? packet?.slot, itemId);
    if (!Number.isInteger(selected) || selected < 0 || selected > 8) return;
    this.selectedHotbarSlot = selected;
    this.lastEquipmentAt = this.clock();
    this.lastEquipmentSlot = selected;
    this.lastEquipmentNetworkId = Number.isInteger(itemId) ? itemId : null;
    const verified = this.lastHotbarSelection;
    if (verified?.status === 'verified' &&
        (verified.slot !== selected || (itemId != null && Number(itemId) !== verified.networkId))) {
      this.lastHotbarSelection = { ...verified, status: 'invalidated',
        reason: 'server_equipment_changed' };
    }
    const pending = this.pendingHotbarSelection;
    if (pending && pending.slot === selected && Number.isInteger(itemId) && itemId === pending.networkId) {
      this.lastHotbarSelection = { ...pending, status: 'verified',
        verifiedAt: this.clock(), reason: 'server_mob_equipment_confirmed' };
      this.pendingHotbarSelection = null;
      this.resumePendingResourceGatherIntent();
    }
  }
  resumePendingResourceGatherIntent() {
    const intent = this.pendingResourceGatherIntent;
    if (!intent) return false;
    const age = this.clock() - intent.requestedAt;
    if (!Number.isFinite(age) || age < 0 || age > 5000 ||
        this.closed || !this.spawned || this.dimension !== intent.dimension ||
        !this.position || !this.positionUsable() ||
        this.lastHotbarSelection?.status !== 'verified' ||
        this.lastHotbarSelection.slot !== intent.slot ||
        this.lastHotbarSelection.itemName !== intent.itemName ||
        Number(this.lastHotbarSelection.networkId) !== Number(intent.networkId)) {
      this.pendingResourceGatherIntent = null;
      this.lastResourceGather = { status: 'stopped', reason: 'pickaxe_or_world_confirmation_not_valid',
        resource: intent.resource, position: { ...intent.position }, completedAt: this.clock() };
      return false;
    }
    this.pendingResourceGatherIntent = null;
    const result = this.startResourceGather(intent.skillId, intent.position, true, {
      targetSource: intent.targetSource, resumedAfterToolSelection: true
    });
    if (result?.status === 'accepted') {
      if (this.pendingResourceGather) this.pendingResourceGather.resumedAfterToolSelection = true;
      if (this.lastResourceGather) this.lastResourceGather = {
        ...this.lastResourceGather, resumedAfterToolSelection: true
      };
      return true;
    }
    this.lastResourceGather = { status: result?.status ?? 'rejected',
      reason: result?.reason ?? 'resource_gather_resume_failed', resource: intent.resource,
      position: { ...intent.position }, completedAt: this.clock() };
    return false;
  }
  hotbarSelectionSnapshot() {
    const intent = this.pendingResourceGatherIntent;
    if (intent && (this.clock() - intent.requestedAt < 0 || this.clock() - intent.requestedAt > 5000)) {
      this.pendingResourceGatherIntent = null;
      this.lastResourceGather = { status: 'stopped', reason: 'pickaxe_server_confirmation_timeout',
        resource: intent.resource, position: { ...intent.position }, targetSource: intent.targetSource,
        completedAt: this.clock() };
    }
    const pending = this.pendingHotbarSelection;
    if (pending && this.clock() - pending.requestedAt > 5000) {
      this.lastHotbarSelection = { ...pending, status: 'timed_out',
        reason: 'server_equipment_confirmation_timeout' };
      this.pendingHotbarSelection = null;
    }
    return {
      selectedSlot: this.selectedHotbarSlot,
      pending: this.pendingHotbarSelection ? { ...this.pendingHotbarSelection } : null,
      last: this.lastHotbarSelection ? { ...this.lastHotbarSelection } : null
    };
  }
  selectHotbarTool(primitive) {
    this.hotbarSelectionSnapshot();
    const suffix = ({ equipAxe: '_axe', equipHoe: '_hoe',
      equipPickaxe: '_pickaxe', equipSword: '_sword' })[primitive];
    if (!suffix) return { status: 'rejected', reason: 'unsupported_hotbar_tool' };
    const inventory = this.layerThree?.hotbarItems?.();
    if (!inventory?.known || !Number.isFinite(inventory.observedAt) ||
        this.clock() - inventory.observedAt < 0 || this.clock() - inventory.observedAt > 10000)
      return { status: 'rejected', reason: 'fresh_hotbar_inventory_required' };
    if (this.pendingHotbarSelection && this.clock() - this.pendingHotbarSelection.requestedAt <= 5000)
      return { status: 'rejected', reason: 'hotbar_selection_pending' };
    const candidate = Array.isArray(inventory.slots) ? inventory.slots.find(item =>
      typeof item?.itemName === 'string' && item.itemName.endsWith(suffix) &&
      item.count > 0 && Number.isInteger(item.networkId) && item.networkId > 0 &&
      Number.isInteger(item.slot) && item.slot >= 0 && item.slot <= 8) : null;
    if (!candidate) return { status: 'rejected', reason: 'matching_tool_not_in_hotbar' };
    if (this.selectedHotbarSlot === candidate.slot &&
        this.lastHotbarSelection?.status === 'verified' &&
        this.lastHotbarSelection?.itemName === candidate.itemName)
      return { status: 'ok', reason: 'requested_tool_already_server_selected',
        primitive, itemName: candidate.itemName, selectedSlot: candidate.slot,
        awaitingServerConfirmation: false };
    if (typeof this.client.queue !== 'function')
      return { status: 'rejected', reason: 'bedrock_packet_queue_unavailable' };
    const pending = { primitive, itemName: candidate.itemName, networkId: candidate.networkId,
      slot: candidate.slot, requestedAt: this.clock(), playerHotbarAckAt: null,
      status: 'awaiting_server_confirmation' };
    this.lastHotbarSelection = null;
    this.pendingHotbarSelection = pending;
    try {
      this.client.queue('player_hotbar', {
        selected_slot: candidate.slot, window_id: 0, select_slot: true
      });
    } catch {
      this.pendingHotbarSelection = null;
      return { status: 'rejected', reason: 'hotbar_selection_packet_failed' };
    }
    return { status: 'accepted', reason: 'hotbar_selection_sent_waiting_server_equipment',
      primitive, itemName: candidate.itemName, selectedSlot: candidate.slot,
      awaitingServerConfirmation: true };
  }
  chunk(packet) {
    if (this.closed || !packet || !Number.isInteger(packet.x) || !Number.isInteger(packet.z)) return;
    if (Math.abs(packet.x) > 1875000 || Math.abs(packet.z) > 1875000) return;
    const dimension = validDimension(packet.dimension) ?? this.dimension ?? 0;
    const key = dimension + ':' + packet.x + ':' + packet.z;
    this.receivedChunks.delete(key);
    this.receivedChunks.set(key, this.clock());
    if (this.receivedChunks.size > MAX_CHUNKS) this.receivedChunks.delete(this.receivedChunks.keys().next().value);
    this.lastWorldAt = this.clock();
  }

  isSubchunkPollingChunk(packet) {
    if (!packet || typeof packet !== 'object') return false;
    const count = packet.sub_chunk_count;
    // 1.26.40+ uses negative SubChunkCount values for polling. Accept both
    // signed and unsigned representations used by protocol adapters.
    if (Number.isInteger(count) && count < 0) return true;
    if (Number.isInteger(count) && [0xfffffffe, 0xffffffff].includes(count >>> 0)) return true;
    // Protocol 1.26.60 exposes the optional request limit as
    // highest_subchunk_count (older adapters may use sub_chunk_limit).
    return Number.isInteger(packet.highest_subchunk_count) ||
      Number.isInteger(packet.sub_chunk_limit) ||
      Number.isInteger(packet.subchunk_request_limit);
  }

  subchunkPollingLimit(packet) {
    const raw = packet?.highest_subchunk_count ??
      packet?.sub_chunk_limit ?? packet?.subchunk_request_limit;
    if (!Number.isInteger(raw) || raw === -1) return null;
    if (raw < 0) return 0;
    return Math.min(48, raw);
  }

  observeSubchunkPollingChunk(packet) {
    if (!packet || !Number.isInteger(packet.x) || !Number.isInteger(packet.z)) return 0;
    const dimension = validDimension(packet.dimension);
    if (dimension == null || dimension !== this.dimension) return 0;
    const key = [dimension, packet.x, packet.z].join(':');
    if (!this.isSubchunkPollingChunk(packet)) {
      this.subchunkPollingModes.delete(key);
      return 0;
    }
    this.subchunkPollingModes.delete(key);
    this.subchunkPollingModes.set(key, {
      requestLimit: this.subchunkPollingLimit(packet),
      observedAt: this.clock()
    });
    while (this.subchunkPollingModes.size > MAX_CHUNKS)
      this.subchunkPollingModes.delete(this.subchunkPollingModes.keys().next().value);
    return this.requestLocalSubchunks(packet);
  }

  observeSubchunkResponse(packet) {
    if (!packet || typeof packet !== 'object') return;
    this.subchunkResponsePackets++;
    const center = packet.origin ?? packet.center;
    const entries = packet.entries ?? packet.sub_chunk_data;
    const dimension = validDimension(packet.dimension);
    if (!center || dimension == null || !Array.isArray(entries)) return;
    this.subchunkResponseEntries += entries.length;
    const now = this.clock();

    for (const entry of entries) {
      const offset = entry?.sub_chunk_pos_offset ?? entry?.subChunkPosOffset ??
        entry?.offset ?? entry;
      const dx = offset?.x ?? offset?.dx;
      const dy = offset?.y ?? offset?.dy;
      const dz = offset?.z ?? offset?.dz;
      if (![dx, dy, dz, center.x, center.y, center.z].every(Number.isInteger)) continue;
      const chunkX = center.x + dx;
      const sectionY = center.y + dy;
      const chunkZ = center.z + dz;
      const result = entry.result ?? entry.sub_chunk_request_result;
      const success = result === 'success' || result === 1;
      const allAir = result === 'success_all_air' || result === 6;
      if (success) this.subchunkResponseSuccesses++;
      else if (allAir) this.subchunkResponseAllAir++;
      else this.subchunkResponseFailures++;

      const key = [dimension, chunkX, sectionY, chunkZ].join(':');
      if (success || allAir) {
        this.subchunkRequestKeys.delete(key);
      } else {
        const previous = this.subchunkRequestKeys.get(key);
        if (previous) this.subchunkRequestKeys.set(key, { ...previous, lastAt: now });
      }
      this.subchunkLastResponse = {
        dimension, chunkX, sectionY, chunkZ,
        result: typeof result === 'string' || Number.isInteger(result) ? result : 'unknown',
        at: now
      };
    }
  }

  requestLocalSubchunks(packet) {
    if (this.closed || typeof this.client.queue !== 'function' || !packet ||
        !Number.isInteger(packet.x) || !Number.isInteger(packet.z)) return 0;
    const dimension = validDimension(packet.dimension);
    const position = this.position;
    if (dimension == null || dimension !== this.dimension || !finitePosition(position))
      return 0;

    const chunkKey = [dimension, packet.x, packet.z].join(':');
    const mode = this.subchunkPollingModes.get(chunkKey);
    const hasExactTargets = Array.isArray(packet.targetSections);
    if (!mode && !this.isSubchunkPollingChunk(packet) && !hasExactTargets) return 0;

    // SubChunkRequest offsets are relative to the player's absolute subchunk
    // position. X/Z in the center are chunk coordinates; Y is a section index.
    const center = {
      x: Math.floor(position.x / 16),
      y: Math.floor(position.y / 16),
      z: Math.floor(position.z / 16)
    };
    const dx = packet.x - center.x;
    const dz = packet.z - center.z;
    if (![center.x, center.y, center.z, dx, dz].every(Number.isInteger) ||
        Math.abs(center.x) > 1875000 || Math.abs(center.z) > 1875000 ||
        Math.abs(dx) > 127 || Math.abs(dz) > 127 ||
        center.y < -16 || center.y > 32) return 0;

    const sections = hasExactTargets
      ? [...new Set(packet.targetSections.filter(Number.isInteger))]
      : [-2, -1, 0, 1, 2].map(offset => center.y + offset);
    sections.sort((a, b) => Math.abs(a - center.y) - Math.abs(b - center.y) || a - b);

    const rawLimit = this.subchunkPollingLimit(packet);
    const limit = rawLimit ?? mode?.requestLimit ?? null;
    if (limit === 0) return 0;
    const maxRequests = limit == null ? sections.length : Math.min(sections.length, limit);
    const now = this.clock();
    const requests = [];
    const requestKeys = [];

    for (const sectionY of sections) {
      if (requests.length >= maxRequests) break;
      if (sectionY < -16 || sectionY > 32) continue;
      const offsetY = sectionY - center.y;
      if (!Number.isInteger(offsetY) || Math.abs(offsetY) > 127) continue;
      const key = [dimension, packet.x, sectionY, packet.z].join(':');
      const previous = this.subchunkRequestKeys.get(key);
      if (previous) {
        const retryDelay = Math.min(10000,
          500 * (2 ** Math.min(Math.max(0, previous.attempts - 1), 4)));
        const age = now - previous.lastAt;
        if (age < 0 || age < retryDelay) continue;
      }
      requests.push({ x: dx, y: offsetY, z: dz });
      requestKeys.push({ key, attempts: (previous?.attempts ?? 0) + 1 });
    }

    if (requests.length === 0) return 0;
    try {
      this.client.queue('subchunk_request', { dimension, requests, origin: center });
      for (const item of requestKeys)
        this.subchunkRequestKeys.set(item.key, { lastAt: now, attempts: item.attempts });
      while (this.subchunkRequestKeys.size > 512)
        this.subchunkRequestKeys.delete(this.subchunkRequestKeys.keys().next().value);
      this.subchunkRequestsSent++;
      this.subchunksRequested += requests.length;
      return requests.length;
    } catch {
      this.subchunkRequestErrors++;
      return 0;
    }
  }
  move(packet) {
    if (this.closed || !packet) return;
    const id = ident(packet.runtime_entity_id ?? packet.runtime_id);
    if (!id) return;
    const pos = safePoint(packet.position);
    if (!pos) return;
    if (id === this.self) {
      const rawMode = packet.mode;
      const modeName = typeof rawMode === 'string'
        ? rawMode.toLowerCase().replace(/[^a-z]/g, '') : '';
      const rotationOnly = rawMode === 3 ||
        ['rotation', 'onlyheadrot', 'onlyheadrotation'].includes(modeName);
      if (Number.isFinite(packet.yaw)) this.yaw = packet.yaw;
      if (Number.isFinite(packet.pitch)) this.pitch = packet.pitch;
      // OnlyHeadRot carries a position field for schema compatibility. It
      // must never move the world anchor or clear pending movement prediction.
      if (rotationOnly) {
        this.movement?.observeRotation?.(this.yaw, this.pitch);
        return;
      }
      this.position = pos;
      this.lastServerPositionAt = this.clock();
      this.layerOne?.onServerPosition(pos);
      const normalPosition = rawMode === 0 || modeName === 'normal';
      const observedAt = this.lastServerPositionAt;
      const predictedPosition = this.movement?.snapshot?.()?.predictedPosition ?? null;
      this.positionFeedback.observe(pos, { at: observedAt,
        source: normalPosition ? 'move_player' : 'teleport', predictedPosition });
      if (normalPosition) {
        this.movement?.observeServerPosition?.(pos, observedAt);
        this.confirmPendingManualMovement(pos, observedAt);
      } else {
        // Reset and Teleport are authoritative re-anchors, not positive
        // acknowledgements of the preceding joystick input.
        this.movement?.teleport?.(pos, packet);
      }
    } else if (this.players.has(id)) {
      this.players.get(id).position = pos;
      this.players.get(id).seenAt = this.clock();
      this.lifeSenses?.moveEntity(packet);
      this.layerTwo?.movePlayer(id, pos);
      this.layerThree?.moveDrop(id, pos);
    }
  }
  correction(packet) {
    if (this.closed || !packet) return;
    const pos = safePoint(packet.position);
    if (!pos || this.self == null) return;
    const predictedPosition = this.movement?.snapshot?.()?.predictedPosition ?? null;
    this.position = pos;
    this.lastServerPositionAt = this.clock();
    this.positionFeedback.observe(pos, { at: this.lastServerPositionAt,
      source: 'correction', predictedPosition });
    this.corrections++;
    if (Number.isFinite(packet.rotation?.x)) this.pitch = packet.rotation.x;
    if (Number.isFinite(packet.rotation?.z)) this.yaw = packet.rotation.z;
    this.layerOne?.onServerPosition(pos);
    const tick = validTick(packet.tick);
    if (tick !== null && (this.serverTick == null || tick > this.serverTick)) {
      this.serverTick = tick;
      this.serverTickObservedAt = this.clock();
    }
    this.movement?.observeRotation?.(this.yaw, this.pitch);
    this.movement?.correct?.(pos, tick, packet);
  }
  motion(packet) {
    if (this.closed || !packet || this.self == null ||
        ident(packet.runtime_entity_id) !== this.self) return;
    this.movement?.knockback?.(packet);
  }
  addPlayer(packet) {
    if (!packet || this.closed) return;
    const id = ident(packet.runtime_entity_id ?? packet.runtime_id);
    if (!id || id === this.self) return;
    if (this.players.size >= MAX_VISIBLE_PLAYERS && !this.players.has(id)) return;
    const position = safePoint(packet.position);
    if (!position) return;
    const uuid = typeof packet.uuid === 'string' ? packet.uuid : null;
    const name = typeof packet.username === 'string' ? packet.username : this.playerNames.get(uuid);
    this.players.set(id, { position, seenAt: this.clock(), uuid, username: name ?? null });
    this.lifeSenses?.observePlayer(id,position);
    this.layerTwo?.observePlayer(id, name, position, this.dimension);
  }
  removeActor(packet) {
    if (!packet) return;
    const id = ident(packet.entity_id_self ?? packet.entity_id ?? packet.runtime_entity_id ?? packet.runtime_id);
    if (id) {
      this.players.delete(id);
      this.lifeSenses?.removeEntity(packet);
      this.layerTwo?.removePlayer(id);
      this.layerThree?.removeEntity(id);
    }
  }
  dimensionChange(packet) {
    if (this.closed) return;
    this.cancelPendingBlockPlacement('dimension_changed');
    this.cancelCraftingTableSetup('dimension_changed');
    cancelBedrockOdysseyCraftWorkflow(this, 'dimension_changed');
    this.cancelPendingCraft('dimension_changed');
    this.cancelResourceGather('dimension_changed');
    this.gameplayTransactions?.cancel?.('dimension_changed');
    this.survivalPlacement?.cancel?.('dimension_changed');
    this.containerOpenExecutor?.cancel?.('dimension_changed');
    this.gameplayAgent?.stop?.('dimension_changed');
    this.dimension = validDimension(packet?.dimension);
    this.skillCoordinator?.invalidateDimension?.(this.dimension);
    this.containerSessions?.reset?.(this.dimension, 'dimension_changed');
    this.terrain?.reset(this.dimension);
    this.navigationRoute = null;
    this.position = null;
    this.lastServerPositionAt = null;
    this.positionFeedback.reset();
    this.serverTick = null;
    this.serverTickObservedAt = null;
    this.movementAuthority = null;
    this.movementAuthoritySource = 'unknown';
    this.spawned = false;
    this.movementPresence = { state: 'idle', reason: 'dimension_changed', attempts: 0, lastAttemptAt: null };
    this.lastMovementStartAttemptAt = -Infinity;
    this.respawnRecovery.state = 'alive';
    this.respawnRecovery.attempts = 0;
    this.respawnRecovery.lastActionAt = 0;
    this.respawnRecovery.position = null;
    this.respawnRecovery.error = null;
    this.spawnTrace = { respawnSeen: 0, respawnAcknowledged: 0,
      loadingCompleted: false, loadingPacketsSent: 0, handshakeErrors: 0 };
    this.receivedChunks.clear();
    this.subchunkRequestKeys.clear();
    this.subchunkPollingModes.clear();
    this.subchunkRequestsSent = 0;
    this.subchunksRequested = 0;
    this.subchunkRequestErrors = 0;
    this.subchunkResponsePackets = 0;
    this.subchunkResponseEntries = 0;
    this.subchunkResponseSuccesses = 0;
    this.subchunkResponseAllAir = 0;
    this.subchunkResponseFailures = 0;
    this.subchunkLastResponse = null;
    this.players.clear();
    if (typeof this.movement?.resetSession === 'function') this.movement.resetSession();
    else this.movement?.stop();
    this.layerOne?.reset();
    this.layerTwo?.dimensionChanged();
    this.layerThree?.dimensionChanged();
    this.layerFour?.dimensionChanged();
    this.layerFive?.dimensionChanged();
    this.layerSix?.dimensionChanged();
    this.layerSeven?.reset();
    this.addonNavigation?.reset();
    this.automaticMode?.stop('dimension_changed');
    this.autonomy?.stop('dimension_changed');
    this.blockBreaker?.abort('dimension_changed');
    this.playerNames.clear();
    this.respawnRecovery.state = 'alive';
    this.respawnRecovery.error = null;
    this.lifeSenses?.reset(this.dimension);
    this.intelligence?.reset(this.dimension);
  }
  updateAddonNavigation() {
    if (!this.addonNavigation) return null;
    const preview = this.layerTwo?.preview(this.gameplayWorld());
    let route = null;
    if (preview?.status === 'route_unverified' && preview.nextPoint) {
      if(this.terrain && this.routePlanner && this.position && this.dimension!=null) {
        try { route=this.routePlanner(this.terrain,this.dimension,
          this.position,preview.nextPoint); } catch { route=null; }
      }
      if(route?.status==='route_found' && route.waypoint)
        this.addonNavigation.request('follow', 'walk', route.waypoint, 1000);
      else this.addonNavigation.release('follow');
    } else {
      this.addonNavigation.release('follow');
    }
    this.navigationRoute=route;
    this.lastAddonNavigationSnapshot = this.addonNavigation.update({
      position: this.position,
      dimension: this.dimension,
      observedAt: this.lastServerPositionAt ?? -1,
      collisionVerified: route?.status==='route_found',
      safetyHold: this.layerFour?.critical === true ||
        this.layerOne?.snapshot()?.safetyHold === true
    });
    return this.lastAddonNavigationSnapshot;
  }
  intelligenceTick() {
    if (!this.intelligence) return null;
    // Release stale Nemotron ownership when its bounded gameplay run ends.
    if (this.nemotronStartedAgent && this.gameplayAgent?.snapshot?.()?.active !== true)
      this.nemotronStartedAgent = false;
    if (this.nemotronStartedMission) {
      const active = this.missionCoordinator?.snapshot?.()?.active ?? null;
      if (!active || active.missionId !== this.nemotronStartedMission.missionId ||
          active.generation !== this.nemotronStartedMission.generation)
        this.nemotronStartedMission = null;
    }
    const life=this.lifeSenses?.snapshot({
      position:this.position,dimension:this.dimension,spawned:this.spawned,
      closed:this.closed,respawnState:this.respawnRecovery.state,terrain:this.terrain
    })??null;
    const age=this.lastServerPositionAt==null?null:Math.max(0,this.clock()-this.lastServerPositionAt);
    const outcome=this.autonomy?.snapshot?.();
    // The planner may record results, but it never claims that queued input
    // means movement succeeded. Only verified host feedback counts.
    if(!this._lastIntelligenceVerified) this._lastIntelligenceVerified=0;
    const verified=Number.isInteger(outcome?.serverVerifiedSteps)?outcome.serverVerifiedSteps:0;
    if(verified<this._lastIntelligenceVerified)this._lastIntelligenceVerified=0;
    if(verified>this._lastIntelligenceVerified)
      for(let i=this._lastIntelligenceVerified;i<Math.min(verified,this._lastIntelligenceVerified+20);i++)
        this.intelligence.noteOutcome('verified');
    this._lastIntelligenceVerified=verified;
    const result=this.intelligence.decide({
      life,position:this.position,dimension:this.dimension,spawned:this.spawned,
      respawnState:this.respawnRecovery.state,positionAgeMs:age,
      positionUsable:this.positionUsable(),
      idlePositionAnchor:this.isIdlePositionAnchor(),
      terrainReady:(this.terrain?.snapshot()?.decodedSections??0)>0,
      safetyHold:this.gameplayWorld().safetyHold
    });
    if(this.intelligence.shouldEmergencyStop()){
      // A threat or critical health immediately stops *ongoing* unsafe movement;
      // no autonomous retreat/combat is attempted without verified terrain.
      if(this.autonomy?.snapshot?.()?.active) this.autonomy.stop('intelligence_safety_stop');
      this.movement?.stop?.('intelligence_safety_stop',{silent:true});
    }
    this.lastIntelligenceDecision = result;
    try {
      this.nemotronPlanner?.consider(this.nemotronObservation(life));
    } catch {
      this.nemotronPlanner?.setExecution?.({ status: 'unavailable', reason: 'nemotron_observation_failed' });
    }
    return result;
  }
  nemotronObservation(life = null) {
    const world = this.gameplayWorld();
    const position = finitePosition(this.position) ? {
      x: Math.floor(this.position.x / 8) * 8,
      y: Math.floor(this.position.y / 8) * 8,
      z: Math.floor(this.position.z / 8) * 8
    } : null;
    const entities = Array.isArray(life?.nearbyEntities) ? life.nearbyEntities : [];
    const nearestHostile = entities.filter(entity => entity?.hostile === true &&
      Number.isFinite(entity.distance) && entity.distance >= 0)
      .reduce((minimum, entity) => minimum === null ? entity.distance : Math.min(minimum, entity.distance), null);
    const terrain = life?.localTerrain ?? {};
    const agent = this.gameplayAgent?.snapshot?.() ?? {};
    const follow = this.layerTwo?.preview?.(world) ?? {};
    const gather = this.layerThree?.preview?.(world) ?? {};
    const resourceState = this.layerThree?.snapshot?.(world) ?? {};
    const survival = this.layerFour?.snapshot?.() ?? {};
    const runtimeSnapshot = this.runtimeExtensions?.snapshot?.() ?? {};
    const awareness = runtimeSnapshot.worldAwareness ?? {};
    const awarenessLayer = id => {
      const layer = awareness.layers?.[id] ?? {};
      return {
        status: String(layer.status ?? 'unknown').slice(0, 16),
        radius: Number.isFinite(layer.radius) ? Math.max(0, Math.min(64, layer.radius)) : null,
        coverage: Number.isFinite(layer.coverage) ? Math.max(0, Math.min(1, layer.coverage)) : null,
        walkable: Number.isFinite(layer.walkable) ? Math.max(0, Math.min(4096, layer.walkable)) : null,
        blocked: Number.isFinite(layer.blocked) ? Math.max(0, Math.min(4096, layer.blocked)) : null,
        hazard: Number.isFinite(layer.hazard) ? Math.max(0, Math.min(4096, layer.hazard)) : null,
        unknown: Number.isFinite(layer.unknown) ? Math.max(0, Math.min(4096, layer.unknown)) : null,
        hostiles: Number.isFinite(layer.entities?.hostiles) ? Math.max(0, Math.min(32, layer.entities.hostiles)) : 0,
        players: Number.isFinite(layer.entities?.players) ? Math.max(0, Math.min(32, layer.entities.players)) : 0
      };
    };
    const learning = learningEngineFor(this);
    const learnedTasks = learning?.learned instanceof Map
      ? Array.from(learning.learned.keys()).slice(0, 8) : [];
    const recentLearningRuns = Array.isArray(learning?.recentRuns)
      ? learning.recentRuns.slice(-4).map(run => ({
          taskId: String(run?.taskId ?? '').slice(0, 48),
          goal: String(run?.goal ?? '').slice(0, 24),
          outcome: ['verified', 'failed', 'interrupted'].includes(run?.outcome) ? run.outcome : 'unknown',
          verifiedSteps: Number.isInteger(run?.verifiedSteps) ? Math.max(0, Math.min(100000, run.verifiedSteps)) : 0
        })).filter(run => run.taskId) : [];
    const inventory = this.inventoryLedger?.snapshot?.()?.player;
    const inventoryItems = Array.isArray(inventory?.items) ? inventory.items.slice(0, 24)
      .map(item => ({ name: String(item?.name ?? item?.itemName ?? '').slice(0, 80),
        count: Number.isInteger(item?.count) ? Math.max(0, Math.min(999, item.count)) : 0 }))
      .filter(item => item.name && item.count > 0) : [];
    const age = this.lastServerPositionAt == null ? null : Math.max(0, this.clock() - this.lastServerPositionAt);
    return {
      game: 'Minecraft Bedrock', spawned: this.spawned === true,
      visualPerception: {
        status: String(runtimeSnapshot.visualPerception?.status ?? 'unavailable').slice(0, 24),
        frameAgeMs: Number.isFinite(runtimeSnapshot.visualPerception?.frameAgeMs)
          ? Math.max(0, Math.min(10000, runtimeSnapshot.visualPerception.frameAgeMs)) : null,
        detections: Array.isArray(runtimeSnapshot.visualPerception?.detections)
          ? runtimeSnapshot.visualPerception.detections.slice(0, 8).map(item => ({
              label: String(item.label ?? 'unknown').slice(0, 48),
              confidence: Number.isFinite(item.score) ? Math.max(0, Math.min(1, item.score)) : 0,
              serverCorroborated: item.serverCorroborated === true,
              distance: Number.isFinite(item.serverDistance) ? Math.max(0, Math.min(256, item.serverDistance)) : null,
              relativeScreenDegrees: Number.isFinite(item.relativeScreenDegrees)
                ? Math.max(-90, Math.min(90, item.relativeScreenDegrees)) : null,
              screenCenter: item.box && Number.isFinite(item.box.left) && Number.isFinite(item.box.right) &&
                Number.isFinite(item.box.top) && Number.isFinite(item.box.bottom)
                ? {
                    x: Math.max(0, Math.min(1, (item.box.left + item.box.right) / 2)),
                    y: Math.max(0, Math.min(1, (item.box.top + item.box.bottom) / 2))
                  } : null,
              worldPosition: item.serverCorroborated === true &&
                Number.isFinite(item.worldPosition?.x) && Number.isFinite(item.worldPosition?.y) &&
                Number.isFinite(item.worldPosition?.z)
                ? { x: item.worldPosition.x, y: item.worldPosition.y, z: item.worldPosition.z } : null
            })) : [],
        fastDecision: String(runtimeSnapshot.visualPerception?.lastDecision?.action ?? 'none').slice(0, 32)
      },
      dimension: this.dimension, position,
      positionFresh: this.positionUsable() && age !== null && age <= 7000,
      positionAgeMs: age,
      health: Number.isFinite(life?.health) ? life.health : null,
      hunger: Number.isFinite(life?.hunger) ? life.hunger : null,
      air: Number.isFinite(life?.air) ? life.air : null,
      hostileCount: entities.filter(entity => entity?.hostile === true).length,
      nearbyDropCount: Array.isArray(resourceState.nearbyItemNames) ? resourceState.nearbyItemNames.length : 0,
      perception: {
        state: String(life?.state ?? 'unknown').slice(0, 32),
        reason: String(life?.reason ?? 'observation_unavailable').slice(0, 64),
        closestHostileDistance: nearestHostile,
        worldAwareness: {
          status: String(awareness.status ?? 'unavailable').slice(0, 16),
          fresh: awareness.freshness?.fresh === true,
          ageMs: Number.isFinite(awareness.freshness?.ageMs)
            ? Math.max(0, Math.min(600000, awareness.freshness.ageMs)) : null,
          counts: {
            players: Math.max(0, Math.min(32, awareness.counts?.players ?? 0)),
            hostiles: Math.max(0, Math.min(32, awareness.counts?.hostiles ?? 0)),
            passive: Math.max(0, Math.min(32, awareness.counts?.passive ?? 0)),
            drops: Math.max(0, Math.min(32, awareness.counts?.drops ?? 0))
          },
          terrain: {
            status: String(awareness.terrain?.status ?? 'unknown').slice(0, 16),
            walkable: Math.max(0, Math.min(289, awareness.terrain?.walkable ?? 0)),
            blocked: Math.max(0, Math.min(289, awareness.terrain?.blocked ?? 0)),
            hazard: Math.max(0, Math.min(289, awareness.terrain?.hazard ?? 0)),
            unknown: Math.max(0, Math.min(289, awareness.terrain?.unknown ?? 0))
          },
          layers: {
            primary: awarenessLayer('primary'),
            secondary: awarenessLayer('secondary'),
            tertiary: awarenessLayer('tertiary')
          }
        }
      },
      localTerrain: {
        status: String(terrain.status ?? 'unknown').slice(0, 16),
        walkable: Number.isFinite(terrain.walkable) ? terrain.walkable : null,
        hazard: Number.isFinite(terrain.hazard) ? terrain.hazard : null,
        blocked: Number.isFinite(terrain.blocked) ? terrain.blocked : null,
        unknown: Number.isFinite(terrain.unknown) ? terrain.unknown : null
      },
      terrainReady: (this.terrain?.snapshot?.()?.decodedSections ?? 0) > 0,
      safetyHold: world.safetyHold === true,
      survivalLevel: typeof survival.level === 'string' ? survival.level : 'unknown',
      selectedFollow: follow.goal === 'follow',
      homeKnown: follow.goal === 'return' || follow.homeKnown === true,
      selectedGather: typeof gather.itemName === 'string' && gather.itemName.length > 0,
      selectedGatherItem: typeof gather.itemName === 'string' ? gather.itemName.slice(0, 80) : null,
      inventoryKnown: inventory?.known === true && inventory?.fresh === true,
      inventory: inventoryItems,
      skillMemory: {
        learnedTasks: learnedTasks.filter(id => /^[a-z][a-z0-9_]{2,47}$/.test(id)),
        learnedTaskCount: learning?.learned instanceof Map ? learning.learned.size : 0,
        totalServerVerifiedSteps: Number.isInteger(learning?.totalVerifiedSteps)
          ? Math.max(0, Math.min(10000000, learning.totalVerifiedSteps)) : 0,
        recentRuns: recentLearningRuns
      },
      agent: { active: agent.active === true, goal: String(agent.goal ?? 'none').slice(0, 24),
        phase: String(agent.phase ?? 'idle').slice(0, 24), reason: String(agent.reason ?? '').slice(0, 80),
        verifiedSteps: Number.isInteger(agent.serverVerifiedSteps) ? agent.serverVerifiedSteps : 0 },
      taskStatus: String(survival.taskStatus ?? 'none').slice(0, 32),
      mission: (() => {
        const state = this.missionCoordinator?.snapshot?.() ?? {};
        const active = state.active ?? {};
        const last = state.last ?? {};
        return {
          active: !!state.active,
          missionId: String(active.missionId ?? last.missionId ?? 'none').slice(0, 32),
          owner: String(active.owner ?? last.owner ?? 'none').slice(0, 24),
          status: String(last.status ?? 'idle').slice(0, 24),
          reason: String(last.reason ?? 'no_active_mission').slice(0, 96),
          verifiedSteps: Number.isInteger(last.verifiedSteps)
            ? Math.max(0, Math.min(100000, last.verifiedSteps)) : 0,
          serverVerified: last.serverVerified === true
        };
      })()
    };
  }
  async applyNemotronDecision(plan) {
    const blocked = reason => ({ status: 'blocked', reason });
    if (this.closed || !this.spawned) return blocked('world_not_ready');
    if (!this.nemotronPlanner?.snapshot?.().enabled) return blocked('nemotron_disabled');
    const movement = this.movement?.snapshot?.() ?? {};
    if (this.manualInputState?.active === true || movement.manualOverrideActive === true)
      return blocked('manual_control_has_priority');
    if (this.gameplayWorld().safetyHold || this.respawnRecovery.state !== 'alive')
      return blocked('bedrock_safety_gate_active');
    if (!plan || typeof plan.intent !== 'string') return blocked('invalid_strategic_plan');
    if (plan.confidence < 0.55 && !['pause', 'observe'].includes(plan.intent))
      return { status: 'recommendation_only', reason: 'confidence_below_execution_threshold' };

    const activeMission = this.missionCoordinator?.snapshot?.()?.active ?? null;
    const currentAgent = this.gameplayAgent?.snapshot?.() ?? {};
    if (plan.intent === 'pause') {
      if (this.nemotronStartedMission &&
          activeMission?.missionId === this.nemotronStartedMission.missionId &&
          activeMission?.generation === this.nemotronStartedMission.generation) {
        const stopped = this.missionCoordinator.stop(this, 'nemotron_requested_pause');
        this.nemotronStartedMission = null;
        this.nemotronStartedAgent = false;
        return { status: 'ok', reason: 'nemotron_owned_mission_stopped',
          missionId: stopped.missionId ?? null };
      }
      if (this.nemotronStartedAgent && currentAgent.active && !activeMission) {
        const stopped = this.gameplayAgent.stop('nemotron_requested_pause');
        this.nemotronStartedAgent = false;
        return { status: 'ok', reason: 'legacy_nemotron_owned_agent_stopped',
          detail: stopped?.reason ?? 'stopped' };
      }
      return { status: 'recommendation_only', reason: 'no_nemotron_owned_task_to_stop' };
    }

    const preview = this.layerTwo?.snapshot?.(this.gameplayWorld()) ?? {};
    const startMission = (missionId, args = {}) => {
      if (activeMission) return blocked('another_mission_owns_gameplay');
      if (currentAgent.active) return blocked('gameplay_agent_already_active');
      if (this.autonomy?.snapshot?.()?.active) return blocked('existing_autonomy_task_active');
      const result = this.missionCoordinator?.start?.(this, missionId, {
        confirmed: true, ...args
      }) ?? blocked('mission_coordinator_unavailable');
      if (result.accepted === true || result.status === 'accepted' || result.status === 'running') {
        const startedMission = this.missionCoordinator?.snapshot?.()?.active ?? null;
        this.nemotronStartedMission = {
          missionId,
          generation: Number.isInteger(startedMission?.generation) ? startedMission.generation : null
        };
        this.nemotronStartedAgent = false;
        return {
          status: result.status,
          reason: result.reason ?? 'nemotron_mission_started_waiting_for_server_verification',
          missionId,
          dispatchAccepted: true,
          serverVerified: result.serverVerified === true,
          detail: result.detail ?? null
        };
      }
      return result;
    };

    if (plan.intent === 'observe')
      return { status: 'recommendation_only', reason: 'observation_only_intent' };
    if (plan.intent === 'build_preview') {
      const result = this.missionCoordinator?.preview?.(this, 'builder_shelter_walls') ??
        blocked('mission_coordinator_unavailable');
      return { status: result.status === 'ready' ? 'recommendation_only' : result.status,
        reason: result.reason ?? 'builder_preview_available',
        missionId: 'builder_shelter_walls',
        dispatchAccepted: false, serverVerified: false,
        preview: result };
    }
    if (['craft_preview', 'farm_preview'].includes(plan.intent))
      return { status: 'recommendation_only', reason: 'intent_is_advisory_only' };

    if (plan.intent === 'survive') return startMission('survival_patrol');
    if (plan.intent === 'explore') return startMission('safe_exploration');
    if (plan.intent === 'follow') {
      const selectedTarget = this.layerTwo?.preview?.(this.gameplayWorld()) ?? {};
      const playerName = typeof selectedTarget.targetName === 'string' ? selectedTarget.targetName : '';
      if (selectedTarget.goal !== 'follow' || !playerName ||
          !(this.layerTwo?.knownPlayers?.(this.gameplayWorld()) ?? []).includes(playerName))
        return blocked('follow_target_must_be_selected_and_currently_visible_in_minepilot');
      return startMission('guardian_escort', { playerName });
    }
    if (plan.intent === 'return_home') {
      if (preview.preview?.goal !== 'return')
        return blocked('home_target_must_be_selected_in_minepilot');
      return startMission('return_home');
    }
    if (plan.intent === 'gather') {
      const target = this.layerThree?.preview?.(this.gameplayWorld());
      if (!target?.itemName) return blocked('observed_drop_must_be_selected_in_minepilot');
      return startMission('retrieve_selected_drop');
    }
    return blocked('intent_not_supported_by_bedrock_mission_coordinator');
  }
  nemotronCommand(raw) {
    if (!this.nemotronPlanner) return { status: 'blocked', reason: 'nemotron_runtime_not_configured' };
    if (raw.confirmed !== true) return { status: 'rejected', reason: 'confirmation_required' };
    if (raw.action === 'nemotron_mode') {
      if (raw.enabled === true && !this.spawned) return { status: 'rejected', reason: 'world_not_ready' };
      const result = this.nemotronPlanner.setEnabled(raw.enabled === true);
      if (result.enabled === false) {
        const activeMission = this.missionCoordinator?.snapshot?.()?.active ?? null;
        if (this.nemotronStartedMission &&
            activeMission?.missionId === this.nemotronStartedMission.missionId &&
            activeMission?.generation === this.nemotronStartedMission.generation) {
          this.missionCoordinator.stop(this, 'nemotron_disabled_by_user');
          this.nemotronStartedMission = null;
        } else if (this.nemotronStartedAgent && this.gameplayAgent?.snapshot?.()?.active) {
          this.gameplayAgent.stop('nemotron_disabled_by_user');
        }
        // Disabling Nemotron relinquishes every stale ownership token even
        // when the current mission is a user-owned replacement.
        this.nemotronStartedMission = null;
        this.nemotronStartedAgent = false;
      }
      if (result.enabled === true) this.intelligenceTick();
      return result;
    }
    if (raw.action === 'nemotron_review') {
      if (!this.spawned) return { status: 'rejected', reason: 'world_not_ready' };
      return this.nemotronPlanner.reviewNow(this.nemotronObservation(
        this.lifeSenses?.snapshot?.({ position: this.position, dimension: this.dimension,
          spawned: this.spawned, closed: this.closed, respawnState: this.respawnRecovery.state,
          terrain: this.terrain }) ?? null));
    }
    return { status: 'rejected', reason: 'unsupported_nemotron_command' };
  }
  ensureMovementPresence(force = false) {
    if (this.closed || !this.spawned || !this.movement ||
        typeof this.movement.startPresence !== 'function') return false;
    const before = this.movement.snapshot?.() ?? {};
    if (before.presenceActive === true) {
      this.movementPresence = { ...this.movementPresence, state: 'active',
        reason: 'movement_queue_running' };
      return true;
    }
    if (![1, 2].includes(this.movementAuthority)) {
      this.movementPresence = { ...this.movementPresence, state: 'waiting',
        reason: 'movement_authority_unavailable' };
      return false;
    }
    const now = this.clock();
    if (!force && now - this.lastMovementStartAttemptAt < 500) return false;
    this.lastMovementStartAttemptAt = now;
    const attempts = this.movementPresence.attempts + 1;
    let started = false;
    try { started = this.movement.startPresence(this) === true; } catch {}
    const after = this.movement.snapshot?.() ?? {};
    this.movementPresence = {
      state: started || after.presenceActive === true ? 'active' : 'waiting',
      reason: started || after.presenceActive === true ? 'movement_queue_running' :
        (typeof after.lastError === 'string' ? after.lastError : 'terrain_or_physics_not_ready'),
      attempts, lastAttemptAt: now
    };
    return this.movementPresence.state === 'active';
  }

  tickControlPlane() {
    if (this.closed) return;
    try {
      // The gameplay agent owns its own cadence while active; otherwise keep
      // safety observations fresh from the bridge's 100 ms control loop.
      this.checkTerrainReadiness();
      this.ensureMovementPresence(false);
      // Feed the same authenticated session into recovery and stuck detection.
      // Extension failures are isolated and must never interrupt Bedrock control.
      let watchdogRecovered = false;
      try {
        const observation = this.runtimeExtensions?.observeBridge?.(this);
        if (observation?.stuckRecovery?.stuck === true)
          watchdogRecovered = this.handleMovementWatchdog(observation.stuckRecovery);
      } catch { this.runtimeExtensions?.recordSystem?.('bridge_observation_error', { source: 'control_plane' }); }
      if (!this.gameplayAgent?.snapshot?.()?.active) this.intelligenceTick();
      this.missionCoordinator?.tick?.(this);
      if (this.addonNavigation) this.updateAddonNavigation();
      this.controlTickStatus = watchdogRecovered
        ? { state: 'degraded', reason: 'movement_watchdog_stopped_and_replanning' }
        : { state: 'healthy', reason: 'control_tick_ok' };
    } catch {
      this.controlTickStatus = { state: 'error', reason: 'control_tick_failed' };
    }
  }
  handleMovementWatchdog(assessment = {}) {
    if (this.closed || assessment.stuck !== true) return false;
    const reason = 'movement_watchdog_stall';
    const agent = this.gameplayAgent;
    const agentActive = agent?.snapshot?.()?.active === true;
    const movementSnapshot = this.movement?.snapshot?.() ?? {};
    // active also covers short autonomous verified-step pulses. Only the
    // explicit manual override flag means a human currently owns the controls.
    const manualOwnsMovement = movementSnapshot.manualOverrideActive === true;
    let outcome = 'manual_controls_released';
    if (manualOwnsMovement) {
      this.movement?.releaseManual?.();
      this.movement?.stop?.(reason);
      if (agentActive) {
        try { agent.pauseForIntelligence?.('manual_override_preempted'); }
        catch { outcome = 'manual_controls_released_agent_pause_failed'; }
      }
    } else if (agentActive && typeof agent.noteFailure === 'function') {
      // noteFailure blocks the failed waypoint, releases the gameplay lease,
      // and either safely replans or stops if movement remains unconfirmed.
      try {
        agent.noteFailure(reason);
        outcome = 'agent_failed_waypoint_and_replanning';
      } catch {
        this.movement?.releaseManual?.();
        this.movement?.stop?.(reason);
        outcome = 'agent_recovery_failed_controls_released';
      }
    } else {
      this.movement?.releaseManual?.();
      this.movement?.stop?.(reason);
    }
    try { this.runtimeExtensions?.markMovementRecovery?.(); } catch {}
    try { this.requestMovementTerrainRecovery(); } catch {}
    try { this.runtimeExtensions?.recordSystem?.('movement_watchdog', { outcome, reason }); } catch {}
    return true;
  }
  checkTerrainReadiness() {
    if (this.closed || !this.terrainCheck) return null;
    const movementCapability = this.movement?.capability?.(this) ?? 'unavailable';
    const movementSnapshot = this.movement?.snapshot?.() ?? null;
    return this.terrainCheck.check({
      now: this.clock(), spawned: this.spawned, position: this.position,
      dimension: this.dimension, movementCapability, movementSnapshot,
      terrainSnapshot: this.terrain?.snapshot?.() ?? null,
      requestSubchunks: packet => this.requestLocalSubchunks(packet)
    });
  }

  requestMovementTerrainRecovery() {
    if (this.closed || !this.terrainCheck) return 0;
    const result = this.checkTerrainReadiness();
    return result?.columnsRequested ?? 0;
  }

  confirmPendingManualMovement(position, observedAt = this.clock()) {
    const pending = this.pendingManualMovement;
    if (!pending || !finitePosition(position) || !Number.isFinite(observedAt) ||
        observedAt <= pending.dispatchedAt || !finitePosition(pending.startPosition)) return false;
    const displacement = Math.hypot(position.x - pending.startPosition.x,
      position.y - pending.startPosition.y, position.z - pending.startPosition.z);
    if (displacement <= 0.02) return false;
    this.pendingManualMovement = null;
    const actionTiming = this.actionTimeManager.complete(pending.requestId, {
      status: 'ok', serverConfirmed: true, serverAckAt: observedAt, completedAt: observedAt
    });
    try { this.runtimeExtensions?.completeAction?.({ requestId: pending.requestId,
      status: 'ok', serverAcknowledged: true, postconditionVerified: true,
      serverAckAt: observedAt, postconditionVerifiedAt: observedAt, completedAt: observedAt }); } catch {}
    const receipt = this.lastReceipt?.requestId === pending.requestId ? this.lastReceipt : null;
    if (receipt) {
      const movement = this.movement?.snapshot?.() ?? null;
      const updated = { ...receipt, status: 'ok', reason: 'authoritative_movement_observed',
        executionStage: 'server_confirmed', serverConfirmation: 'authoritative_position_changed',
        authoritativePosition: safePoint(position), movementTelemetry: movement,
        diagnostics: { ...(receipt.diagnostics ?? {}), serverAckAt: observedAt,
          postconditionVerifiedAt: observedAt, serverConfirmed: true,
          serverAcknowledged: true, postconditionVerified: true },
        ...(actionTiming ? { actionTiming } : {}) };
      this.lastReceipt = updated;
      if (this.manualInputState && this.lastManualInputRequestId === pending.requestId) {
        this.manualInputState = { active: false, status: 'confirmed',
          reason: 'authoritative_movement_observed', expiresAt: null };
      }
      if (this.receiptPath) { try { atomicJson(this.receiptPath, updated); } catch {} }
    } else if (this.lastManualInputRequestId === pending.requestId) {
      this.manualInputState = { active: false, status: 'confirmed',
        reason: 'authoritative_movement_observed', expiresAt: null };
    }
    return true;
  }

  expirePendingManualMovement(now = this.clock()) {
    const pending = this.pendingManualMovement;
    if (!pending || !Number.isFinite(now) || now - pending.dispatchedAt < 5000) return false;
    this.pendingManualMovement = null;
    const actionTiming = this.actionTimeManager.complete(pending.requestId, {
      status: 'unconfirmed', serverConfirmed: false, completedAt: now
    });
    const receipt = this.lastReceipt?.requestId === pending.requestId ? this.lastReceipt : null;
    if (receipt) {
      const updated = { ...receipt, status: 'unconfirmed',
        reason: 'no_authoritative_position_change_observed',
        executionStage: 'unconfirmed', serverConfirmation: 'not_observed_within_timeout',
        movementTelemetry: this.movement?.snapshot?.() ?? null,
        diagnostics: { ...(receipt.diagnostics ?? {}), serverAckAt: null,
          postconditionVerifiedAt: null, serverConfirmed: false,
          serverAcknowledged: false, postconditionVerified: false },
        ...(actionTiming ? { actionTiming } : {}) };
      this.lastReceipt = updated;
      if (this.manualInputState && this.lastManualInputRequestId === pending.requestId) {
        this.manualInputState = { active: false, status: 'unconfirmed',
          reason: 'no_authoritative_position_change_observed', expiresAt: null };
      }
      if (this.receiptPath) { try { atomicJson(this.receiptPath, updated); } catch {} }
    } else if (this.lastManualInputRequestId === pending.requestId) {
      this.manualInputState = { active: false, status: 'unconfirmed',
        reason: 'no_authoritative_position_change_observed', expiresAt: null };
    }
    return true;
  }

  snapshot() {
    const now = this.clock();
    const age = this.lastServerPositionAt == null ? null : Math.max(0, now - this.lastServerPositionAt);
    const movementCapability = this.movement?.capability?.(this) ?? 'unavailable';
    const movementSystem = this.movement?.snapshot?.() ?? null;
    const terrainCheck = this.checkTerrainReadiness();
    const odysseyWorkflow = snapshotBedrockOdysseyDependencyWorkflow(this);
    const awareness = this.runtimeExtensions?.snapshot?.()?.worldAwareness ?? {};
    const awarenessLayer = id => {
      const layer = awareness.layers?.[id] ?? {};
      const counts = layer.entities ?? {};
      return {
        status: String(layer.status ?? 'unknown').slice(0, 16),
        radius: Number.isFinite(layer.radius) ? Math.max(0, Math.min(64, layer.radius)) : null,
        coverage: Number.isFinite(layer.coverage) ? Math.max(0, Math.min(1, layer.coverage)) : null,
        walkable: Number.isFinite(layer.walkable) ? Math.max(0, Math.min(4096, layer.walkable)) : null,
        blocked: Number.isFinite(layer.blocked) ? Math.max(0, Math.min(4096, layer.blocked)) : null,
        hazard: Number.isFinite(layer.hazard) ? Math.max(0, Math.min(4096, layer.hazard)) : null,
        unknown: Number.isFinite(layer.unknown) ? Math.max(0, Math.min(4096, layer.unknown)) : null,
        hostiles: Number.isFinite(counts.hostiles) ? Math.max(0, Math.min(32, counts.hostiles)) : 0,
        players: Number.isFinite(counts.players) ? Math.max(0, Math.min(32, counts.players)) : 0
      };
    };
    const worldAwareness = {
      status: String(awareness.status ?? 'unavailable').slice(0, 16),
      fresh: awareness.freshness?.fresh === true,
      ageMs: Number.isFinite(awareness.freshness?.ageMs)
        ? Math.max(0, Math.min(600000, awareness.freshness.ageMs)) : null,
      counts: {
        players: Number.isFinite(awareness.counts?.players) ? Math.max(0, Math.min(32, awareness.counts.players)) : 0,
        hostiles: Number.isFinite(awareness.counts?.hostiles) ? Math.max(0, Math.min(32, awareness.counts.hostiles)) : 0,
        passive: Number.isFinite(awareness.counts?.passive) ? Math.max(0, Math.min(32, awareness.counts.passive)) : 0,
        drops: Number.isFinite(awareness.counts?.drops) ? Math.max(0, Math.min(32, awareness.counts.drops)) : 0
      },
      layers: {
        primary: awarenessLayer('primary'),
        secondary: awarenessLayer('secondary'),
        tertiary: awarenessLayer('tertiary')
      }
    };
    return {
      actionTiming: this.actionTimeManager.snapshot(),
      commandTelemetry: { ...this.commandTelemetry, byAction: { ...this.commandTelemetry.byAction },
        events: this.commandTelemetry.events.map(event => ({ ...event })),
        last: this.commandTelemetry.last ? { ...this.commandTelemetry.last } : null },
      packetTelemetry: { ...this.packetTelemetry, byType: { ...this.packetTelemetry.byType },
        sentByType: { ...this.packetTelemetry.sentByType },
        events: this.packetTelemetry.events.map(event => ({ ...event,
          summary: event.summary ? { ...event.summary } : undefined })),
        lastSummary: this.packetTelemetry.lastSummary ? { ...this.packetTelemetry.lastSummary } : null,
        lastSentSummary: this.packetTelemetry.lastSentSummary ? { ...this.packetTelemetry.lastSentSummary } : null,
        lastError: this.packetTelemetry.lastError ? { ...this.packetTelemetry.lastError } : null },
      visualPerception: this.runtimeExtensions?.visualSnapshot?.() ?? { status: 'unavailable' },
      visualDecision: { ...this.lastVisualDecision },
      state: this.closed ? 'closed' : this.spawned && this.self && this.position && this.receivedChunks.size
        ? 'observing' : 'awaiting_world',
      position: this.position ? { ...this.position } : null,
      dimension: this.dimension,
      visiblePlayers: this.players.size,
      loadedChunkHeaders: this.receivedChunks.size,
      subchunkRequestsSent: this.subchunkRequestsSent,
      subchunksRequested: this.subchunksRequested,
      subchunkRequestErrors: this.subchunkRequestErrors,
      subchunkPollingChunks: this.subchunkPollingModes.size,
      pendingSubchunkRequests: this.subchunkRequestKeys.size,
      subchunkResponsePackets: this.subchunkResponsePackets,
      subchunkResponseEntries: this.subchunkResponseEntries,
      subchunkResponseSuccesses: this.subchunkResponseSuccesses,
      subchunkResponseAllAir: this.subchunkResponseAllAir,
      subchunkResponseFailures: this.subchunkResponseFailures,
      subchunkLastResponse: this.subchunkLastResponse ? { ...this.subchunkLastResponse } : null,
      blockNetworkIdsAreHashes: this.blockNetworkIdsAreHashes,
      serverCustomBlockPropertiesCount: this.serverCustomBlockPropertiesCount,
      commandPermission: { enabled: this.commandsEnabled, level: this.permissionLevel },
      blockPlacement: this.pendingBlockPlacement ? {
        state: 'awaiting_server_confirmation', position: { ...this.pendingBlockPlacement.position },
        blockId: this.pendingBlockPlacement.blockId,
        serverAcknowledged: this.pendingBlockPlacement.acknowledged,
        serverObserved: this.pendingBlockPlacement.observed
      } : this.lastBlockPlacement ? { ...this.lastBlockPlacement,
        position: { ...this.lastBlockPlacement.position } } : { state: 'idle' },
      // A chunk header does NOT prove decoded, navigable block/voxel data.
      blocksDecoded: (this.terrain?.snapshot().decodedSections ?? 0)>0,
      ...(this.terrain ? { terrain: this.terrain.snapshot() } : {}),
      perception: { worldAwareness },
      ...(terrainCheck ? { terrainCheck } : {}),
      craftingRecipes: this.recipeCatalog?.snapshot?.(64) ?? null,
      craftingTableSetup: this.craftingTableSetupSnapshot(),
      crafting: this.pendingCraft ? { state: 'awaiting_server_confirmation', recipeId: this.pendingCraft.recipe?.id ?? null,
        resultItem: this.pendingCraft.resultItem, timesCrafted: this.pendingCraft.timesCrafted,
        requestId: this.pendingCraft.requestId } : this.lastCraft ? { ...this.lastCraft } : { state: 'idle' },
      odysseyWorkflow: { ...odysseyWorkflow, verified: odysseyWorkflow.status === 'completed' },
      odysseyExecution: summarizeBedrockOdysseyDependencyEngine(),
      resourceGathering: this.pendingResourceGather ? {
        state: 'awaiting_server_confirmation', status: 'awaiting_server_confirmation',
        resource: this.pendingResourceGather.resource,
        blockName: this.pendingResourceGather.blockName, position: { ...this.pendingResourceGather.position },
        blockChanged: this.pendingResourceGather.blockChanged
      } : this.lastResourceGather ? { ...this.lastResourceGather } : { state: 'idle' },
      ...(this.navigationRoute ? { navigationRoute: this.navigationRoute } : {}),
      ...(this.autonomy ? { autonomy: this.autonomy.snapshot() } : {}),
      ...(this.gameplayAgent ? { gameplayAgent: this.gameplayAgent.snapshot() } : {}),
      automaticMode: this.automaticMode?.snapshot?.() ?? { enabled: false, phase: 'unavailable', reason: 'automatic_mode_unavailable' },
      ...(this.blockBreaker ? { blockBreak: this.blockBreaker.snapshot() } : {}),
      firstPerson: buildFirstPersonScene(this),
      controlRuntime: { ...this.controlTickStatus },
      learningRuntime: { ...this.learningTickStatus },
      skillCoordinator: this.skillCoordinator?.snapshot?.() ?? null,
      gameplaySkills: gameplaySkillManifest(this),
      ...(this.intelligence ? { intelligence: this.lastIntelligenceDecision ?? this.intelligence.snapshot() } : {}),
      ...(this.nemotronPlanner ? { nemotron: this.nemotronPlanner.snapshot() } : { nemotron: { enabled: false, configured: false, state: 'unavailable', reason: 'nemotron_runtime_not_configured' } }),
      mission: this.missionCoordinator?.snapshot?.() ?? { active: null, last: { status: 'unavailable', reason: 'mission_coordinator_unavailable' } },
      ...(this.lifeSenses ? { life: this.lifeSenses.snapshot({
        position:this.position,dimension:this.dimension,spawned:this.spawned,
        closed:this.closed,respawnState:this.respawnRecovery.state,
        terrain:this.terrain
      }) } : {}),
      serverPositionAgeMs: age,
      positionFeedback: this.positionFeedback.snapshot(),
      correctionCount: this.corrections,
      movementAuthority: this.movementAuthority,
      movementAuthoritySource: this.movementAuthoritySource,
      serverGameMode: this.playerGameMode === 'fallback' ? this.worldGameMode : this.playerGameMode,
      playerGameMode: this.playerGameMode,
      worldGameMode: this.worldGameMode,
      difficulty: this.difficulty,
      itemStackNetManager: this.itemStackNetManager,
      stackRequests: this.stackRequests.snapshot(),
      gameplayTransactions: this.gameplayTransactions?.snapshot?.() ?? {
        version: 'minepilot.bedrock-gameplay-transactions.v1', pending: null,
        last: { status: 'unavailable', reason: 'gameplay_transaction_executor_unavailable' }
      },
      containerSessions: this.containerSessions?.snapshot?.() ?? {
        version: 'minepilot.bedrock-container-sessions.v1', dimension: this.dimension,
        open: [], openCount: 0, last: { status: 'unavailable' }
      },
      containerOpenExecutor: this.containerOpenExecutor?.snapshot?.() ?? {
        version: 'minepilot.bedrock-container-open.v1', pending: null,
        last: { status: 'unavailable', reason: 'container_open_executor_unavailable' }
      },
      survivalPlacement: this.survivalPlacement?.snapshot?.() ?? {
        version: 'minepilot.bedrock-survival-placement.v1', pending: null,
        last: { status: 'unavailable', reason: 'survival_placement_executor_unavailable' }
      },
      inventory: this.inventoryLedger?.snapshot() ?? { version: 'minepilot.bedrock-inventory.v1',
        revision: 0, generation: 0, windows: [], player: { known: false, fresh: false,
          reason: 'inventory_ledger_unavailable', observedAt: null, slotCount: 0, occupied: 0, items: [] } },
      hotbarSelection: this.hotbarSelectionSnapshot(),
      inventoryTransactionMode: this.itemStackNetManager === true ? 'server_authoritative'
        : this.itemStackNetManager === false ? 'legacy' : 'unknown',
      spawnHandshake: { ...this.spawnTrace, lastRespawnState: this.lastRespawnState },
      respawnRecovery: { ...this.respawnRecovery,
        resumeTask: this.respawnRecovery.resumeTask ? { ...this.respawnRecovery.resumeTask } : null },
      movementPresence: { ...this.movementPresence },
      movement: movementCapability,
      ...(movementSystem ? { movementSystem } : {}),
      ...(this.layerOne ? { layerOne: this.layerOne.snapshot() } : {}),
      ...(this.layerTwo ? { layerTwo: this.layerTwo.snapshot(this.gameplayWorld()) } : {}),
      ...(this.layerThree ? { layerThree: this.layerThree.snapshot(this.gameplayWorld()) } : {}),
      ...(this.layerFour ? { layerFour: this.layerFour.snapshot() } : {}),
      ...(this.layerFive ? { layerFive: this.layerFive.snapshot(this.gameplayWorld()) } : {}),
      ...(this.layerSix ? { layerSix: this.layerSix.snapshot(this.gameplayWorld()) } : {}),
      ...(this.layerSeven ? { layerSeven: this.layerSeven.snapshot(this.advisorWorld()) } : {}),
      ...(this.layerEight ? { layerEight: this.layerEight.assess(this.readinessInput()) } : {}),
      ...(this.addonNavigation ? { addonNavigation: this.lastAddonNavigationSnapshot ?? this.addonNavigation.snapshot?.() ?? null } : {}),
      runtimeExtensions: this.runtimeExtensions?.snapshot?.() ?? { enabled: false },
      manualInput: { ...this.manualInputState },
      ...(this.lastReceipt ? { lastCommand: { ...this.lastReceipt } } : {})
    };
  }
  execute(raw) {
    const startedAt = this.clock();
    const requestedAction = typeof raw?.action === 'string' ? raw.action : '';
    const action = COMMAND_ACTIONS.has(requestedAction) ? requestedAction : 'invalid';
    const telemetry = this.commandTelemetry;
    telemetry.received++;
    telemetry.byAction[action] = Math.min(1000000000, (telemetry.byAction[action] ?? 0) + 1);
    let result;
    try {
      result = this.executeCommand(raw);
    } catch (error) {
      telemetry.last = {
        action, status: 'failed', reason: 'command_exception',
        errorName: ['TypeError','RangeError','SyntaxError','AbortError'].includes(error?.name)
          ? error.name : 'Error',
        durationMs: Math.max(0, this.clock() - startedAt), at: this.clock()
      };
      telemetry.events.push({ ...telemetry.last });
      if (telemetry.events.length > 64) telemetry.events.shift();
      throw error;
    }
    telemetry.last = {
      action,
      status: typeof result?.status === 'string' ? result.status : 'unknown',
      reason: typeof result?.reason === 'string' ? result.reason.slice(0, 96) : null,
      durationMs: Math.max(0, this.clock() - startedAt),
      at: this.clock()
    };
    telemetry.events.push({ ...telemetry.last });
    if (telemetry.events.length > 64) telemetry.events.shift();
    return result;
  }
  executeCommand(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
      raw.version !== 'minepilot.gameplay.v1' ||
      typeof raw.requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(raw.requestId) ||
      !COMMAND_ACTIONS.has(raw.action)) {
      return { status: 'rejected', reason: 'invalid_command' };
    }
    if (this.closed) return { status: 'rejected', reason: 'session_closed' };
    const gameplayAgentBusy = this.gameplayAgent?.snapshot?.()?.active === true;
    const missionBusy = this.missionCoordinator?.snapshot?.()?.active != null;
    if ((gameplayAgentBusy || missionBusy) && ![
      'status','inspect','agent_stop','autonomy_stop','stop_movement','manual_move','manual_stop',
      'advisor_review','nemotron_mode','nemotron_review','mission_stop','mission_preview',
      'learning_stop','learning_autopilot_stop','automatic_mode_stop','odyssey_observe'
    ].includes(raw.action))
      return { status: 'rejected', reason: missionBusy
        ? 'mission_owns_gameplay_stop_or_finish_first' : 'gameplay_agent_busy_stop_first' };
    // Layer 8 enforces a fresh authenticated world for *new* plans.
    // Stop, status and disabling suggestions remain possible when stale.
    if (this.layerEight && [
      'plan_follow', 'plan_return', 'plan_collect', 'inspect_block', 'plan_food',
      'plan_shelter', 'plan_craft_planks', 'plan_workflow', 'review_checkpoint', 'learning_start', 'native_skill_start', 'addon_compatibility', 'plan_obtain'
    ].includes(raw.action)) {
      const preflight = this.layerEight.allowPreview(this.readinessInput());
      if (!preflight.allowed)
        return { status: 'rejected', reason: preflight.reason };
    }
    if (raw.action === 'status') return { status: 'ok', reason: 'snapshot_available' };
    if (raw.action === 'nemotron_mode' || raw.action === 'nemotron_review') return this.nemotronCommand(raw);
    if (raw.action === 'mission_preview') {
      if (typeof raw.missionId !== 'string') return { status: 'rejected', reason: 'mission_id_required' };
      return this.missionCoordinator?.preview?.(this, raw.missionId, {
        playerName: raw.playerName, taskId: raw.taskId, material: raw.material
      }) ?? { status: 'blocked', reason: 'mission_coordinator_unavailable' };
    }
    if (raw.action === 'mission_start') {
      if (raw.confirmed !== true) return { status: 'rejected', reason: 'confirmation_required' };
      if (typeof raw.missionId !== 'string') return { status: 'rejected', reason: 'mission_id_required' };
      this.cancelResourceGather('new_mission_started');
      return this.missionCoordinator?.start?.(this, raw.missionId, {
        confirmed: true, playerName: raw.playerName, taskId: raw.taskId, material: raw.material
      }) ?? { status: 'blocked', reason: 'mission_coordinator_unavailable' };
    }
    if (raw.action === 'mission_stop') return this.missionCoordinator?.stop?.(this, 'user_stopped')
      ?? { status: 'ok', reason: 'no_active_mission' };
    if (raw.action === 'immediate_respawn') return this.requestImmediateRespawn();
    if (raw.action === 'plan_obtain') {
      if (typeof raw.itemName !== 'string') return { status: 'rejected', reason: 'item_name_required' };
      return this.runtimeExtensions?.planObtain?.(this, raw.itemName, raw.count) ??
        { status: 'blocked', reason: 'obtain_planner_unavailable', executable: false };
    }
    if (raw.action === 'odyssey_observe') {
      if (raw.confirmed !== true) return { status: 'rejected', reason: 'confirmation_required' };
      if (typeof raw.primitive !== 'string') return { status: 'rejected', reason: 'primitive_required' };
      return executeBedrockObservation(this, raw.primitive, raw.args ?? {});
    }
    if (raw.action === 'odyssey_execute') {
      if (raw.confirmed !== true) return { status: 'rejected', reason: 'confirmation_required' };
      if (typeof raw.primitive !== 'string') return { status: 'rejected', reason: 'primitive_required' };
      const args = raw.args && typeof raw.args === 'object' && !Array.isArray(raw.args) ? raw.args : {};
      if (raw.primitive === 'craftRecipe') return this.startCraftRecipe(raw, args);
      if (raw.primitive === 'openContainer')
        return this.containerOpenExecutor?.start?.(raw.requestId, args.position, args.face ?? 1,
          raw.confirmed === true) ??
          { status: 'blocked', reason: 'container_open_executor_unavailable' };
      if (raw.primitive === 'transferItems') {
        return this.gameplayTransactions?.startTransfer?.(
          raw.requestId, args.sourceAddress, args.destinationAddress,
          args.count ?? 1, raw.confirmed === true
        ) ?? { status: 'blocked', reason: 'gameplay_transaction_executor_unavailable' };
      }
      if (raw.primitive === 'dropItem') {
        return this.gameplayTransactions?.startDrop?.(
          raw.requestId, args.sourceAddress, args.count ?? 1, raw.confirmed === true
        ) ?? { status: 'blocked', reason: 'gameplay_transaction_executor_unavailable' };
      }
      if (raw.primitive === 'consumeFood') {
        return this.gameplayTransactions?.startConsumeFood?.(
          raw.requestId, args.sourceAddress, raw.confirmed === true
        ) ?? { status: 'blocked', reason: 'gameplay_transaction_executor_unavailable' };
      }
      if (raw.primitive === 'equipItem') {
        return this.gameplayTransactions?.startEquip?.(
          raw.requestId, args.sourceAddress, args.destinationAddress, raw.confirmed === true
        ) ?? { status: 'blocked', reason: 'gameplay_transaction_executor_unavailable' };
      }
      if (raw.primitive === 'exploreUntil') {
        const result = this.gameplayAgent?.start(this, { confirmed: true, goal: 'explore' }) ??
          { status: 'rejected', reason: 'gameplay_agent_unavailable' };
        return result.status === 'accepted' ? { ...result, primitive: raw.primitive,
          awaitingServerConfirmation: true } : result;
      }
      if (raw.primitive === 'goto') {
        if (!finitePosition(args.targetPosition))
          return { status: 'rejected', reason: 'valid_target_position_required' };
        const result = this.gameplayAgent?.start(this, {
          confirmed: true, goal: 'goto', targetPosition: args.targetPosition
        }) ?? { status: 'rejected', reason: 'gameplay_agent_unavailable' };
        return result.status === 'accepted' ? { ...result, primitive: raw.primitive,
          awaitingServerConfirmation: true } : result;
      }
      if (['equipAxe','equipHoe','equipPickaxe','equipSword'].includes(raw.primitive))
        return this.selectHotbarTool(raw.primitive);
      if (raw.primitive === 'placeBlock')
        return this.startSingleBlockPlacement(raw, args);
      if (raw.primitive === 'placeBlockSurvival')
        return this.survivalPlacement?.start?.(raw.requestId, args.supportPosition,
          args.face, raw.confirmed === true) ??
          { status: 'blocked', reason: 'survival_placement_executor_unavailable' };
      if (raw.primitive === 'placeItem')
        return this.survivalPlacement?.start?.(raw.requestId, args.supportPosition,
          args.face, raw.confirmed === true) ??
          { status: 'blocked', reason: 'survival_placement_executor_unavailable' };
      if (raw.primitive === 'mineBlock') {
        if (this.autonomy?.snapshot()?.active)
          return { status: 'rejected', reason: 'autonomy_busy' };
        const p = args.position;
        if (!p || !['x','y','z'].every(k => Number.isInteger(p[k])))
          return { status: 'rejected', reason: 'integer_block_position_required' };
        const result = this.blockBreaker?.start(this, p, true) ??
          { status: 'rejected', reason: 'block_break_unavailable' };
        return result.status === 'accepted' ? { ...result, primitive: raw.primitive,
          awaitingServerConfirmation: true } : result;
      }
      return { status: 'rejected', reason: 'primitive_executor_unavailable' };
    }
    if (raw.action === 'agent_stop') {
      if (this.automaticMode?.snapshot?.()?.enabled)
        return this.automaticMode.stop('user_stopped');
      const learning = gameplaySkillManifest(this).learning;
      if (learning?.activeTask) return { status: 'rejected', reason: 'learning_task_owned_use_learning_stop' };
      return this.gameplayAgent?.stop?.('user_stopped') ??
        {status:'rejected',reason:'gameplay_agent_unavailable'};
    }
    if (raw.action === 'agent_start') {
      if (this.automaticMode?.snapshot?.()?.enabled)
        return { status: 'rejected', reason: 'automatic_mode_active_stop_first' };
      // Reconcile a completed learning run before a new goal can replace its snapshot.
      // Direct command callers get the same explicit lifecycle tick as the IPC loop.
      this.tickLearning();
      const learning = gameplaySkillManifest(this).learning;
      if (learning?.activeTask) return { status: 'rejected', reason: 'learning_task_owned_stop_or_finish_first' };
      if (raw.confirmed === true) this.cancelResourceGather('new_autonomous_goal');
      return this.gameplayAgent?.start(this,{
        confirmed:raw.confirmed,goal:raw.goal,playerName:raw.playerName
      })??{status:'rejected',reason:'gameplay_agent_unavailable'};
    }
    if (raw.action === 'learning_start') {
      if (this.automaticMode?.snapshot?.()?.enabled)
        return { status: 'rejected', reason: 'automatic_mode_active_stop_first' };
      if (raw.confirmed === true) this.cancelResourceGather('learning_mission_started');
      return this.missionCoordinator?.start?.(this, 'voyager_skill', {
        confirmed: raw.confirmed === true, taskId: raw.taskId
      }) ?? { status: 'rejected', reason: 'mission_coordinator_unavailable' };
    }
    if (raw.action === 'addon_compatibility') {
      const args = raw.args && typeof raw.args === 'object' && !Array.isArray(raw.args) ? raw.args : {};
      const plan = resolveAddonCommand(raw.sourceAddon, raw.command, args, gameplaySkillManifest(this));
      if (plan.status !== 'preview') return plan;
      if (plan.special === 'stop_autonomy') {
        this.automaticMode?.stop('addon_stay_mode');
        this.missionCoordinator?.stop?.(this, 'addon_stay_mode');
        this.cancelResourceGather('addon_stay_mode');
        cancelBedrockOdysseyDependencyWorkflow(this, 'addon_stay_mode');
        cancelBedrockOdysseyCraftWorkflow(this, 'addon_stay_mode');
        stopLearningTask(this, 'addon_stay_mode');
        stopLocalAutopilot(this, 'addon_stay_mode');
        this.gameplayAgent?.stop?.('addon_stay_mode');
        this.autonomy?.stop?.('addon_stay_mode');
        return { status: 'ok', reason: 'autonomous_tasks_stopped', manualControlsUnaffected: true };
      }
      if (plan.special === 'inspect_world') {
        const terrain = this.terrain?.snapshot?.() ?? {};
        return { status: 'ok', readOnly: true, executed: false,
          world: {
            sessionClosed: this.closed === true,
            spawned: this.spawned === true,
            serverPositionFresh: this.positionUsable?.() === true,
            worldReady: this.closed !== true && this.spawned === true &&
              this.positionUsable?.() === true && this.dimension != null,
            position: safePoint(this.position),
            dimension: this.dimension ?? null,
            serverPositionObservedAt: Number.isFinite(this.lastServerPositionAt) ? this.lastServerPositionAt : null,
            decodedTerrainSections: Number.isInteger(terrain.decodedSections) ? terrain.decodedSections : 0,
            terrainRegistryEntries: Number.isInteger(terrain.registryEntries) ? terrain.registryEntries : 0,
            playerGameMode: this.playerGameMode ?? null
          }
        };
      }
      if (plan.special === 'inspect_survival' || plan.special === 'inspect_threats') {
        if (plan.executable !== true)
          return { status: 'blocked', readOnly: true,
            reason: plan.targetSkillReason ?? 'bedrock_perception_capability_not_ready' };
        const world = this.gameplayWorld?.() ?? {
          closed: this.closed, spawned: this.spawned, position: this.position,
          dimension: this.dimension, terrain: this.terrain, respawnState: this.respawnState
        };
        const survival = this.lifeSenses?.snapshot?.(world) ?? null;
        if (!survival)
          return { status: 'blocked', readOnly: true, reason: 'bedrock_survival_observation_unavailable' };
        if (plan.special === 'inspect_threats')
          return { status: 'ok', readOnly: true, executed: false,
            threats: survival.nearbyEntities.filter(item => item?.hostile === true),
            hostilesNearby: survival.hostilesNearby, observedAt: this.clock() };
        return { status: 'ok', readOnly: true, executed: false, survival };
      }
      if (plan.special === 'inspect_inventory') {
        const inventory = this.inventoryLedger?.playerInventory?.({ maxAgeMs: 10000 }) ?? null;
        if (!inventory?.known || inventory.fresh !== true || inventory.fullSnapshotFresh !== true ||
            inventory.registryKnown !== true || inventory.unresolvedItemCount !== 0)
          return { status: 'blocked', reason: 'fresh_resolved_server_inventory_required', readOnly: true };
        return { status: 'ok', reason: 'fresh_authoritative_inventory_observed', readOnly: true, executed: false,
          inventory };
      }
      if (['consume_food', 'equip_item', 'open_container', 'transfer_items', 'drop_item', 'place_block'].includes(plan.special) &&
          raw.confirmed !== true)
        return { ...plan, reason: 'confirmation_required', dispatchAllowed: false };
      if (!plan.executable)
        return { ...plan, status: 'blocked', reason: plan.targetSkillReason ??
          'required_bedrock_capability_not_ready', dispatchAllowed: false };
      if (plan.special === 'consume_food')
        return this.gameplayTransactions?.startConsumeFood?.(raw.requestId, args.sourceAddress, true) ??
          { status: 'blocked', reason: 'gameplay_transaction_executor_unavailable' };
      if (plan.special === 'equip_item')
        return this.gameplayTransactions?.startEquip?.(raw.requestId, args.sourceAddress,
          args.destinationAddress, true) ??
          { status: 'blocked', reason: 'gameplay_transaction_executor_unavailable' };
      if (plan.special === 'open_container')
        return this.containerOpenExecutor?.start?.(raw.requestId, args.position, args.face ?? 1, true) ??
          { status: 'blocked', reason: 'container_open_executor_unavailable' };
      if (plan.special === 'transfer_items')
        return this.gameplayTransactions?.startTransfer?.(raw.requestId, args.sourceAddress,
          args.destinationAddress, args.count ?? 1, true) ??
          { status: 'blocked', reason: 'gameplay_transaction_executor_unavailable' };
      if (plan.special === 'drop_item')
        return this.gameplayTransactions?.startDrop?.(raw.requestId, args.sourceAddress,
          args.count ?? 1, true) ??
          { status: 'blocked', reason: 'gameplay_transaction_executor_unavailable' };
      if (plan.special === 'place_block')
        return this.survivalPlacement?.start?.(raw.requestId, args.supportPosition,
          args.face ?? 1, true) ??
          { status: 'blocked', reason: 'survival_placement_executor_unavailable' };
      if (raw.confirmed !== true && plan.requiresConfirmation)
        return { ...plan, reason: 'confirmation_required', dispatchAllowed: false };
      if (plan.targetSkillId.startsWith('odyssey_')) {
        const executionArgs = plan.dispatch?.args ?? {};
        const execution = startBedrockOdysseyDependencyWorkflow(this, plan.targetSkillId, executionArgs, {
          confirmed: raw.confirmed === true
        });
        const executable = execution.accepted === true || execution.status === 'completed';
        return { ...execution, executable, dispatchAllowed: executable, compatibilityRoute: 'addon_command',
          targetSkillId: plan.targetSkillId, sourceAddon: plan.source, requestedCommand: plan.command };
      }
      const definition = NATIVE_SKILL_DEFINITIONS.find(item => item.id === plan.targetSkillId);
      if (!definition) return { status: 'blocked', reason: 'mapped_bedrock_native_skill_not_registered',
        targetSkillId: plan.targetSkillId };
      if (definition.mode === 'read_only' && definition.observationPrimitive)
        return executeBedrockNativeObservation(this, plan.targetSkillId, args);
      if (plan.executable !== true)
        return { ...plan, status: 'blocked', reason: plan.targetSkillReason ?? 'native_skill_preflight_blocked',
          dispatchAllowed: false };
      if (plan.targetSkillId === 'wood_gathering' || plan.targetSkillId === 'stone_gathering')
        return this.startResourceGather(plan.targetSkillId, args.position, raw.confirmed === true);
      const started = startBedrockNativeSkill(this, evaluateCapabilities(this), learningEngineFor(this),
        plan.targetSkillId, { confirmed: raw.confirmed === true });
      return { ...started, compatibilityRoute: 'addon_command', sourceAddon: plan.source,
        requestedCommand: plan.command, targetSkillId: plan.targetSkillId };
    }
    if (raw.action === 'native_skill_start') {
      const definition = NATIVE_SKILL_DEFINITIONS.find(item => item.id === raw.skillId);
      if (raw.skillId === 'setup_crafting_table') {
        if (raw.confirmed !== true) return { status: 'rejected', reason: 'confirmation_required' };
        return this.startCraftingTableSetup(true);
      }
      if (definition?.observationPrimitive)
        return executeBedrockNativeObservation(this, raw.skillId, raw.args ?? {});
      if (raw.skillId === 'wood_gathering' || raw.skillId === 'stone_gathering')
        return this.startResourceGather(raw.skillId, raw.args?.position, raw.confirmed === true);
      // Skill taps remain read-only previews unless Android explicitly sends
      // execute=true. Confirmed Run requests pass through the dependency planner,
      // which schedules only registered Bedrock-native executors and verifies
      // each prerequisite before advancing.
      if (typeof raw.skillId === 'string' && raw.skillId.startsWith('odyssey_')) {
        const args = raw.args && typeof raw.args === 'object' && !Array.isArray(raw.args)
          ? raw.args : {};
        const executeRequested = raw.execute === true || args.execute === true;
        if (executeRequested) {
          const execution = this.missionCoordinator?.start?.(this, 'odyssey_skill', {
            confirmed: raw.confirmed === true, taskId: raw.skillId, args
          }) ?? { status: 'rejected', reason: 'mission_coordinator_unavailable' };
          const executable = execution.accepted === true ||
            execution.status === 'accepted' || execution.status === 'running' || execution.status === 'completed';
          return { ...execution, executable, dispatchAllowed: executable };
        }
        const skillId = raw.skillId.slice('odyssey_'.length);
        const manifest = evaluateCapabilities(this);
        const compatibility = planBedrockNativeOdysseySkill(skillId, odysseyCapabilityStates(this, manifest));
        const executionPlan = planBedrockOdysseyDependencyWorkflow(this, skillId, args);
        return { ...compatibility, status: 'preview', canStart: executionPlan.canStart === true,
          executor: executionPlan.executor ?? executionPlan.firstStep?.skillId ?? null, executionPlan,
          // Preview is strictly non-mutating. canStart describes whether a later
          // confirmed Run request would pass the current live preflight.
          executable: false, dispatchAllowed: false };
      }
      return startBedrockNativeSkill(this, evaluateCapabilities(this), learningEngineFor(this),
        raw.skillId, { confirmed: raw.confirmed });
    }
    if (raw.action === 'learning_stop') {
      if (this.automaticMode?.snapshot?.()?.enabled)
        this.automaticMode.stop('learning_stop_requested');
      const owner = this.missionCoordinator?.snapshot?.()?.active?.owner;
      if (owner === 'voyager' || owner === 'odyssey')
        return this.missionCoordinator.stop(this, 'learning_user_stopped');
      const workflowStopped = cancelBedrockOdysseyDependencyWorkflow(this, 'learning_user_stopped');
      const legacyWorkflowStopped = workflowStopped ? false :
        cancelBedrockOdysseyCraftWorkflow(this, 'learning_user_stopped');
      const learningResult = stopLearningTask(this, 'learning_user_stopped');
      return workflowStopped || legacyWorkflowStopped
        ? { status: 'accepted', reason: 'odyssey_workflow_cancelled' }
        : learningResult;
    }
    if (raw.action === 'automatic_mode_start') {
      const engine = learningEngineFor(this);
      if (engine?.activeRun && engine.activeRun.owner !== 'autopilot')
        return { status: 'rejected', reason: 'manual_learning_task_active' };
      if (this.autonomy?.snapshot?.()?.active)
        return { status: 'rejected', reason: 'follow_autonomy_busy' };
      stopLocalAutopilot(this, 'automatic_mode_preempted');
      return this.automaticMode.start(this, { confirmed: raw.confirmed });
    }
    if (raw.action === 'automatic_mode_stop') {
      return this.automaticMode.stop('user_disabled_automatic_mode');
    }
    if (raw.action === 'learning_autopilot_start') {
      return startLocalAutopilot(this, { confirmed: raw.confirmed });
    }
    if (raw.action === 'learning_autopilot_stop') {
      return stopLocalAutopilot(this, 'user_disabled_autopilot');
    }
    if (raw.action === 'learning_propose') {
      if (raw.confirmed !== true) return { status: 'rejected', reason: 'confirmation_required' };
      return proposeLearningSkill(this, raw.skill);
    }
    if(raw.action === 'experimental_break') {
      if (raw.confirmed!==true)return {status:'rejected',reason:'confirmation_required'};
      if (this.autonomy?.snapshot()?.active)return {status:'rejected',reason:'autonomy_busy'};
      return this.blockBreaker?.start(this,raw.position,true)
        ?? {status:'rejected',reason:'block_break_unavailable'};
    }
    if(raw.action === 'autonomy_stop') {
      this.automaticMode?.stop('user_stopped');
      this.gameplayAgent?.stop?.('user_stopped');
      this.autonomy?.stop('user_stopped');
      return {status:'ok',reason:'autonomy_stopped'};
    }
    if(raw.action === 'follow_player') {
      // User-confirmed target selection plus existing bounded verified Follow.
      // Never bypass movement authority, terrain or survival safety gates.
      if(raw.confirmed!==true)return {status:'rejected',reason:'confirmation_required'};
      if(this.autonomy?.snapshot()?.active)
        return {status:'rejected',reason:'autonomy_already_active'};
      if(!this.spawned || !this.layerTwo || !this.autonomy)
        return {status:'rejected',reason:'follow_unavailable'};
      const plan=this.layerTwo.follow(raw.playerName,this.gameplayWorld());
      if(plan?.status!=='accepted')
        return plan??{status:'rejected',reason:'follow_plan_unavailable'};
      this.intelligence?.setGoal('follow');
      this.movement?.stop?.();
      this.layerOne?.stop('new_navigation_plan');
      this.layerThree?.cancel();
      this.layerFour?.setTask('follow');
      this.layerFive?.cancel();
      this.layerSix?.cancel();
      // Keep the selected plan visible if the path cannot be verified.
      return this.autonomy.enable(this,{confirmed:true});
    }
    if(raw.action === 'autonomy_follow') {
      if(!this.autonomy)return {status:'rejected',reason:'autonomy_runner_unavailable'};
      return this.autonomy.enable(this,{confirmed:raw.confirmed});
    }
    if(raw.action === 'verified_step') {
      if(raw.confirmed!==true)return {status:'rejected',reason:'confirmation_required'};
      if(this.autonomy?.snapshot().active)return {status:'rejected',reason:'autonomy_busy'};
      if(this.gameplayWorld().safetyHold)return {status:'rejected',reason:'survival_safety_override'};
      const route=this.autonomy?.route(this);
      if(route?.status!=='ready')
        return {status:'rejected',reason:route?.reason??'verified_path_unavailable'};
      return this.movement?.runVerifiedStep?.(this,route.waypoint,8)
        ?? {status:'rejected',reason:'movement_unavailable'};
    }
    if (raw.action === 'inspect') {
      return this.layerOne?.inspect({ position: this.position, chunks: this.receivedChunks.size, spawned: this.spawned })
        ?? { status: 'rejected', reason: 'layer_one_unavailable' };
    }
    if (raw.action === 'advisor_mode') {
      if (!this.spawned) return { status: 'rejected', reason: 'world_not_ready' };
      return this.layerSeven?.setMode(raw.mode)
        ?? { status: 'rejected', reason: 'advisor_unavailable' };
    }
    if (raw.action === 'advisor_review') {
      return this.layerSeven?.review(this.advisorWorld())
        ?? { status: 'rejected', reason: 'advisor_unavailable' };
    }
    if (raw.action === 'review_checkpoint') {
      return this.layerSix?.reviewCheckpoint(raw.checkpoint, this.gameplayWorld())
        ?? { status: 'rejected', reason: 'layer_six_unavailable' };
    }
    if (raw.action === 'plan_workflow') {
      const result = this.layerSix?.plan(raw.workflowKind, this.gameplayWorld())
        ?? { status: 'rejected', reason: 'layer_six_unavailable' };
      if (result.status === 'accepted') {
        this.movement?.stop?.();
        this.layerOne?.stop('workflow_selected');
        this.layerTwo?.cancel();
        this.layerThree?.cancel();
        this.layerFive?.cancel();
        this.layerFour?.setTask('workflow');
      }
      return result;
    }
    if (raw.action === 'plan_shelter' || raw.action === 'plan_craft_planks') {
      const result = raw.action === 'plan_shelter'
        ? this.layerFive?.planShelter(raw.material, this.gameplayWorld())
        : this.layerFive?.planCraftPlanks(raw.material, raw.count, this.gameplayWorld());
      if (!result) return { status: 'rejected', reason: 'layer_five_unavailable' };
      if (result.status === 'accepted') {
        // The planner replaces competing goal previews, NOT blocks or inventory.
        this.movement?.stop?.();
        this.layerOne?.stop('build_plan_selected');
        this.layerTwo?.cancel();
        this.layerThree?.cancel();
        this.layerFour?.setTask(raw.action === 'plan_shelter' ? 'build' : 'craft');
        this.layerSix?.cancel();
      }
      return result;
    }
    if (raw.action === 'plan_food') {
      return this.layerFour?.planFood()
        ?? { status: 'rejected', reason: 'layer_four_unavailable' };
    }
    if (raw.action === 'set_home') {
      return this.layerTwo?.markHome(this.gameplayWorld())
        ?? { status: 'rejected', reason: 'layer_two_unavailable' };
    }
    if (raw.action === 'plan_collect' || raw.action === 'inspect_block') {
      const result = raw.action === 'plan_collect'
        ? this.layerThree?.planCollect(raw.itemName, raw.count, this.gameplayWorld())
        : this.layerThree?.planInspectBlock(this.gameplayWorld());
      if (!result) return { status: 'rejected', reason: 'layer_three_unavailable' };
      if (result.status === 'accepted') {
        // Observation-only resource tasks never issue action or movement packets.
        this.movement?.stop?.();
        this.layerOne?.stop('resource_goal_selected');
        this.layerTwo?.cancel();
        this.layerFour?.setTask('collect');
        this.layerFive?.cancel();
        this.layerSix?.cancel();
      }
      return result;
    }
    if (raw.action === 'plan_follow' || raw.action === 'plan_return') {
      const result = raw.action === 'plan_follow'
        ? this.layerTwo?.follow(raw.playerName, this.gameplayWorld())
        : this.layerTwo?.returnHome(this.gameplayWorld());
      if (!result) return { status: 'rejected', reason: 'layer_two_unavailable' };
      if (result.status === 'accepted') {
        // A new plan replaces Stay, but never automatically emits a movement packet.
        this.movement?.stop?.();
        this.layerOne?.stop('new_navigation_plan');
        this.layerThree?.cancel();
        this.layerFour?.setTask(raw.action === 'plan_follow' ? 'follow' : 'return');
        this.layerFive?.cancel();
        this.layerSix?.cancel();
      }
      return result;
    }
    if (raw.action === 'stay') {
      if (!this.spawned) return { status: 'rejected', reason: 'world_not_ready' };
      this.movement?.stop?.();
      const result = this.layerOne?.wait() ?? { status: 'rejected', reason: 'layer_one_unavailable' };
      if (result.status === 'accepted') {
        this.layerTwo?.stay();
        this.layerThree?.cancel();
        this.layerFour?.cancel();
        this.layerFive?.cancel();
        this.layerSix?.cancel();
      }
      return result;
    }
    if (raw.action === 'wait') {
      if (!this.spawned) return { status: 'rejected', reason: 'world_not_ready' };
      if (typeof this.movement?.releaseManual === 'function') this.movement.releaseManual();
      else this.movement?.stop?.();
      const result = this.layerOne?.wait() ?? { status: 'rejected', reason: 'layer_one_unavailable' };
      if (result.status === 'accepted') {
        this.layerTwo?.stay();
        this.layerThree?.cancel();
        this.layerFour?.cancel();
        this.layerFive?.cancel();
        this.layerSix?.cancel();
      }
      return result;
    }
    if (raw.action === 'stop_movement') {
      this.automaticMode?.stop('user_stop');
      this.missionCoordinator?.stop?.(this, 'user_stop');
      this.cancelPendingBlockPlacement('user_stop');
      this.gameplayAgent?.stop?.('user_stop');
      this.layerOne?.stop();
      this.layerTwo?.cancel();
      this.layerThree?.cancel();
      this.layerFour?.cancel();
      this.layerFive?.cancel();
      this.layerSix?.cancel();
      this.layerSeven?.setMode('off');
      this.addonNavigation?.emergencyStop();
      this.autonomy?.stop('user_stop');
      this.blockBreaker?.abort('user_stop');
      this.cancelResourceGather('user_stop');
      if (typeof this.movement?.releaseManual === 'function') this.movement.releaseManual();
      else this.movement?.stop?.();
      return { status: 'ok', reason: 'movement_cancelled' };
    }
    if (raw.action === 'manual_stop') {
      if (typeof this.movement?.releaseManual === 'function') this.movement.releaseManual();
      else this.movement?.stop?.();
      if (this.manualActionLeaseToken) {
        getBedrockSkillCoordinator(this).releaseActionLease(
          'manual_control', this.manualActionLeaseToken, 'manual_control_released');
        this.manualActionLeaseToken = null;
      }
      return { status: 'ok', reason: 'manual_control_released' };
    }
    if (raw.action === 'manual_move') {
      if (raw.confirmed !== true)
        return { status: 'rejected', reason: 'confirmation_required' };
      if (!['vector','forward','backward','strafe_left','strafe_right','turn_left','turn_right','look_up','look_down','jump','sprint','sneak'].includes(raw.mode) ||
          !Number.isInteger(raw.ticks) || raw.ticks < 1 || raw.ticks > 8)
        return { status: 'rejected', reason: 'unsupported_manual_input' };
      if (raw.mode === 'vector' && (!Number.isFinite(raw.motionX) || !Number.isFinite(raw.motionY) ||
          Math.abs(raw.motionX) > 1 || Math.abs(raw.motionY) > 1))
        return { status: 'rejected', reason: 'invalid_analog_vector' };
      if (this.missionCoordinator?.snapshot?.()?.active?.owner === 'builder')
        this.missionCoordinator.stop(this, 'manual_control_preempted');
      if (this.layerOne?.snapshot()?.safetyHold)
        return { status: 'rejected', reason: 'critical_health' };
      if (this.layerFour?.critical)
        return { status: 'rejected', reason: 'survival_hold' };
      if (!this.movement || typeof this.movement.runManualHold !== 'function')
        return { status: 'rejected', reason: 'movement_unavailable' };
      const envelope = this.runtimeExtensions?.envelope?.evaluate?.('manual_move', {
        confirmed: raw.confirmed === true, worldReady: this.spawned === true,
        sessionClosed: this.closed,
        freshPosition: this.position !== null && this.lastServerPositionAt !== null &&
          this.clock() >= this.lastServerPositionAt &&
          (this.clock() - this.lastServerPositionAt <= 7000 || this.isIdlePositionAnchor()),
        freshObservation: this.position !== null && this.dimension !== null,
        safetyHold: this.layerOne?.snapshot?.()?.safetyHold === true || this.layerFour?.critical === true,
        // The manual lease is the explicit preemption path; active navigation
        // is not a reason to reject the higher-priority user input.
        controllerBusy: false,
        executorAvailable: typeof this.movement?.runManualHold === 'function', capabilityAvailable: true
      });
      if (envelope && !envelope.allowed) return { status: 'rejected', reason: envelope.reason };
      // Manual input owns the highest-priority shared action lease. Acquiring it
      // interrupts a pending placement and preempts lower-priority navigation.
      const coordinator = getBedrockSkillCoordinator(this);
      const lease = coordinator.acquireActionLease('manual_control', {
        priority: 'manual', actionId: typeof raw.requestId === 'string' ? raw.requestId : 'manual_input',
        ttlMs: 1400
      });
      if (lease.status !== 'acquired')
        return { status: 'rejected', reason: lease.reason ?? 'manual_action_lease_unavailable' };
      this.manualActionLeaseToken = lease.lease.token;
      const breakingBeforeManual = this.blockBreaker?.snapshot?.()?.active === true;
      const gatherCancelled = this.cancelResourceGather('manual_control_preempted');
      if (breakingBeforeManual && !gatherCancelled)
        this.blockBreaker?.abort?.('manual_control_preempted');
      this.automaticMode?.stop('manual_control_preempted');
      this.missionCoordinator?.stop?.(this, 'manual_control_preempted');
      this.gameplayAgent?.stop?.('manual_control_preempted');
      stopLocalAutopilot(this, 'manual_control_preempted');
      this.survivalPlacement?.cancel?.('manual_control_preempted');
      this.containerOpenExecutor?.cancel?.('manual_control_preempted');
      this.autonomy?.stop?.('manual_control_preempted');
      // Every refresh updates the physics controller. One server-tick stream
      // carries simulated state until release or the UI keepalive expires.
      const result = this.movement.runManualHold(this, {
        mode: raw.mode, ticks: raw.ticks,
        vector: Number.isFinite(raw.motionX) && Number.isFinite(raw.motionY) &&
          (raw.mode === 'vector' || Math.hypot(raw.motionX, raw.motionY) > 0)
          ? { x: raw.motionX, y: raw.motionY } : undefined,
        jump: raw.jump === true, sprint: raw.sprint === true, sneak: raw.sneak === true
      });
      if (result?.status !== 'accepted' && result?.status !== 'ok') {
        coordinator.releaseActionLease('manual_control', this.manualActionLeaseToken,
          'manual_movement_input_rejected');
        this.manualActionLeaseToken = null;
      }
      return result;
    }
    return { status: 'rejected', reason: 'unsupported_command' };
  }
  startSingleBlockPlacement(raw, args = {}) {
    if (raw?.confirmed !== true)
      return { status: 'rejected', reason: 'confirmation_required' };
    if (!this.spawned || !this.position || !this.positionUsable())
      return { status: 'rejected', reason: 'fresh_server_position_required' };
    if (this.commandsEnabled !== true || this.permissionLevel !== 'operator')
      return { status: 'rejected', reason: 'bedrock_operator_command_permission_required' };
    if (this.pendingBlockPlacement)
      return { status: 'rejected', reason: 'block_placement_busy' };
    if (!this.terrain || typeof this.terrain.blockName !== 'function')
      return { status: 'rejected', reason: 'decoded_block_terrain_required' };
    if (!this.selfUnique || typeof this.client.queue !== 'function')
      return { status: 'rejected', reason: 'command_request_identity_unavailable' };

    let position, blockId, command;
    try {
      position = validateBedrockBlockPosition(args.position, this.dimension);
      blockId = normalizeBedrockBlockId(args.blockId);
      command = buildBedrockSetBlockCommand(position, blockId, this.dimension);
    } catch (error) {
      return { status: 'rejected', reason: error?.message || 'invalid_block_placement' };
    }
    const current = this.terrain.blockName(this.dimension, position.x, position.y, position.z);
    if (typeof current !== 'string')
      return { status: 'rejected', reason: 'target_block_not_observed' };
    if (!isBedrockAirBlock(current))
      return { status: 'rejected', reason: 'target_must_be_observed_air' };
    const distance = Math.hypot(
      position.x + 0.5 - this.position.x,
      position.y + 0.5 - this.position.y,
      position.z + 0.5 - this.position.z
    );
    if (!Number.isFinite(distance) || distance > 6)
      return { status: 'rejected', reason: 'target_out_of_interaction_range' };

    const correlationId = randomUUID();
    const pending = {
      requestId: raw.requestId, correlationId, position, dimension: this.dimension,
      blockId, acknowledged: false, observed: false,
      acknowledgedAt: null, observedAt: null, startedAt: this.clock(), timer: null
    };
    pending.timer = setTimeout(() => {
      this.finishBlockPlacement('rejected', pending.acknowledged
        ? 'block_change_not_server_observed' : 'command_acknowledgement_timeout');
    }, 7000);
    pending.timer.unref?.();
    this.pendingBlockPlacement = pending;
    try {
      this.client.queue('command_request', {
        command,
        origin: {
          type: 'Player', uuid: randomUUID(), request_id: correlationId,
          player_entity_id: BigInt(this.selfUnique)
        },
        internal: false,
        version: 'Latest'
      });
    } catch {
      this.finishBlockPlacement('rejected', 'command_request_write_failed');
      return { status: 'rejected', reason: 'command_request_write_failed' };
    }
    return { status: 'accepted', reason: 'bedrock_command_dispatched',
      awaitingServerConfirmation: true, position, blockId };
  }
  onCommandOutput(packet) {
    const pending = this.pendingBlockPlacement;
    if (!pending || packet?.origin?.request_id !== pending.correlationId) return false;
    const successCount = Number.isInteger(packet.success_count) ? packet.success_count : 0;
    const explicitFailure = Array.isArray(packet.output) &&
      packet.output.some(output => output?.success === false);
    if (successCount < 1 || explicitFailure) {
      this.finishBlockPlacement('rejected', 'bedrock_command_rejected');
      return true;
    }
    pending.acknowledged = true;
    pending.acknowledgedAt = this.clock();
    if (pending.observed) this.finishBlockPlacement('ok', 'block_placed_and_server_observed');
    return true;
  }
  observeBlockPlacement(packet) {
    const pending = this.pendingBlockPlacement, point = packet?.position;
    if (!pending || pending.dimension !== this.dimension || !point ||
        (packet.layer != null && packet.layer !== 0) ||
        point.x !== pending.position.x || point.y !== pending.position.y ||
        point.z !== pending.position.z) return false;
    const name = this.terrain?.blockName?.(this.dimension, point.x, point.y, point.z);
    if (name !== pending.blockId) return false;
    pending.observed = true;
    pending.observedAt = this.clock();
    if (pending.acknowledged) this.finishBlockPlacement('ok', 'block_placed_and_server_observed');
    return true;
  }
  finishBlockPlacement(status, reason) {
    const pending = this.pendingBlockPlacement;
    if (!pending) return false;
    clearTimeout(pending.timer);
    this.pendingBlockPlacement = null;
    const completedAt = this.clock();
    const detail = {
      requestId: pending.requestId, status, reason, position: { ...pending.position },
      blockId: pending.blockId, serverAcknowledged: pending.acknowledged,
      serverObserved: pending.observed, inputReceivedAt: pending.startedAt,
      serverAckAt: pending.acknowledgedAt,
      postconditionVerifiedAt: status === 'ok' ? pending.observedAt ?? completedAt : null,
      completedAt
    };
    this.lastBlockPlacement = detail;
    const actionTiming = pending.requestId ? this.actionTimeManager.complete(pending.requestId, {
      status, serverConfirmed: status === 'ok', serverAckAt: pending.acknowledgedAt ?? undefined,
      completedAt: detail.completedAt
    }) : null;
    if (this.lastReceipt?.requestId === pending.requestId) {
      const receipt = { ...this.lastReceipt, status, reason, blockPlacement: detail,
        diagnostics: { ...(this.lastReceipt.diagnostics ?? {}),
          serverAckAt: detail.serverAckAt,
          postconditionVerifiedAt: detail.postconditionVerifiedAt,
          serverConfirmed: status === 'ok', serverAcknowledged: pending.acknowledged,
          postconditionVerified: pending.observed },
        ...(actionTiming ? { actionTiming } : {}) };
      this.lastReceipt = receipt;
      if (this.receiptPath) {
        try { atomicJson(this.receiptPath, receipt); } catch {}
      }
    }
    return true;
  }
  cancelPendingBlockPlacement(reason = 'cancelled') {
    if (this.pendingBlockPlacement) return this.finishBlockPlacement('rejected', reason);
    return false;
  }

  findNearbyResourceTarget(resource, options = {}) {
    if (!['wood', 'stone'].includes(resource) || this.closed || !this.spawned ||
        !this.position || this.dimension == null ||
        typeof this.terrain?.blockObservation !== 'function') return null;
    const radius = Number.isInteger(options.radius) ? Math.max(1, Math.min(4, options.radius)) : 4;
    const maxAgeMs = Number.isInteger(options.maxAgeMs)
      ? Math.max(250, Math.min(10000, options.maxAgeMs)) : 5000;
    const center = this.position;
    const baseX = Math.floor(center.x), baseY = Math.floor(center.y), baseZ = Math.floor(center.z);
    const candidates = [];
    for (let x = baseX - radius; x <= baseX + radius; x++) {
      for (let z = baseZ - radius; z <= baseZ + radius; z++) {
        for (let y = baseY - 2; y <= baseY + 3; y++) {
          const observation = this.terrain.blockObservation(this.dimension, x, y, z, maxAgeMs);
          if (observation?.fresh !== true || typeof observation.name !== 'string')
            continue;
          const isTarget = resource === 'wood'
            ? /^minecraft:(?:stripped_)?[a-z0-9_]+_(?:log|wood|stem|hyphae)$/.test(observation.name) &&
              (typeof options.blockName !== 'string' || observation.name === options.blockName)
            : observation.name === 'minecraft:stone';
          if (!isTarget) continue;
          const distance = Math.hypot(x + 0.5 - center.x, y + 0.5 - center.y, z + 0.5 - center.z);
          if (!Number.isFinite(distance) || distance > 4.5) continue;
          candidates.push({ position: { x, y, z }, distance, name: observation.name });
        }
      }
    }
    candidates.sort((a, b) => a.distance - b.distance ||
      a.position.y - b.position.y || a.position.x - b.position.x || a.position.z - b.position.z);
    return candidates.length ? { ...candidates[0].position } : null;
  }

  resourceDropCandidates(resource, blockName) {
    if (resource === 'wood') {
      const woodBlock = /^minecraft:(?:stripped_)?[a-z0-9_]+_(?:log|wood|stem|hyphae)$/;
      return woodBlock.test(blockName) ? [blockName] : null;
    }
    const stoneBlocks = new Set([
      'minecraft:stone', 'minecraft:deepslate', 'minecraft:cobblestone',
      'minecraft:cobbled_deepslate', 'minecraft:granite', 'minecraft:diorite',
      'minecraft:andesite', 'minecraft:tuff'
    ]);
    if (!stoneBlocks.has(blockName)) return null;
    if (blockName === 'minecraft:stone') return ['minecraft:cobblestone', 'minecraft:stone'];
    if (blockName === 'minecraft:deepslate') return ['minecraft:cobbled_deepslate', 'minecraft:deepslate'];
    return [blockName];
  }

  startResourceGather(skillId, position, confirmed, options = {}) {
    const resource = skillId === 'wood_gathering' ? 'wood' :
      skillId === 'stone_gathering' ? 'stone' : null;
    if (!resource) return { status: 'rejected', reason: 'unknown_resource_gathering_skill' };
    if (confirmed !== true) return { status: 'rejected', reason: 'confirmation_required' };
    if (this.closed || !this.spawned || !this.position || this.dimension == null ||
        !this.positionUsable())
      return { status: 'rejected', reason: 'fresh_authenticated_bedrock_position_required' };
    if (this.pendingResourceGather || this.pendingResourceGatherIntent || this.blockBreaker?.snapshot?.()?.active)
      return { status: 'rejected', reason: 'resource_gathering_busy' };
    if (this.autonomy?.snapshot?.()?.active || this.gameplayAgent?.snapshot?.()?.active)
      return { status: 'rejected', reason: 'autonomous_movement_busy' };
    let targetSource = options.targetSource === 'fresh_nearby_decoded_terrain'
      ? 'fresh_nearby_decoded_terrain' : 'explicit_position';
    if (!position) {
      position = this.findNearbyResourceTarget(resource);
      if (!position) return { status: 'rejected', reason: 'no_fresh_nearby_resource_block_observed' };
      targetSource = 'fresh_nearby_decoded_terrain';
    }
    if (!position || !['x','y','z'].every(key => Number.isInteger(position[key])))
      return { status: 'rejected', reason: 'integer_block_position_required' };
    position = { x: position.x, y: position.y, z: position.z };
    const blockName = this.terrain?.blockName?.(this.dimension, position.x, position.y, position.z);
    const candidates = this.resourceDropCandidates(resource, blockName);
    if (!candidates) return { status: 'rejected', reason: 'selected_block_is_not_a_supported_resource_target',
      observedBlock: blockName ?? null };
    const inventory = this.inventoryLedger?.playerInventory?.({ maxAgeMs: 10000 });
    if (!inventory || inventory.known !== true || inventory.fresh !== true ||
        inventory.fullSnapshotFresh !== true || inventory.registryKnown !== true ||
        inventory.unresolvedItemCount !== 0 || !Number.isInteger(inventory.revision))
      return { status: 'rejected', reason: 'fresh_resolved_inventory_baseline_required' };
    const hotbar = this.layerThree?.hotbarItems?.();
    const hotbarObservedAt = hotbar?.observedAt;
    const hotbarAge = this.clock() - hotbarObservedAt;
    const selectedHotbarItem = hotbar?.known === true &&
      Number.isFinite(hotbarObservedAt) && hotbarAge >= 0 && hotbarAge <= 10000 &&
      Array.isArray(hotbar.slots)
      ? hotbar.slots.find(item => item?.slot === this.selectedHotbarSlot) : null;
    const heldPickaxeVerified = selectedHotbarItem?.count > 0 &&
      selectedHotbarItem.itemName?.endsWith('_pickaxe') &&
      this.lastHotbarSelection?.status === 'verified' &&
      this.lastHotbarSelection.itemName === selectedHotbarItem.itemName &&
      Number(this.lastHotbarSelection.networkId) === Number(selectedHotbarItem.networkId) &&
      this.selectedHotbarSlot === this.lastHotbarSelection.slot;
    if (resource === 'stone' && !heldPickaxeVerified) {
      const selection = this.selectHotbarTool('equipPickaxe');
      if (selection.status === 'accepted' && this.pendingHotbarSelection) {
        this.pendingResourceGatherIntent = {
          skillId, resource, position: { ...position }, confirmed: true,
          targetSource, dimension: this.dimension, requestedAt: this.clock(),
          itemName: this.pendingHotbarSelection.itemName,
          networkId: this.pendingHotbarSelection.networkId,
          slot: this.pendingHotbarSelection.slot
        };
        this.lastResourceGather = { state: 'awaiting_tool_confirmation', status: 'awaiting_tool_confirmation', resource,
          position: { ...position }, targetSource, autoResume: true,
          awaitingServerConfirmation: true };
        return { status: 'accepted', reason: 'pickaxe_selection_sent_waiting_for_server_equipment',
          resource, position: { ...position }, targetSource, autoResume: true,
          awaitingServerConfirmation: true, toolSelection: selection };
      }
      return { status: 'blocked',
        reason: selection.reason ?? 'server_confirmed_pickaxe_selection_required',
        toolSelection: selection };
    }
    const started = this.blockBreaker?.start(this, position, true);
    if (started?.status !== 'accepted') return started ?? { status: 'rejected', reason: 'block_break_unavailable' };
    const pending = {
      resource, blockName, position: { ...position }, candidates, targetSource,
      resumedAfterToolSelection: options.resumedAfterToolSelection === true,
      baseline: Object.fromEntries(candidates.map(name => [name, sumItem(inventory, name)])),
      inventoryRevision: inventory.revision, inventoryGeneration: inventory.generation,
      startedAt: this.clock(), blockChanged: false, timer: null
    };
    pending.timer = setTimeout(() => {
      if (this.pendingResourceGather !== pending) return;
      this.finishResourceGather('incomplete', pending.blockChanged
        ? 'block_changed_but_resource_inventory_increase_not_observed'
        : 'server_block_change_not_observed');
    }, 10000);
    pending.timer.unref?.();
    this.pendingResourceGather = pending;
    this.lastResourceGather = {
      status: 'awaiting_server_confirmation', resource, blockName,
      position: { ...position }, targetSource, blockChanged: false, inventoryVerified: false,
      ...(options.resumedAfterToolSelection ? { resumedAfterToolSelection: true } : {})
    };
    return { status: 'accepted', reason: 'single_block_resource_gather_started_waiting_for_server_evidence',
      resource, blockName, position: { ...position }, targetSource,
      ...(options.resumedAfterToolSelection ? { resumedAfterToolSelection: true } : {}),
      awaitingServerConfirmation: true };
  }

  observePendingResourceBlock(packet) {
    const pending = this.pendingResourceGather;
    if (!pending || !packet?.position ||
        packet.position.x !== pending.position.x ||
        packet.position.y !== pending.position.y ||
        packet.position.z !== pending.position.z) return false;
    const state = this.blockBreaker?.snapshot?.();
    if (state?.status !== 'observed' || state?.serverChanged !== true) return false;
    pending.blockChanged = true;
    if (this.lastResourceGather) this.lastResourceGather = { ...this.lastResourceGather, blockChanged: true };
    return this.checkPendingResourceGather();
  }

  checkPendingResourceGather() {
    const pending = this.pendingResourceGather;
    if (!pending || !pending.blockChanged) return false;
    const inventory = this.inventoryLedger?.playerInventory?.({ maxAgeMs: 10000 });
    if (!inventory || inventory.known !== true || inventory.fresh !== true ||
        inventory.fullSnapshotFresh !== true || inventory.registryKnown !== true ||
        inventory.unresolvedItemCount !== 0 || inventory.generation !== pending.inventoryGeneration ||
        !Number.isInteger(inventory.revision) || inventory.revision <= pending.inventoryRevision) return false;
    // A fresh full snapshot taken after the break is sufficient. Otherwise,
    // an authoritative incremental slot update may prove the post-start delta,
    // but only while the full baseline snapshot remains fresh.
    const fullSnapshotAfterStart = Number.isFinite(inventory.observedAt) &&
      inventory.observedAt > pending.startedAt;
    const incrementalItemAfterStart = Array.isArray(inventory.items) && inventory.items.some(item =>
      pending.candidates.includes(item?.itemName) && item.source === 'incremental' &&
      Number.isFinite(item.observedAt) && item.observedAt > pending.startedAt);
    if (!fullSnapshotAfterStart && !incrementalItemAfterStart) return false;
    const increases = pending.candidates.map(name => ({
      itemName: name, before: pending.baseline[name] ?? 0, after: sumItem(inventory, name)
    })).filter(item => item.after > item.before);
    if (!increases.length) return false;
    this.finishResourceGather('collected', 'server_block_change_and_inventory_increase_observed', increases);
    return true;
  }

  finishResourceGather(status, reason, inventoryDelta = []) {
    const pending = this.pendingResourceGather;
    if (!pending) return false;
    // Every non-success terminal path must release the server-side destroy intent.
    // abort() queues AbortDestroyBlock on the shared PlayerAuthInput tick stream.
    if (status !== 'collected') this.blockBreaker?.abort?.(reason);
    this.pendingResourceGather = null;
    if (pending.timer) clearTimeout(pending.timer);
    this.lastResourceGather = {
      status, reason, resource: pending.resource, blockName: pending.blockName,
      position: { ...pending.position }, targetSource: pending.targetSource ?? 'explicit_position',
      ...(pending.resumedAfterToolSelection ? { resumedAfterToolSelection: true } : {}),
      blockChanged: pending.blockChanged,
      inventoryVerified: status === 'collected', inventoryDelta: inventoryDelta.map(item => ({ ...item })),
      completedAt: this.clock()
    };
    return true;
  }

  cancelResourceGather(reason = 'cancelled') {
    if (this.pendingResourceGather) return this.finishResourceGather('stopped', reason);
    if (this.pendingResourceGatherIntent) {
      const intent = this.pendingResourceGatherIntent;
      this.pendingResourceGatherIntent = null;
      this.lastResourceGather = { status: 'stopped', reason,
        resource: intent.resource, position: { ...intent.position },
        targetSource: intent.targetSource, completedAt: this.clock() };
      if (this.pendingHotbarSelection?.networkId === intent.networkId)
        this.pendingHotbarSelection = null;
      return true;
    }
    return false;
  }

  selectHotbarItem(itemName) {
    this.hotbarSelectionSnapshot();
    if (typeof itemName !== 'string' || !/^minecraft:[a-z0-9_./-]{1,80}$/.test(itemName))
      return { status: 'rejected', reason: 'valid_item_name_required' };
    const inventory = this.layerThree?.hotbarItems?.();
    if (!inventory?.known || !Number.isFinite(inventory.observedAt) ||
        this.clock() - inventory.observedAt < 0 || this.clock() - inventory.observedAt > 10000)
      return { status: 'rejected', reason: 'fresh_hotbar_inventory_required' };
    if (this.pendingHotbarSelection && this.clock() - this.pendingHotbarSelection.requestedAt <= 5000)
      return { status: 'rejected', reason: 'hotbar_selection_pending' };
    const candidate = inventory.slots.find(item => item?.itemName === itemName && item.count > 0 &&
      Number.isInteger(item.networkId) && item.networkId > 0 &&
      Number.isInteger(item.slot) && item.slot >= 0 && item.slot <= 8);
    if (!candidate) return { status: 'rejected', reason: 'requested_item_not_in_hotbar' };
    if (this.selectedHotbarSlot === candidate.slot && this.lastEquipmentNetworkId === candidate.networkId &&
        Number.isFinite(this.lastEquipmentAt) && this.clock() - this.lastEquipmentAt <= 10000)
      return { status: 'ok', reason: 'requested_item_already_server_selected', itemName, selectedSlot: candidate.slot };
    if (typeof this.client.queue !== 'function')
      return { status: 'rejected', reason: 'bedrock_packet_queue_unavailable' };
    const pending = { primitive: 'selectHotbarItem', itemName, networkId: candidate.networkId,
      slot: candidate.slot, requestedAt: this.clock(), playerHotbarAckAt: null,
      status: 'awaiting_server_confirmation' };
    this.lastHotbarSelection = null;
    this.pendingHotbarSelection = pending;
    try { this.client.queue('player_hotbar', { selected_slot: candidate.slot, window_id: 0, select_slot: true }); }
    catch { this.pendingHotbarSelection = null; return { status: 'rejected', reason: 'hotbar_selection_packet_failed' }; }
    return { status: 'accepted', reason: 'hotbar_selection_sent_waiting_server_confirmation',
      itemName, selectedSlot: candidate.slot, awaitingServerConfirmation: true };
  }
  craftingTableSetupSnapshot() {
    if (!this.craftingTableSetup) return { status: 'idle', phase: 'idle', reason: 'no_crafting_table_setup' };
    const { leaseToken, ...publicState } = this.craftingTableSetup;
    return { ...publicState,
      position: this.craftingTableSetup.position ? { ...this.craftingTableSetup.position } : null };
  }
  startCraftingTableSetup(confirmed = false) {
    if (confirmed !== true) return { status: 'rejected', accepted: false, reason: 'confirmation_required' };
    if (this.hasOpenCraftingTable()) return { status: 'completed', accepted: true, verified: true, reason: 'crafting_table_session_already_open' };
    if (this.craftingTableSetup?.status === 'running') return { status: 'accepted', accepted: true, ...this.craftingTableSetupSnapshot() };
    if (this.closed || !this.spawned || this.playerGameMode !== 'survival' || this.itemStackNetManager !== true ||
        !this.positionUsable?.() || !this.inventoryLedger || !this.gameplayTransactions ||
        !this.survivalPlacement || !this.containerOpenExecutor)
      return { status: 'blocked', accepted: false, reason: 'verified_survival_world_and_table_setup_executors_required' };
    const inventory = this.inventoryLedger.playerInventory({ maxAgeMs: 10000 });
    if (!inventory?.known || !inventory.fresh || !inventory.fullSnapshotFresh ||
        inventory.registryKnown !== true || inventory.unresolvedItemCount !== 0 || inventory.slotCount !== 36)
      return { status: 'blocked', accepted: false, reason: 'fresh_resolved_36_slot_inventory_required' };
    const table = inventory.items.find(item => item.itemName === 'minecraft:crafting_table' && item.count > 0);
    if (!table || !Number.isInteger(table.slot) || table.slot < 0 || table.slot > 35)
      return { status: 'blocked', accepted: false, reason: 'crafted_crafting_table_with_server_slot_required' };
    const hotbar = inventory.items.filter(item => Number.isInteger(item.slot) && item.slot >= 0 && item.slot <= 8);
    const heldTable = hotbar.find(item => item.itemName === 'minecraft:crafting_table' && item.count > 0);
    const emptySlot = hotbar.find(item => item.empty === true || item.count === 0);
    const requestId = 'table-setup-' + Math.floor(this.clock()).toString(36) + '-' + Math.floor(Math.random() * 0xffffff).toString(36);
    const lease = this.skillCoordinator?.acquireActionLease?.('crafting_table_setup', {
      priority: 40, actionId: requestId, ttlMs: 15000
    });
    if (lease?.status !== 'acquired')
      return { status: 'rejected', accepted: false, reason: lease?.reason ?? 'skill_action_lease_unavailable' };
    this.craftingTableSetup = { status: 'running', phase: 'preparing_hotbar', reason: 'crafting_table_setup_started',
      requestId, leaseToken: lease.lease.token, startedAt: this.clock(), deadline: this.clock() + 45000, itemName: 'minecraft:crafting_table',
      sourceSlot: table.slot, hotbarSlot: heldTable?.slot ?? emptySlot?.slot ?? null, position: null,
      transferRequestId: null, displacementRequestId: null, displacedSlot: null,
      displacementInventorySlot: null, placementRequestId: null, openRequestId: null };
    this.skillCoordinator?.publish?.('skill.active', { skillId: 'setup_crafting_table',
      workflowId: requestId, status: 'running' }, { dimension: this.dimension, ttlMs: 15000, source: 'crafting_table_setup' });
    this.skillCoordinator?.emit?.('skill.started', { skillId: 'setup_crafting_table',
      workflowId: requestId, mode: 'manual_experimental' });
    if (heldTable) return this.beginCraftingTableSelection();
    if (emptySlot) return this.moveCraftingTableToHotbar(inventory, table.slot, emptySlot.slot, requestId + '-move');
    const selected = this.selectedHotbarSlot;
    const displaced = hotbar.find(item => item.slot !== selected && item.empty !== true && item.count > 0 &&
      Number.isInteger(item.networkId) && item.networkId > 0);
    const inventorySpace = inventory.items.find(item => Number.isInteger(item.slot) &&
      item.slot >= 9 && item.slot <= 35 && (item.empty === true || item.count === 0));
    if (!Number.isInteger(selected) || !displaced || !inventorySpace)
      return this.failCraftingTableSetup('free_inventory_slot_and_server_confirmed_hotbar_selection_required_to_rearrange_hotbar');
    this.craftingTableSetup.hotbarSlot = displaced.slot;
    this.craftingTableSetup.displacedSlot = displaced.slot;
    this.craftingTableSetup.displacementInventorySlot = inventorySpace.slot;
    const displacementId = requestId + '-free-slot';
    const moved = this.startCraftingTableTransfer(displaced.slot, inventorySpace.slot, displacementId, inventory, displaced.count);
    if (moved.status !== 'accepted') return this.failCraftingTableSetup(moved.reason ?? 'hotbar_displacement_transfer_failed');
    this.craftingTableSetup.displacementRequestId = displacementId;
    this.craftingTableSetup.phase = 'awaiting_hotbar_displacement';
    return { status: 'accepted', accepted: true, reason: 'moving_non_selected_hotbar_item_to_free_slot', awaitingServerConfirmation: true };
  }
  startCraftingTableTransfer(sourceSlot, destinationSlot, requestId, knownInventory = null, count = 1) {
    const inventory = knownInventory ?? this.inventoryLedger?.playerInventory?.({ maxAgeMs: 10000 });
    if (!inventory?.known || !inventory.fresh || !inventory.fullSnapshotFresh ||
        inventory.registryKnown !== true || inventory.unresolvedItemCount !== 0 || inventory.slotCount !== 36 ||
        !Number.isInteger(sourceSlot) || !Number.isInteger(destinationSlot) ||
        sourceSlot < 0 || sourceSlot > 35 || destinationSlot < 0 || destinationSlot > 35 ||
        !Number.isInteger(count) || count < 1 || count > 127)
      return { status: 'blocked', reason: 'fresh_resolved_player_inventory_required_for_hotbar_transfer' };
    const address = slot => ({ window_id: inventory.windowId, container: { ...inventory.container }, slot });
    return this.gameplayTransactions.startTransfer(requestId, address(sourceSlot), address(destinationSlot), count, true);
  }
  moveCraftingTableToHotbar(inventory, sourceSlot, destinationSlot, requestId) {
    const moved = this.startCraftingTableTransfer(sourceSlot, destinationSlot, requestId, inventory);
    if (moved.status !== 'accepted') return this.failCraftingTableSetup(moved.reason ?? 'crafting_table_hotbar_transfer_failed');
    this.craftingTableSetup.phase = 'awaiting_hotbar_transfer';
    this.craftingTableSetup.transferRequestId = requestId;
    this.craftingTableSetup.hotbarSlot = destinationSlot;
    return { status: 'accepted', accepted: true, reason: 'moving_crafting_table_to_hotbar', awaitingServerConfirmation: true };
  }
  beginCraftingTableSelection() {
    const state = this.craftingTableSetup;
    const result = this.selectHotbarItem('minecraft:crafting_table');
    if (result.status === 'ok') { state.phase = 'finding_placement_site'; return { status: 'accepted', accepted: true, reason: 'crafting_table_held_verified' }; }
    if (result.status !== 'accepted') return this.failCraftingTableSetup(result.reason ?? 'crafting_table_hotbar_selection_failed');
    state.phase = 'awaiting_hotbar_selection';
    return { status: 'accepted', accepted: true, reason: result.reason, awaitingServerConfirmation: true };
  }
  findCraftingTablePlacementSite() {
    if (!this.position || !Number.isInteger(this.dimension) || !this.positionUsable?.()) return null;
    const center = this.position, bx = Math.floor(center.x), by = Math.floor(center.y), bz = Math.floor(center.z);
    const candidates = [];
    for (let x = bx - 3; x <= bx + 3; x++) for (let z = bz - 3; z <= bz + 3; z++)
      for (let y = Math.max(-64, by - 2); y <= Math.min(318, by + 2); y++) {
        const support = this.terrain.blockObservation?.(this.dimension, x, y, z, 5000);
        const target = this.terrain.blockObservation?.(this.dimension, x, y + 1, z, 5000);
        if (support?.fresh !== true || target?.fresh !== true || target.name !== 'minecraft:air' ||
            this.terrain.kind?.(this.dimension, x, y, z) !== 'solid') continue;
        const distance = Math.hypot(x + 0.5 - center.x, y + 1.5 - center.y, z + 0.5 - center.z);
        if (!Number.isFinite(distance) || distance > 4.5 || distance < 1.0) continue;
        candidates.push({ support: { x, y, z }, target: { x, y: y + 1, z }, distance });
      }
    candidates.sort((a, b) => a.distance - b.distance || a.support.y - b.support.y ||
      a.support.x - b.support.x || a.support.z - b.support.z);
    return candidates[0] ?? null;
  }
  selectHotbarSlot(slot) {
    this.hotbarSelectionSnapshot();
    if (!Number.isInteger(slot) || slot < 0 || slot > 8)
      return { status: 'rejected', reason: 'valid_hotbar_slot_required' };
    const inventory = this.layerThree?.hotbarItems?.();
    if (!inventory?.known || !Number.isFinite(inventory.observedAt) ||
        this.clock() - inventory.observedAt < 0 || this.clock() - inventory.observedAt > 10000)
      return { status: 'rejected', reason: 'fresh_hotbar_inventory_required' };
    if (this.pendingHotbarSelection && this.clock() - this.pendingHotbarSelection.requestedAt <= 5000)
      return { status: 'rejected', reason: 'hotbar_selection_pending' };
    // A fresh full hotbar snapshot is dense on the wire. A slot omitted from
    // this sparse mirror is therefore empty, including after a server slot
    // update removes the last item from a previously populated slot.
    const candidate = inventory.slots.find(item => item?.slot === slot) ??
      { slot, empty: true, count: 0, networkId: 0 };
    if ((candidate.empty !== true && candidate.count !== 0) ||
        (Number.isInteger(candidate.networkId) && candidate.networkId !== 0))
      return { status: 'rejected', reason: 'server_observed_empty_hotbar_slot_required' };
    if (this.selectedHotbarSlot === slot && this.lastEquipmentNetworkId === 0 &&
        Number.isFinite(this.lastEquipmentAt) && this.clock() - this.lastEquipmentAt <= 10000)
      return { status: 'ok', reason: 'empty_hotbar_slot_already_server_selected', selectedSlot: slot };
    const pending = { primitive: 'selectHotbarSlot', itemName: null, networkId: 0,
      slot, requestedAt: this.clock(), playerHotbarAckAt: null, status: 'awaiting_server_confirmation' };
    this.lastHotbarSelection = null; this.pendingHotbarSelection = pending;
    try { this.client.queue('player_hotbar', { selected_slot: slot, window_id: 0, select_slot: true }); }
    catch { this.pendingHotbarSelection = null; return { status: 'rejected', reason: 'hotbar_selection_packet_failed' }; }
    return { status: 'accepted', reason: 'empty_hotbar_slot_selection_waiting_for_server',
      selectedSlot: slot, awaitingServerConfirmation: true };
  }
  startCraftingTableOpen() {
    const state = this.craftingTableSetup;
    if (!state || state.status !== 'running') return this.craftingTableSetupSnapshot();
    if (this.hasOpenCraftingTable())
      return this.completeCraftingTableSetup('crafting_table_placed_and_server_window_open_verified');
    const openRequestId = state.requestId + '-open';
    const opened = this.containerOpenExecutor.start(openRequestId, state.position, 1, true);
    if (opened.status !== 'accepted') return this.failCraftingTableSetup(opened.reason ?? 'crafting_table_open_rejected');
    state.openRequestId = openRequestId; state.phase = 'awaiting_open';
    return this.craftingTableSetupSnapshot();
  }
  prepareCraftingTableOpen() {
    const state = this.craftingTableSetup;
    const hotbar = this.layerThree?.hotbarItems?.();
    if (!hotbar?.known || !Number.isFinite(hotbar.observedAt) ||
        this.clock() - hotbar.observedAt < 0 || this.clock() - hotbar.observedAt > 10000)
      return this.failCraftingTableSetup('fresh_hotbar_required_after_table_placement');
    const selected = hotbar.slots.find(item => item?.slot === this.selectedHotbarSlot);
    const selectionFresh = Number.isFinite(this.lastEquipmentAt) && this.clock() >= this.lastEquipmentAt &&
      this.clock() - this.lastEquipmentAt <= 10000;
    if (selected && selectionFresh && this.lastEquipmentSlot === selected.slot &&
        this.lastEquipmentNetworkId === selected.networkId && selected.count > 0)
      return this.startCraftingTableOpen();
    const candidate = hotbar.slots.find(item => item?.count > 0 && typeof item.itemName === 'string') ??
      hotbar.slots.find(item => item?.empty === true || item?.count === 0) ??
      Array.from({ length: 9 }, (_, slot) => slot).find(slot =>
        !hotbar.slots.some(item => item?.slot === slot));
    if (candidate == null) return this.failCraftingTableSetup('server_observed_hotbar_slot_required_to_open_table');
    const candidateSlot = typeof candidate === 'number' ? candidate : candidate.slot;
    const candidateCount = typeof candidate === 'number' ? 0 : candidate.count;
    const candidateItemName = typeof candidate === 'number' ? '' : candidate.itemName;
    const candidateNetworkId = typeof candidate === 'number' ? 0 : candidate.networkId;
    const result = candidateCount > 0
      ? this.selectHotbarItem(candidateItemName) : this.selectHotbarSlot(candidateSlot);
    if (result.status === 'ok') return this.startCraftingTableOpen();
    if (result.status !== 'accepted') return this.failCraftingTableSetup(result.reason ?? 'open_hand_selection_failed');
    state.expectedOpenHandSlot = candidateSlot;
    state.expectedOpenHandNetworkId = candidateCount > 0 ? candidateNetworkId : 0;
    state.phase = 'awaiting_open_hand_selection';
    return this.craftingTableSetupSnapshot();
  }

  tickCraftingTableSetup() {
    const state = this.craftingTableSetup;
    if (!state || state.status !== 'running') return this.craftingTableSetupSnapshot();
    if (this.closed || !this.spawned || this.clock() > state.deadline)
      return this.failCraftingTableSetup(this.closed || !this.spawned ? 'bedrock_world_session_unavailable' : 'crafting_table_setup_timeout');
    const leaseHeartbeat = this.skillCoordinator?.heartbeatActionLease?.(
      'crafting_table_setup', state.leaseToken, 15000);
    if (leaseHeartbeat?.status !== 'renewed')
      return this.failCraftingTableSetup(leaseHeartbeat?.reason ?? 'crafting_table_action_lease_lost');
    if (state.phase === 'awaiting_hotbar_displacement') {
      const tx = this.gameplayTransactions.snapshot().last;
      if (tx?.requestId === state.displacementRequestId && tx.status === 'ok' && tx.postconditionVerified === true) {
        const inventory = this.inventoryLedger.playerInventory({ maxAgeMs: 10000 });
        const table = inventory.items.find(item => item.itemName === state.itemName && item.count > 0);
        const destination = inventory.items.find(item => item.slot === state.hotbarSlot);
        if (!table || destination?.empty !== true)
          return this.failCraftingTableSetup('fresh_inventory_did_not_confirm_freed_hotbar_slot');
        return this.moveCraftingTableToHotbar(inventory, table.slot, state.hotbarSlot, state.requestId + '-move');
      }
      if (!this.gameplayTransactions.snapshot().pending && tx?.requestId === state.displacementRequestId && tx.status !== 'ok')
        return this.failCraftingTableSetup(tx.reason ?? 'hotbar_displacement_not_verified');
      return this.craftingTableSetupSnapshot();
    }
    if (state.phase === 'awaiting_hotbar_transfer') {
      const tx = this.gameplayTransactions.snapshot().last;
      if (tx?.requestId === state.transferRequestId && tx.status === 'ok' && tx.postconditionVerified === true)
        return this.beginCraftingTableSelection();
      if (!this.gameplayTransactions.snapshot().pending && tx?.requestId === state.transferRequestId && tx.status !== 'ok')
        return this.failCraftingTableSetup(tx.reason ?? 'crafting_table_hotbar_transfer_not_verified');
      return this.craftingTableSetupSnapshot();
    }
    if (state.phase === 'awaiting_hotbar_selection') {
      const selection = this.hotbarSelectionSnapshot().last;
      if (selection?.status === 'verified' && selection.itemName === state.itemName && selection.slot === state.hotbarSlot)
        state.phase = 'finding_placement_site';
      else if (['timed_out', 'invalidated'].includes(selection?.status))
        return this.failCraftingTableSetup(selection.reason ?? 'crafting_table_selection_not_verified');
      else return this.craftingTableSetupSnapshot();
    }
    if (state.phase === 'finding_placement_site') {
      const site = this.findCraftingTablePlacementSite();
      if (!site) return this.failCraftingTableSetup('fresh_safe_support_and_air_target_not_found');
      const placementRequestId = state.requestId + '-place';
      const placed = this.survivalPlacement.start(
        placementRequestId, site.support, 1, true, state.itemName
      );
      if (placed.status !== 'accepted') return this.failCraftingTableSetup(placed.reason ?? 'crafting_table_placement_rejected');
      state.position = site.target; state.placementRequestId = placementRequestId; state.phase = 'awaiting_placement';
      return this.craftingTableSetupSnapshot();
    }
    if (state.phase === 'awaiting_placement') {
      const placement = this.survivalPlacement.snapshot().last;
      if (placement?.requestId === state.placementRequestId && placement.status === 'ok' &&
          placement.serverBlockVerified === true && placement.serverInventoryVerified === true &&
          this.terrain.blockName(this.dimension, state.position.x, state.position.y, state.position.z) === state.itemName) {
        return this.prepareCraftingTableOpen();
      } else if (placement?.requestId === state.placementRequestId && placement.status !== 'ok' &&
          !this.survivalPlacement.snapshot().pending)
        return this.failCraftingTableSetup(placement.reason ?? 'crafting_table_placement_not_verified');
      return this.craftingTableSetupSnapshot();
    }
    if (state.phase === 'awaiting_open_hand_selection') {
      const selection = this.hotbarSelectionSnapshot().last;
      if (selection?.status === 'verified' && selection.slot === state.expectedOpenHandSlot &&
          selection.networkId === state.expectedOpenHandNetworkId &&
          this.lastEquipmentNetworkId === state.expectedOpenHandNetworkId)
        return this.startCraftingTableOpen();
      if (['timed_out', 'invalidated'].includes(selection?.status))
        return this.failCraftingTableSetup(selection.reason ?? 'server_open_hand_selection_not_verified');
      return this.craftingTableSetupSnapshot();
    }
    if (state.phase === 'awaiting_open') {
      const opened = this.containerOpenExecutor.snapshot().last;
      if (this.hasOpenCraftingTable() && opened?.requestId === state.openRequestId &&
          opened.status === 'ok' && opened.serverOpenVerified === true) {
        return this.completeCraftingTableSetup('crafting_table_placed_and_server_window_open_verified');
      }
      if (opened?.requestId === state.openRequestId && opened.status !== 'ok' &&
          !this.containerOpenExecutor.snapshot().pending)
        return this.failCraftingTableSetup(opened.reason ?? 'crafting_table_open_not_verified');
    }
    return this.craftingTableSetupSnapshot();
  }
  completeCraftingTableSetup(reason = 'crafting_table_placed_and_server_window_open_verified') {
    const state = this.craftingTableSetup;
    if (!state) return this.craftingTableSetupSnapshot();
    state.status = 'completed'; state.phase = 'verified'; state.verified = true;
    state.reason = String(reason).slice(0, 120); state.completedAt = this.clock();
    if (state.leaseToken) {
      this.skillCoordinator?.releaseActionLease?.('crafting_table_setup', state.leaseToken, 'server_verified');
      state.leaseToken = null;
    }
    const position = state.position ? { ...state.position } : null;
    this.skillCoordinator?.publish?.('crafting.table.open', { position, verified: true },
      { dimension: this.dimension, ttlMs: 15000, source: 'server_container_open' });
    this.skillCoordinator?.recordOutcome?.('setup_crafting_table', 'verified', {
      dimension: this.dimension, position
    });
    this.skillCoordinator?.emit?.('skill.completed', { skillId: 'setup_crafting_table',
      workflowId: state.requestId, verified: true });
    return this.craftingTableSetupSnapshot();
  }
  failCraftingTableSetup(reason) {
    if (!this.craftingTableSetup) return { status: 'blocked', reason };
    const state = this.craftingTableSetup;
    // A timeout or failed phase must release only transactions owned by this
    // table-setup workflow, even when the phase has already become terminal.
    const pendingTransferId = this.gameplayTransactions?.snapshot?.()?.pending?.requestId;
    if (pendingTransferId && [state.transferRequestId, state.displacementRequestId].includes(pendingTransferId))
      this.gameplayTransactions.cancel(reason ?? 'crafting_table_setup_failed');
    const placementRequestId = this.survivalPlacement?.snapshot?.()?.pending?.requestId;
    if (placementRequestId && placementRequestId === state.placementRequestId)
      this.survivalPlacement?.cancel?.(reason ?? 'crafting_table_setup_failed');
    const openRequestId = this.containerOpenExecutor?.snapshot?.()?.pending?.requestId;
    if (openRequestId && openRequestId === state.openRequestId)
      this.containerOpenExecutor?.cancel?.(reason ?? 'crafting_table_setup_failed');
    state.status = 'blocked'; state.phase = 'blocked';
    state.reason = String(reason || 'crafting_table_setup_failed').slice(0, 120);
    state.completedAt = this.clock();
    if (state.leaseToken) {
      this.skillCoordinator?.releaseActionLease?.('crafting_table_setup', state.leaseToken, state.reason);
      state.leaseToken = null;
    }
    const interrupted = /cancel|session|dimension|player_died|user_stopped/i.test(state.reason);
    this.skillCoordinator?.recordOutcome?.('setup_crafting_table', interrupted ? 'interrupted' : 'failed', {
      dimension: this.dimension, reason: state.reason
    });
    this.skillCoordinator?.emit?.(interrupted ? 'skill.interrupted' : 'skill.failed', {
      skillId: 'setup_crafting_table', workflowId: state.requestId, reason: state.reason
    });
    return this.craftingTableSetupSnapshot();
  }
  cancelCraftingTableSetup(reason = 'cancelled') {
    if (!this.craftingTableSetup || this.craftingTableSetup.status !== 'running') return false;
    this.failCraftingTableSetup(reason);
    return true;
  }

  hasOpenCraftingTable() {
    if (!this.spawned || this.closed || !Number.isInteger(this.dimension) ||
        !this.containerSessions || !this.terrain || !finitePosition(this.position)) return false;
    return this.containerSessions.snapshot().open.some(entry => {
      if (entry?.type !== 1 || entry.dimension !== this.dimension || !entry.position ||
          Math.hypot(this.position.x - (entry.position.x + 0.5),
            this.position.y - (entry.position.y + 0.5),
            this.position.z - (entry.position.z + 0.5)) > 4.75) return false;
      const age = this.terrain.observationAge?.(this.dimension,
        entry.position.x, entry.position.y, entry.position.z);
      return Number.isFinite(age) && age >= 0 && age <= 10000 &&
        this.terrain.blockName(this.dimension, entry.position.x,
          entry.position.y, entry.position.z) === 'minecraft:crafting_table';
    });
  }
  startCraftRecipe(raw, args) {
    if (this.closed || !this.spawned) return { status: 'rejected', reason: 'bedrock_world_not_ready' };
    if (this.itemStackNetManager !== true)
      return { status: 'rejected', reason: 'server_authoritative_inventory_not_negotiated' };
    if (this.pendingCraft || this.stackRequests.snapshot().pending)
      return { status: 'rejected', reason: 'craft_transaction_busy' };
    const resultItem = typeof args.resultItem === 'string' ? args.resultItem.trim().toLowerCase() : '';
    const timesCrafted = args.timesCrafted ?? 1;
    const recipeId = typeof args.recipeId === 'string' ? args.recipeId : undefined;
    const inventory = this.inventoryLedger?.playerInventory?.({ maxAgeMs: 10000 });
    const plan = this.recipeCatalog?.resolve(resultItem, inventory, {
      recipeId, timesCrafted, craftingTableOpen: this.hasOpenCraftingTable()
    });
    if (plan?.status !== 'ready')
      return { status: plan?.status === 'blocked' ? 'blocked' : 'rejected',
        reason: plan?.reason ?? 'bedrock_recipe_catalog_unavailable',
        ...(Array.isArray(plan?.missing) ? { missing: plan.missing } : {}) };
    const pending = {
      requestId: raw.requestId, recipe: plan.recipe, resultItem,
      timesCrafted: plan.timesCrafted, outputExpected: plan.outputExpected,
      outputBefore: plan.outputBefore, ingredientBefore: plan.ingredientBefore,
      inventoryRevision: plan.inventoryRevision, inventoryGeneration: plan.inventoryGeneration,
      acknowledged: false, acknowledgedAt: null, postconditionVerifiedAt: null,
      startedAt: this.clock(), timer: null
    };
    this.pendingCraft = pending;
    this.lastCraft = {
      requestId: pending.requestId,
      status: 'awaiting_server_confirmation', reason: 'craft_recipe_request_sent',
      recipeId: pending.recipe.id, resultItem, timesCrafted: pending.timesCrafted,
      outputExpected: pending.outputExpected, serverAcknowledged: false, inventoryVerified: false
    };
    pending.timer = setTimeout(() => {
      if (this.pendingCraft === pending) this.finishCraft('rejected', 'craft_inventory_postcondition_timeout');
    }, 8000);
    pending.timer.unref?.();
    this.stackRequests.send([{
      type_id: 'craft_recipe',
      recipe_network_id: pending.recipe.networkId,
      times_crafted: pending.timesCrafted
    }], { timeoutMs: 5000 }).then(() => {
      if (this.pendingCraft !== pending) return;
      pending.acknowledged = true;
      pending.acknowledgedAt = this.clock();
      this.lastCraft = { ...this.lastCraft, serverAcknowledged: true };
      this.checkPendingCraft();
    }).catch(error => {
      if (this.pendingCraft !== pending) return;
      const reason = error?.outcome === 'server_rejected' ? 'bedrock_craft_rejected_by_server'
        : error?.outcome === 'unsupported' ? 'server_authoritative_inventory_unavailable'
          : error?.outcome === 'timeout' ? 'bedrock_craft_response_timeout'
            : 'bedrock_craft_request_failed';
      this.finishCraft('rejected', reason);
    });
    return { status: 'accepted', reason: 'bedrock_craft_recipe_request_queued',
      primitive: 'craftRecipe', recipeId: pending.recipe.id, resultItem,
      timesCrafted: pending.timesCrafted, awaitingServerConfirmation: true };
  }

  checkPendingCraft() {
    const pending = this.pendingCraft;
    if (!pending) return false;
    const inventory = this.inventoryLedger?.playerInventory?.({ maxAgeMs: 10000 });
    if (!inventory || inventory.known !== true || inventory.fresh !== true ||
        inventory.fullSnapshotFresh !== true || inventory.generation !== pending.inventoryGeneration ||
        !Number.isInteger(inventory.revision) || inventory.revision <= pending.inventoryRevision) return false;
    const outputAfter = sumItem(inventory, pending.resultItem);
    const outputVerified = outputAfter >= pending.outputBefore + pending.outputExpected;
    const ingredientsVerified = pending.recipe.ingredients.every(item =>
      sumItem(inventory, item.name) <= (pending.ingredientBefore[item.name] ?? 0) -
        item.count * pending.timesCrafted);
    if (!outputVerified || !ingredientsVerified) return false;
    pending.inventoryVerified = true;
    pending.postconditionVerifiedAt = this.clock();
    if (pending.acknowledged) {
      this.finishCraft('ok', 'craft_response_and_inventory_verified', inventory);
      return true;
    }
    return false;
  }

  finishCraft(status, reason, inventory = null) {
    const pending = this.pendingCraft;
    if (!pending) return false;
    this.pendingCraft = null;
    if (pending.timer) clearTimeout(pending.timer);
    const completedAt = this.clock();
    const detail = {
      requestId: pending.requestId,
      status, reason, recipeId: pending.recipe.id, resultItem: pending.resultItem,
      timesCrafted: pending.timesCrafted, outputExpected: pending.outputExpected,
      serverAcknowledged: pending.acknowledged === true,
      inventoryVerified: status === 'ok',
      inventoryRevision: inventory?.revision ?? null,
      inputReceivedAt: pending.startedAt,
      serverAckAt: pending.acknowledgedAt,
      postconditionVerifiedAt: status === 'ok' ? pending.postconditionVerifiedAt ?? completedAt : null,
      completedAt
    };
    this.lastCraft = detail;
    const actionTiming = pending.requestId ? this.actionTimeManager.complete(pending.requestId, {
      status, serverConfirmed: status === 'ok', serverAckAt: pending.acknowledgedAt ?? undefined,
      completedAt: detail.completedAt
    }) : null;
    if (this.lastReceipt?.requestId === pending.requestId) {
      const receipt = { ...this.lastReceipt, status, reason, crafting: detail,
        diagnostics: { ...(this.lastReceipt.diagnostics ?? {}),
          serverAckAt: detail.serverAckAt,
          postconditionVerifiedAt: detail.postconditionVerifiedAt,
          serverConfirmed: status === 'ok', serverAcknowledged: pending.acknowledged === true,
          postconditionVerified: status === 'ok' },
        awaitingServerConfirmation: false, ...(actionTiming ? { actionTiming } : {}) };
      this.lastReceipt = receipt;
      if (this.receiptPath) {
        try { atomicJson(this.receiptPath, receipt); } catch {}
      }
    }
    return true;
  }

  cancelPendingCraft(reason = 'cancelled') {
    return this.finishCraft('rejected', reason);
  }

  tickLearning() {
    // A failure in one scheduler must not starve the other. The ODYSSEY craft
    // runner has its own request correlation and only advances on server proof.
    let failed = false;
    try { tickBedrockSkillEcosystem(this); } catch { failed = true; }
    let dependencyOwnsTableTick = false;
    try {
      const dependencyBeforeTick = snapshotBedrockOdysseyDependencyWorkflow(this);
      tickBedrockOdysseyDependencyWorkflow(this);
      dependencyOwnsTableTick = dependencyBeforeTick?.status === 'running' &&
        dependencyBeforeTick?.activeStep?.skillId === 'prepare_crafting_table_session';
    } catch { failed = true; }
    // The dependency engine advances the setup machine itself while it owns
    // this step. Direct setup runs are advanced here only when no dependency
    // step already ticked it, preventing two transitions in one control cycle.
    if (!dependencyOwnsTableTick) {
      try { this.tickCraftingTableSetup(); } catch { failed = true; }
    }
    try { this.automaticMode?.tick?.(); } catch { failed = true; }
    this.learningTickStatus = failed
      ? { state: 'error', reason: 'learning_or_odyssey_tick_failed' }
      : { state: 'healthy', reason: 'runtime_tick_ok' };
  }
  pollManualInput() {
    if (this.closed || !this.manualInputPath || !this.movement) return;
    let state;
    try {
      if (statSync(this.manualInputPath).size > MAX_COMMAND_BYTES) {
        this.movement.releaseManual?.();
        if (this.manualActionLeaseToken) {
          getBedrockSkillCoordinator(this).releaseActionLease(
            'manual_control', this.manualActionLeaseToken, 'manual_input_too_large');
          this.manualActionLeaseToken = null;
        }
        this.lastManualInputRequestId = null;
        this.manualInputState = { active: false, status: 'rejected', reason: 'manual_input_too_large', expiresAt: null };
        this.lastManualInputFingerprint = null;
        return;
      }
      state = JSON.parse(readFileSync(this.manualInputPath, 'utf8'));
    } catch (error) {
      const wasActive = this.manualInputState?.active === true || !!this.manualActionLeaseToken;
      // A missing mailbox is normal before the first touch, but after a hold
      // has been accepted it means the owner disappeared. Fail closed instead
      // of leaving the previous direction active until the hold timer expires.
      if (error.code === 'ENOENT' && !wasActive) return;
      const reason = error.code === 'ENOENT'
        ? 'manual_input_missing' : 'manual_input_read_failed';
      this.movement.releaseManual?.();
      if (this.manualActionLeaseToken) {
        getBedrockSkillCoordinator(this).releaseActionLease(
          'manual_control', this.manualActionLeaseToken, reason);
        this.manualActionLeaseToken = null;
      }
      this.lastManualInputRequestId = null;
      this.lastManualInputFingerprint = null;
      this.manualInputState = { active: false, status: 'rejected', reason, expiresAt: null };
      return;
    }
    if (!state || state.version !== 'minepilot.manual-input.v1' ||
        typeof state.requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(state.requestId)) {
      this.movement.releaseManual?.();
      if (this.manualActionLeaseToken) {
        getBedrockSkillCoordinator(this).releaseActionLease(
          'manual_control', this.manualActionLeaseToken, 'invalid_manual_input');
        this.manualActionLeaseToken = null;
      }
      this.lastManualInputRequestId = null;
      this.lastManualInputFingerprint = null;
      this.manualInputState = { active: false, status: 'rejected', reason: 'invalid_manual_input', expiresAt: null };
      return;
    }
    const requestId = state.requestId;
    if (state.active !== true) {
      if (requestId !== this.lastManualInputRequestId || this.manualInputState.active ||
          this.manualActionLeaseToken) {
        this.movement.releaseManual?.();
        if (this.manualActionLeaseToken) {
          getBedrockSkillCoordinator(this).releaseActionLease(
            'manual_control', this.manualActionLeaseToken, 'manual_control_released');
          this.manualActionLeaseToken = null;
        }
        this.lastManualInputRequestId = requestId;
        this.lastManualInputFingerprint = null;
        this.manualInputState = { active: false, status: 'idle', reason: 'manual_control_released', expiresAt: null };
      }
      return;
    }
    const expiresAt = state.expiresAt;
    if (!Number.isFinite(expiresAt) || expiresAt <= this.clock()) {
      if (requestId !== this.lastManualInputRequestId || this.manualInputState.active ||
          this.manualActionLeaseToken) {
        this.movement.releaseManual?.();
        if (this.manualActionLeaseToken) {
          getBedrockSkillCoordinator(this).releaseActionLease(
            'manual_control', this.manualActionLeaseToken, 'manual_input_expired');
          this.manualActionLeaseToken = null;
        }
        this.lastManualInputRequestId = requestId;
        this.lastManualInputFingerprint = null;
        this.manualInputState = { active: false, status: 'expired', reason: 'manual_input_expired', expiresAt: null };
      }
      return;
    }

    const fingerprint = JSON.stringify({
      mode: state.mode, ticks: state.ticks, motionX: state.motionX, motionY: state.motionY,
      jump: state.jump === true, sprint: state.sprint === true, sneak: state.sneak === true
    });
    const sameRequest = requestId === this.lastManualInputRequestId;
    const sameInput = fingerprint === this.lastManualInputFingerprint;

    // The mailbox is a held-state channel. Repeated reads of an unchanged,
    // accepted request are keepalives, not new gameplay actions. Renew both
    // the physics hold and its shared action lease without replaying movement.
    if (sameRequest && sameInput && this.manualInputState.status === 'accepted') {
      let refreshed = null;
      const expectsActiveHold = Math.hypot(Number(state.motionX) || 0, Number(state.motionY) || 0) > 0.01 ||
        state.jump === true || state.sprint === true || state.sneak === true ||
        ['forward', 'backward', 'strafe_left', 'strafe_right'].includes(state.mode);
      if (typeof this.movement.refreshManualHold === 'function') {
        refreshed = this.movement.refreshManualHold(this, { requireActive: expectsActiveHold });
      } else if (this.manualActionLeaseToken) {
        refreshed = getBedrockSkillCoordinator(this).heartbeatActionLease(
          'manual_control', this.manualActionLeaseToken, 1500);
      }
      if (refreshed?.status === 'rejected' || refreshed?.status === 'expired') {
        this.movement.releaseManual?.();
        if (this.manualActionLeaseToken) {
          getBedrockSkillCoordinator(this).releaseActionLease(
            'manual_control', this.manualActionLeaseToken, 'manual_keepalive_failed');
          this.manualActionLeaseToken = null;
        }
        this.manualInputState = { active: true, status: 'waiting',
          reason: refreshed.reason ?? 'manual_keepalive_failed', expiresAt };
        return;
      }
      this.manualInputState = { ...this.manualInputState, active: true,
        status: 'accepted', reason: 'manual_hold_refreshed', expiresAt };
      return;
    }

    const samePendingInput = sameRequest && sameInput &&
      this.manualInputState.status === 'waiting';
    if (sameRequest && !sameInput && this.manualInputState.status !== 'waiting') {
      this.manualInputState = { active: false, status: 'rejected',
        reason: 'manual_input_request_id_reused', expiresAt: null };
      this.movement.releaseManual?.();
      if (this.manualActionLeaseToken) {
        getBedrockSkillCoordinator(this).releaseActionLease(
          'manual_control', this.manualActionLeaseToken, 'manual_input_request_id_reused');
        this.manualActionLeaseToken = null;
      }
      this.lastManualInputFingerprint = null;
      return;
    }
    if (sameRequest && !samePendingInput && this.manualInputState.status !== 'waiting') return;
    if (samePendingInput && this.movement.capability?.(this) !== 'ready') return;

    const movementStartPosition = finitePosition(this.position) ? { ...this.position } : null;
    this.actionTimeManager.begin(requestId, 'manual_move');
    const result = this.execute({
      version: 'minepilot.gameplay.v1', requestId, action: 'manual_move', confirmed: true,
      mode: state.mode, ticks: state.ticks,
      motionX: state.motionX, motionY: state.motionY,
      jump: state.jump === true, sprint: state.sprint === true, sneak: state.sneak === true
    });
    const waiting = result?.status === 'rejected' &&
      ['movement_unavailable', 'terrain_not_fully_observed', 'physics_data_unavailable'].includes(result.reason);
    if (result?.status === 'accepted' || result?.status === 'ok') {
      const dispatchedAt = this.clock();
      this.actionTimeManager.markDispatched(requestId, dispatchedAt);
      this.pendingManualMovement = { requestId, dispatchedAt, startPosition: movementStartPosition };
      const movementSnapshot = this.movement?.snapshot?.() ?? null;
      if (movementSnapshot && Number.isFinite(movementSnapshot.lastServerAckAt) &&
          movementSnapshot.lastServerAckAt > dispatchedAt && finitePosition(this.position))
        this.confirmPendingManualMovement(this.position, movementSnapshot.lastServerAckAt);
    } else {
      this.actionTimeManager.complete(requestId, {
        status: waiting ? 'waiting' : (result?.status ?? 'rejected'), serverConfirmed: false
      });
    }
    this.lastManualInputRequestId = requestId;
    this.lastManualInputFingerprint = fingerprint;
    this.manualInputState = {
      active: true,
      status: waiting ? 'waiting' : (result?.status ?? 'rejected'),
      reason: typeof result?.reason === 'string' ? result.reason : 'manual_input_result_unavailable',
      expiresAt
    };
  }

  pollVisualObservation() {
    if (this.closed || !this.visualObservationPath || !this.runtimeExtensions?.ingestVisualBatch) return null;
    let raw;
    try {
      if (statSync(this.visualObservationPath).size > 24 * 1024) {
        unlinkSync(this.visualObservationPath);
        this.runtimeExtensions?.recordSystem?.('visual_observation_rejected', { reason: 'payload_too_large' });
        return null;
      }
      raw = readFileSync(this.visualObservationPath, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') this.runtimeExtensions?.recordSystem?.('visual_observation_error', { reason: 'read_failed' });
      return null;
    }
    let batch;
    try { batch = JSON.parse(raw); } catch {
      this.runtimeExtensions?.recordSystem?.('visual_observation_rejected', { reason: 'invalid_json' });
      return null;
    }
    if (!Number.isSafeInteger(batch?.sequence) || batch.sequence <= this.lastVisualSequence) return null;
    // Consume a sequence once even if the payload is rejected, so a malformed
    // or unsupported observation cannot be reparsed on every control tick.
    this.lastVisualSequence = batch.sequence;
    let serverEntities = [];
    try {
      serverEntities = this.runtimeExtensions?.world?.nearestEntities?.(this.position, {
        dimension: this.dimension, radius: 64, limit: 32
      }) ?? [];
    } catch {
      // Packet-world lookup failure must not interrupt the gameplay bridge.
      serverEntities = [];
    }
    let result;
    try {
      result = this.runtimeExtensions.ingestVisualBatch(batch, {
        yaw: this.yaw, position: this.position, serverEntities
      });
    } catch {
      this.runtimeExtensions?.recordSystem?.('visual_observation_error', { reason: 'ingest_failed' });
      return null;
    }
    if (result?.status === 'accepted') {
      this.lastVisualDecision = result.decision ?? { action: 'none', reason: 'decision_unavailable' };
      if (this.lastVisualDecision.action === 'stop_autonomous_motion') {
        const movement = this.movement?.snapshot?.() ?? {};
        if (movement.manualOverrideActive !== true && this.manualInputState?.active !== true) {
          // A visual threat is a hard autonomous safety stop, not a planner
          // suggestion. Stop every autonomous owner before releasing the
          // Bedrock input queue. Human joystick ownership is checked above.
          try { this.missionCoordinator?.stop?.(this, 'visual_close_hostile_safety_hold'); } catch {}
          try { stopLocalAutopilot(this, 'visual_close_hostile_safety_hold'); } catch {}
          try { this.autonomy?.stop?.('visual_close_hostile_safety_hold'); } catch {}
          try { this.gameplayAgent?.stop?.('visual_close_hostile_safety_hold'); } catch {}
          try { this.addonNavigation?.emergencyStop?.(); } catch {}
          try { this.movement?.stopPresence?.('visual_close_hostile_safety_hold'); } catch {}
        }
      }
      return result;
    }
    this.runtimeExtensions?.recordSystem?.('visual_observation_rejected', {
      reason: String(result?.reason ?? 'unknown').slice(0, 64)
    });
    return result ?? null;
  }

  pollSceneSegmentation() {
    if (this.closed || !this.segmentationObservationPath ||
        typeof this.runtimeExtensions?.ingestSegmentationBatch !== 'function') return null;
    let raw;
    try {
      if (statSync(this.segmentationObservationPath).size > 12 * 1024) {
        unlinkSync(this.segmentationObservationPath);
        this.runtimeExtensions?.recordSystem?.('scene_segmentation_rejected', { reason: 'payload_too_large' });
        return null;
      }
      raw = readFileSync(this.segmentationObservationPath, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT')
        this.runtimeExtensions?.recordSystem?.('scene_segmentation_error', { reason: 'read_failed' });
      return null;
    }
    let batch;
    try { batch = JSON.parse(raw); }
    catch {
      try { unlinkSync(this.segmentationObservationPath); } catch {}
      this.runtimeExtensions?.recordSystem?.('scene_segmentation_rejected', { reason: 'invalid_json' });
      return null;
    }
    if (!Number.isSafeInteger(batch?.sequence) || batch.sequence <= this.lastSegmentationSequence) return null;
    this.lastSegmentationSequence = batch.sequence;
    try {
      const result = this.runtimeExtensions.ingestSegmentationBatch(batch);
      if (result?.status !== 'accepted')
        this.runtimeExtensions?.recordSystem?.('scene_segmentation_rejected', {
          reason: String(result?.reason ?? 'unknown').slice(0, 64)
        });
      return result ?? null;
    } catch {
      this.runtimeExtensions?.recordSystem?.('scene_segmentation_error', { reason: 'ingest_failed' });
      return null;
    }
  }

  poll() {
    if (this.closed) return;
    this.pollVisualObservation();
    this.pollSceneSegmentation();
    this.pollManualInput();
    this.expirePendingManualMovement();
    if (!this.commandPath || !this.receiptPath) return;
    let data;
    try {
      if (statSync(this.commandPath).size > MAX_COMMAND_BYTES) {
        unlinkSync(this.commandPath);
        return;
      }
      data = readFileSync(this.commandPath, 'utf8');
      unlinkSync(this.commandPath);
    } catch (error) {
      if (error.code !== 'ENOENT') this.lastReceipt = { status: 'rejected', reason: 'inbox_error' };
      return;
    }
    let command;
    try { command = JSON.parse(data); }
    catch { command = null; }
    // agent_start performs its own tick before replacing the current task.
    // All other commands share the normal single 100 ms runtime tick.
    const requestId = typeof command?.requestId === 'string' ? command.requestId : '';
    const inputReceivedAt = this.clock();
    const timingAction = command?.action === 'odyssey_execute'
      ? ({ placeBlock: 'place_block', breakBlock: 'break_block', craftRecipe: 'craft_recipe',
          openContainer: 'open_container', useItem: 'interact_with_block',
          equipItem: 'equip_item', dropItem: 'drop_item', transferItems: 'inventory_transfer',
          consumeFood: 'eat_food', attack: 'attack' }[command?.primitive] ?? command?.primitive)
      : command?.action;
    if (requestId) this.actionTimeManager.begin(requestId, timingAction);
    const movementStartPosition = command?.action === 'manual_move' && finitePosition(this.position)
      ? { ...this.position } : null;
    let recoveryStart = null;
    try { recoveryStart = this.runtimeExtensions?.beginAction?.(command, this) ?? null; }
    catch { this.runtimeExtensions?.recordSystem?.('action_recovery', { reason: 'action_recovery_begin_failed' }); }
    let result;
    try {
      result = recoveryStart && ['blocked','rejected'].includes(recoveryStart.status)
        ? recoveryStart : this.execute(command);
    } catch (error) {
      // A malformed primitive or adapter exception must fail this receipt, not
      // tear down the recurring IPC/control loop. Delivery remains ambiguous.
      result = { status: 'failed', reason: 'command_exception',
        errorName: ['TypeError','RangeError','SyntaxError','AbortError'].includes(error?.name)
          ? error.name : 'Error' };
      try { this.runtimeExtensions?.recordSystem?.('action_recovery', { reason: 'command_exception' }); } catch {}
    }
    const dispatchedAt = this.clock();
    if (requestId) this.actionTimeManager.markDispatched(requestId, dispatchedAt);
    if (command?.action === 'manual_move' && requestId &&
        (result.status === 'accepted' || result.status === 'ok')) {
      this.pendingManualMovement = { requestId, dispatchedAt, startPosition: movementStartPosition };
      const movementSnapshot = this.movement?.snapshot?.() ?? null;
      if (movementSnapshot && Number.isFinite(movementSnapshot.lastServerAckAt) &&
          movementSnapshot.lastServerAckAt > dispatchedAt &&
          finitePosition(this.position)) this.confirmPendingManualMovement(this.position, movementSnapshot.lastServerAckAt);
    }
    try { this.runtimeExtensions?.recordCommand?.(command, result); }
    catch { try { this.runtimeExtensions?.recordSystem?.('action_recovery', { reason: 'command_diagnostic_write_failed' }); } catch {} }
    const completedPlacement = command?.action === 'odyssey_execute' && command?.primitive === 'placeBlock' &&
      this.lastBlockPlacement?.requestId === command?.requestId ? this.lastBlockPlacement : null;
    const receipt = {
      version: 'minepilot.gameplay.v1',
      requestId: typeof command?.requestId === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(command.requestId)
        ? command.requestId : '',
      status: completedPlacement?.status ?? result.status,
      reason: completedPlacement?.reason ?? result.reason,
      ...(requestId ? { diagnostics: {
        inputReceivedAt, dispatchedAt, serverAckAt: null,
        postconditionVerifiedAt: null, serverConfirmed: false
      } } : {}),
      dispatchAccepted: result.accepted === true || result.status === 'accepted' || result.status === 'ok',
      executionStage: result.status === 'rejected' || result.status === 'failed' ? 'rejected'
        : result.status === 'preview' ? 'preview_only'
        : result.status === 'blocked' ? 'blocked'
        : command?.action === 'manual_move' ? 'movement_controls_applied'
        : result.status === 'running' || result.status === 'accepted' ? 'dispatched' : 'completed',
      ...(command?.action === 'manual_move' ? {
        executionStage: result.status === 'rejected' ? 'rejected' : 'dispatched',
        serverConfirmation: 'awaiting_authoritative_position_change',
        movementTelemetry: this.movement?.snapshot?.() ?? null
      } : {}),
      ...(completedPlacement ? { blockPlacement: completedPlacement } : {}),
      ...(command?.action === 'odyssey_execute' ? {
        primitive: command.primitive,
        dispatchAccepted: result.status === 'accepted' || result.status === 'ok',
        ...(typeof result.itemName === 'string' ? { itemName: result.itemName } : {}),
        ...(typeof result.resultItem === 'string' ? { resultItem: result.resultItem } : {}),
        ...(typeof result.recipeId === 'string' ? { recipeId: result.recipeId } : {}),
        ...(Number.isInteger(result.timesCrafted) ? { timesCrafted: result.timesCrafted } : {}),
        ...(Number.isInteger(result.selectedSlot) ? { selectedSlot: result.selectedSlot } : {}),
        awaitingServerConfirmation: result.awaitingServerConfirmation === true
      } : {}),
      ...(command?.action === 'odyssey_observe' && result.status === 'ok' ? {
        primitive: result.primitive, result: result.result, observedAt: result.observedAt,
        verifiedBy: result.verifiedBy, readOnly: true, executed: false
      } : {}),
      ...(command?.action === 'native_skill_start' &&
          typeof command.skillId === 'string' && command.skillId.startsWith('odyssey_') &&
          !(command.execute === true || command.args?.execute === true) ? {
        odysseyPreview: {
          skillId: typeof result.nativeSkillId === 'string' ? result.nativeSkillId : command.skillId,
          status: typeof result.status === 'string' ? result.status : 'blocked',
          reason: typeof result.reason === 'string' ? result.reason.slice(0, 120) : 'preview_unavailable',
          compatibilityBand: typeof result.compatibilityBand === 'string' ? result.compatibilityBand : 'unknown',
          remainingGaps: Array.isArray(result.remainingGaps)
            ? result.remainingGaps.slice(0, 16).filter(item => typeof item === 'string').map(item => item.slice(0, 96))
            : [],
          executable: false,
          dispatchAllowed: result.canStart === true
        }
      } : {}),
      ...(command?.action === 'native_skill_start' &&
          (command.execute === true || command.args?.execute === true) ? {
        odysseyWorkflow: {
          status: typeof result.status === 'string' ? result.status : 'failed',
          verified: result.status === 'completed' && result.verified === true,
          workflowId: typeof result.workflowId === 'string' ? result.workflowId : null,
          skillId: typeof result.skillId === 'string' ? result.skillId : command.skillId,
          resultItem: typeof result.resultItem === 'string' ? result.resultItem : null,
          stepIndex: Number.isInteger(result.stepIndex) ? result.stepIndex : 0,
          stepCount: Number.isInteger(result.stepCount) ? result.stepCount : 0,
          reason: typeof result.reason === 'string' ? result.reason.slice(0, 120) : 'workflow_result_unavailable',
          executable: result.accepted === true || result.status === 'completed',
          executor: typeof result.executor === 'string' ? result.executor
            : typeof result.firstStep?.skillId === 'string' ? result.firstStep.skillId : null,
          phase: typeof result.phase === 'string' ? result.phase : 'starting',
          dependenciesCompleted: Number.isInteger(result.dependenciesCompleted) ? result.dependenciesCompleted : 0,
          dependenciesSkipped: Number.isInteger(result.dependenciesSkipped) ? result.dependenciesSkipped : 0,
          goalCanComplete: result.goalCanComplete === true,
          goalBlocker: typeof result.goalBlocker === 'string' ? result.goalBlocker.slice(0, 120) : null,
          activeStep: result.activeStep && typeof result.activeStep.skillId === 'string'
            ? { skillId: result.activeStep.skillId, requiredCount: result.activeStep.requiredCount,
                attempts: result.activeStep.attempts } : null
        }
      } : {})
    };
    const completion = this.pendingGameplayTransactionCompletions.get(receipt.requestId);
    if (completion) {
      this.pendingGameplayTransactionCompletions.delete(receipt.requestId);
      Object.assign(receipt, {
        status: completion.status,
        reason: completion.reason,
        executionStage: completion.status === 'ok' ? 'completed' : 'rejected',
        serverConfirmation: completion.kind === 'container_open' ? 'server_container_open_verified'
          : completion.kind === 'survival_placement' ? 'block_and_inventory_verified'
          : completion.kind === 'consume_food' ? 'inventory_and_hunger_verified'
            : completion.kind === 'equip_item' ? 'equipment_slots_verified'
              : completion.kind === 'transfer' ? 'source_and_destination_inventory_verified'
                : completion.kind === 'drop_item' ? 'drop_inventory_decrement_verified'
                  : completion.serverAcknowledged ? 'item_stack_response_acknowledged' : 'none',
        diagnostics: {
          ...(receipt.diagnostics ?? {}),
          serverAckAt: Number.isFinite(completion.serverAckAt) ? completion.serverAckAt : null,
          postconditionVerifiedAt: Number.isFinite(completion.postconditionVerifiedAt)
            ? completion.postconditionVerifiedAt
            : completion.status === 'ok' ? completion.completedAt ?? null : null,
          serverConfirmed: completion.status === 'ok',
          serverAcknowledged: completion.serverAcknowledged === true,
          postconditionVerified: completion.postconditionVerified === true,
          attempts: Number.isInteger(completion.attempts) ? completion.attempts : null,
          safeRetries: Number.isInteger(completion.safeRetries) ? completion.safeRetries : 0
        },
        awaitingServerConfirmation: false,
        gameplayPostcondition: completion
      });
    }
    if (requestId) {
      if (result.status === 'accepted' || result.status === 'running' || result.awaitingServerConfirmation === true) {
        receipt.actionTiming = this.actionTimeManager.snapshot().pending.find(item => item.requestId === requestId) ??
          this.actionTimeManager.lastByRequest.get(requestId) ?? null;
      } else {
        receipt.actionTiming = this.actionTimeManager.complete(requestId, {
          status: result.status, serverConfirmed: result.verified === true
        });
      }
    }
    this.lastReceipt = receipt;
    try { atomicJson(this.receiptPath, receipt); }
    catch { this.lastReceipt = { status: 'rejected', reason: 'receipt_write_failed' }; }
  }
  recordGameplayTransactionCompletion(detail) {
    if (!detail || typeof detail.requestId !== 'string') return false;
    const actionTiming = this.actionTimeManager.complete(detail.requestId, {
      status: detail.status, serverConfirmed: detail.status === 'ok',
      serverAckAt: Number.isFinite(detail.serverAckAt) ? detail.serverAckAt : undefined,
      completedAt: detail.completedAt
    });
    try { this.runtimeExtensions?.completeAction?.(detail); } catch {}
    const receipt = this.lastReceipt?.requestId === detail.requestId ? this.lastReceipt : null;
    if (receipt) {
      const updated = {
        ...receipt,
        status: detail.status,
        reason: detail.reason,
        executionStage: detail.status === 'ok' ? 'completed' : 'rejected',
        serverConfirmation: detail.kind === 'container_open' ? 'server_container_open_verified'
          : detail.kind === 'survival_placement' ? 'block_and_inventory_verified'
          : detail.kind === 'consume_food' ? 'inventory_and_hunger_verified'
            : detail.kind === 'equip_item' ? 'equipment_slots_verified'
              : detail.kind === 'transfer' ? 'source_and_destination_inventory_verified'
                : detail.kind === 'drop_item' ? 'drop_inventory_decrement_verified'
                  : detail.serverAcknowledged ? 'item_stack_response_acknowledged' : 'none',
        diagnostics: {
          ...(receipt.diagnostics ?? {}),
          serverAckAt: Number.isFinite(detail.serverAckAt) ? detail.serverAckAt : null,
          postconditionVerifiedAt: Number.isFinite(detail.postconditionVerifiedAt)
            ? detail.postconditionVerifiedAt
            : detail.status === 'ok' ? detail.completedAt ?? null : null,
          serverConfirmed: detail.status === 'ok',
          serverAcknowledged: detail.serverAcknowledged === true,
          postconditionVerified: detail.postconditionVerified === true,
          attempts: Number.isInteger(detail.attempts) ? detail.attempts : null,
          safeRetries: Number.isInteger(detail.safeRetries) ? detail.safeRetries : 0
        },
        awaitingServerConfirmation: false,
        gameplayPostcondition: { ...detail },
        ...(actionTiming ? { actionTiming } : {})
      };
      this.lastReceipt = updated;
      if (this.receiptPath) {
        try { atomicJson(this.receiptPath, updated); } catch {}
      }
      return true;
    }
    this.pendingGameplayTransactionCompletions.set(detail.requestId, { ...detail });
    while (this.pendingGameplayTransactionCompletions.size > 16)
      this.pendingGameplayTransactionCompletions.delete(this.pendingGameplayTransactionCompletions.keys().next().value);
    return true;
  }
  recordSurvivalPlacementCompletion(detail) {
    return this.recordGameplayTransactionCompletion({ ...detail, kind: 'survival_placement' });
  }
  recordContainerOpenCompletion(detail) {
    return this.recordGameplayTransactionCompletion({ ...detail, kind: 'container_open' });
  }
  stop() {
    if (this.closed) return;
    if (this.queueTelemetryWrapper && this.client.queue === this.queueTelemetryWrapper &&
        typeof this.originalQueue === 'function') this.client.queue = this.originalQueue;
    this.queueTelemetryWrapper = null;
    this.originalQueue = null;
    if (this.manualInputPath) {
      try { unlinkSync(this.manualInputPath); } catch {}
    }
    if (this.visualObservationPath) {
      try { unlinkSync(this.visualObservationPath); } catch {}
    }
    if (this.segmentationObservationPath) {
      try { unlinkSync(this.segmentationObservationPath); } catch {}
    }
    this.movement?.releaseManual?.();
    if (this.manualActionLeaseToken) {
      getBedrockSkillCoordinator(this).releaseActionLease('manual_control', this.manualActionLeaseToken, 'session_closed');
      this.manualActionLeaseToken = null;
    }
    this.cancelPendingBlockPlacement('session_closed');
    this.cancelCraftingTableSetup('session_closed');
    cancelBedrockOdysseyDependencyWorkflow(this, 'session_closed');
    cancelBedrockOdysseyExecution(this, 'session_closed');
    cancelBedrockOdysseyCraftWorkflow(this, 'session_closed');
    this.cancelPendingCraft('session_closed');
    this.cancelResourceGather('session_closed');
    this.gameplayTransactions?.close?.('session_closed');
    this.containerSessions?.reset?.(null, 'session_closed');
    this.survivalPlacement?.close?.('session_closed');
    this.containerOpenExecutor?.close?.('session_closed');
    this.pendingGameplayTransactionCompletions.clear();
    this.closed = true;
    this.automaticMode?.stop('session_closed');
    stopLocalAutopilot(this, 'session_closed');
    if (this.watch) this.clearInterval(this.watch);
    if (this.controlWatch) this.clearInterval(this.controlWatch);
    this.watch = null;
    this.controlWatch = null;
    this.gameplayAgent?.stop?.('session_closed');
    this.missionCoordinator?.reset?.(this, 'session_closed');
    this.nemotronPlanner?.close?.();
    this.nemotronStartedAgent = false;
    this.nemotronStartedMission = null;
    this.pendingHotbarSelection = null;
    this.stackRequests.close('bedrock_session_closed');
    this.selectedHotbarSlot = null;
    this.lastHotbarSelection = null;
    this.autonomy?.stop('session_closed');
    this.blockBreaker?.abort('session_closed');
    this.movement?.stopPresence?.('session_closed');
    this.movement?.stop?.('session_closed');
    this.layerOne?.stop('session_closed');
    this.layerTwo?.reset();
    this.layerThree?.reset();
    this.layerFour?.reset();
    this.layerFive?.reset();
    this.layerSix?.reset();
    this.layerSeven?.reset();
    this.addonNavigation?.reset();
    this.terrain?.reset();
    this.lifeSenses?.reset();
    this.intelligence?.reset();
    this.navigationRoute=null;
    this.positionFeedback.reset();
    this.playerNames.clear();
    for (const [event, callback] of this.listeners) this.client.removeListener(event, callback);
    this.listeners = [];
    this.players.clear();
    this.receivedChunks.clear();
    return this.runtimeExtensions?.close?.('session_closed');
  }
}

module.exports = { BedrockGameplayBridge, finitePosition, safePoint, validTick };
