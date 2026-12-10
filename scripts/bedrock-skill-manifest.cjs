'use strict';

const { BedrockOpenWorldLearningEngine } = require('./bedrock-open-world-skills.cjs');
const {
  evaluateOdysseySkill, listOdysseySkills, planOdysseySkill, summarizeOdysseyLibrary
} = require('./bedrock-odyssey-skill-library.cjs');
const { bedrockNativeSkillCatalog, startBedrockNativeSkill, executeBedrockNativeObservation, planBedrockNativeOdysseySkill } = require('./bedrock-native-skill-system.cjs');
const { skillProgressionSnapshot } = require('./bedrock-skill-progression.cjs');
const { buildAddonFeatureAdaptation } = require('./bedrock-addon-feature-adaptation.cjs');
const { buildAddonCommandCompatibility } = require('./bedrock-addon-command-compatibility.cjs');
const { buildBedrockSkillEcosystem, tickBedrockSkillWorkflow, skillWorkflowSnapshot } = require('./bedrock-skill-ecosystem.cjs');

/**
 * Capability catalog for MinePilot's Bedrock runtime. A capability advertised
 * here NEVER grants raw packet access or permission to execute it.
 */
const TYPES=Object.freeze([
  'observe_world','world_memory','recognize_hostiles','explore',
  'follow_player','return_home','collect_observed_drops','auto_respawn',
  'mine','inventory_transactions','eat_food','attack_hostile','craft','block_placement','container_open','container_transfer','build_shelter'
]);

const CURRICULUM=Object.freeze([
  {id:'observe_world',goal:'survive',title:'Learn the current world state',requires:['observe_world'],priority:100},
  {id:'safe_navigation',goal:'explore',title:'Practice verified local navigation',requires:['explore'],priority:110},
  {id:'player_escort',goal:'follow',title:'Practice following a visible player',requires:['follow_player'],priority:70},
  {id:'home_return',goal:'return_home',title:'Practice returning to a marked home',requires:['return_home'],priority:65},
  {id:'resource_collection',goal:'gather',title:'Practice collecting observed drops',requires:['collect_observed_drops'],priority:50}
]);

function one(state,reason){return {state,reason};}

function evaluateCapabilities(world) {
  const ready=Boolean(world && !world.closed && world.spawned &&
    world.position && world.dimension!==null);
  const terrain=world?.terrain?.snapshot?.()??{};
  const navigate=ready&&terrain.collisionClassificationReady===true &&
    world?.movement?.capability?.(world)==='experimental' &&
    (typeof world?.positionUsable === 'function'
      ? world.positionUsable()
      : world?.lastServerPositionAt!=null &&
        Number.isFinite(world?.clock?.()-world.lastServerPositionAt) &&
        world.clock()-world.lastServerPositionAt>=0 &&
        world.clock()-world.lastServerPositionAt<=7000) &&
    [1,2].includes(world?.movementAuthority);
  const layer2=ready?world?.layerTwo?.snapshot?.(world.gameplayWorld()):null;
  const resources=ready?world?.layerThree?.snapshot?.(world.gameplayWorld()):null;
  const life=world?.lifeSenses!=null;
  const recipes=world?.recipeCatalog?.snapshot?.(64)??{};
  const playerInventory=ready?world?.inventoryLedger?.playerInventory?.({maxAgeMs:10000})??null:null;
  const now=typeof world?.clock==='function'?world.clock():Date.now();
  const heldSlot=Number.isInteger(world?.selectedHotbarSlot)?world.selectedHotbarSlot:-1;
  const heldEvidence=heldSlot>=0?playerInventory?.items?.find(entry=>entry.slot===heldSlot):null;
  const hotbarFresh=heldEvidence?.fresh===true&&heldEvidence?.empty===false&&
    Number.isInteger(heldEvidence?.networkId)&&typeof heldEvidence?.itemName==='string'&&
    Number.isInteger(world?.lastEquipmentNetworkId)&&heldEvidence.networkId===world.lastEquipmentNetworkId;
  const placementReady=ready&&typeof world?.survivalPlacement?.start==='function'&&
    world?.itemStackNetManager===true&&world?.playerGameMode==='survival'&&
    playerInventory?.known===true&&playerInventory?.fresh===true&&
    playerInventory?.fullSnapshotFresh===true&&playerInventory?.registryKnown===true&&
    playerInventory?.unresolvedItemCount===0&&hotbarFresh&&
    Number.isInteger(world?.selectedHotbarSlot)&&
    Number.isFinite(world?.lastEquipmentAt)&&now-world.lastEquipmentAt>=0&&now-world.lastEquipmentAt<=10000&&
    world?.lastEquipmentSlot===world.selectedHotbarSlot&&
    Number.isInteger(world?.lastEquipmentNetworkId);
  const craftingReady=ready&&world?.itemStackNetManager===true&&
    (recipes.supported??0)>0&&playerInventory?.known===true&&playerInventory?.fresh===true&&
    playerInventory?.fullSnapshotFresh===true&&playerInventory?.registryKnown===true&&
    playerInventory?.unresolvedItemCount===0;
  const inventoryTransactionsReady=ready&&Boolean(world?.gameplayTransactions)&&
    world?.stackRequests?.snapshot?.().enabled===true&&
    playerInventory?.known===true&&playerInventory?.fresh===true&&
    playerInventory?.fullSnapshotFresh===true&&playerInventory?.registryKnown===true&&
    playerInventory?.unresolvedItemCount===0;
  const result={
    observe_world:ready?one('ready','server_observations') : one('blocked','world_not_ready'),
    world_memory:ready&&world?.intelligence?
      one('ready','session_local_bounded_memory'):one('blocked','world_or_intelligence_unavailable'),
    recognize_hostiles:ready&&life?
      one('partial','only_recognized_entity_types'):one('blocked','perception_unavailable'),
    explore:navigate?one('experimental','verified_local_terrain_only'):
      one('blocked','movement_or_terrain_unavailable'),
    follow_player:navigate&&layer2?.preview?.goal==='follow'?
      one('experimental','selected_player_target_only'):
      one('blocked','select_player_and_verify_terrain'),
    return_home:navigate&&layer2?.homeKnown===true?
      one('experimental','marked_home_same_dimension'):
      one('blocked','mark_home_and_verify_terrain'),
    collect_observed_drops:navigate&&resources?.inventoryKnown&&
      (resources?.nearbyItemNames?.length??0)>0?
      one('experimental','server_observed_drops_only'):
      one('blocked','requires_observed_drop_and_inventory'),
    auto_respawn:ready&&world?.respawnRecovery?
      one('protocol_only','device_host_respawn_unverified'):
      one('blocked','world_or_respawn_unavailable'),
    mine:one('manual_experimental','single_block_action_needs_user_confirmation'),
    inventory_transactions: inventoryTransactionsReady
      ?one('experimental','fresh_resolved_player_inventory_and_server_authoritative_stack_requests')
      :one('blocked',!ready?'world_not_ready'
        :world?.stackRequests?.snapshot?.().enabled!==true?'server_authoritative_inventory_not_negotiated'
          :'fresh_resolved_player_inventory_required'),
    eat_food:ready && world?.gameplayTransactions && world?.stackRequests?.snapshot?.().enabled === true &&
      Number.isFinite(world?.lifeSenses?.hunger) && world.lifeSenses.hunger < 20 &&
      Number.isFinite(world?.lifeSenses?.vitalObservedAt?.hunger) &&
      world.clock() >= world.lifeSenses.vitalObservedAt.hunger &&
      world.clock() - world.lifeSenses.vitalObservedAt.hunger <= 10000 &&
      playerInventory?.known === true && playerInventory?.fresh === true &&
      playerInventory?.registryKnown === true && playerInventory?.unresolvedItemCount === 0
        ? one('experimental','confirmed_single_food_consume_with_fresh_inventory_and_hunger_postconditions')
        : one('blocked', !ready ? 'world_not_ready'
          : world?.stackRequests?.snapshot?.().enabled !== true ? 'server_authoritative_inventory_not_negotiated'
            : !Number.isFinite(world?.lifeSenses?.vitalObservedAt?.hunger) ||
                world.clock() < world.lifeSenses.vitalObservedAt.hunger ||
                world.clock() - world.lifeSenses.vitalObservedAt.hunger > 10000
              ? 'fresh_server_hunger_required'
              : world.lifeSenses.hunger >= 20 ? 'hunger_already_full'
                : 'fresh_resolved_server_inventory_required'),
    attack_hostile:one('unsupported','needs_attack_transaction_and_host_ack'),
    craft:craftingReady?one('manual_experimental','server_recipe_catalog_and_fresh_authoritative_inventory; one confirmed 2x2 recipe'):
      one('blocked',world?.itemStackNetManager!==true?'server_authoritative_inventory_not_negotiated':
        (recipes.supported??0)===0?'supported_bedrock_recipes_not_observed':'fresh_resolved_server_inventory_required'),
    block_placement:placementReady?one('experimental','single_survival_item_use_with_server_block_and_inventory_postconditions'):
      one('blocked',world?.playerGameMode!=='survival'?'survival_game_mode_required'
        :world?.itemStackNetManager!==true?'server_authoritative_inventory_not_negotiated'
          :'fresh_server_confirmed_placeable_block_required'),
    container_open:ready&&typeof world?.containerOpenExecutor?.start==='function'&&
      world?.itemStackNetManager===true&&world?.playerGameMode==='survival'&&
      playerInventory?.known===true&&playerInventory?.fresh===true&&
      playerInventory?.fullSnapshotFresh===true&&playerInventory?.registryKnown===true&&
      playerInventory?.unresolvedItemCount===0
        ?one('experimental','confirmed_container_block_use_waits_for_exact_server_open_event')
        :one('blocked',!ready?'world_not_ready'
          :world?.playerGameMode!=='survival'?'survival_game_mode_required'
            :world?.itemStackNetManager!==true?'server_authoritative_inventory_not_negotiated'
              :'fresh_resolved_player_inventory_required'),
    container_open:ready&&typeof world?.containerOpenExecutor?.start==='function'&&
      world?.itemStackNetManager===true&&world?.playerGameMode==='survival'&&
      playerInventory?.known===true&&playerInventory?.fresh===true&&
      playerInventory?.fullSnapshotFresh===true&&playerInventory?.registryKnown===true&&
      playerInventory?.unresolvedItemCount===0
        ?one('experimental','confirmed_container_block_use_waits_for_exact_server_open_event')
        :one('blocked',!ready?'world_not_ready'
          :world?.playerGameMode!=='survival'?'survival_game_mode_required'
            :world?.itemStackNetManager!==true?'server_authoritative_inventory_not_negotiated'
              :'fresh_resolved_player_inventory_required'),
    container_transfer:ready&&world?.gameplayTransactions&&world?.stackRequests?.snapshot?.().enabled===true&&
      world?.containerSessions?.snapshot?.().openCount>0&&
      playerInventory?.known===true&&playerInventory?.fresh===true&&playerInventory?.fullSnapshotFresh===true&&
      playerInventory?.registryKnown===true&&playerInventory?.unresolvedItemCount===0
        ?one('experimental','server_open_container_window_and_verified_inventory_transaction')
        :one('blocked',world?.containerSessions?.snapshot?.().openCount>0
          ?'fresh_resolved_inventory_and_server_authoritative_stack_requests_required'
          :'server_open_container_window_required'),
    build_shelter:one('preview_only','no_verified_blueprint_or_multi_block_builder')
  };
  return {
    version:'minepilot.gameplay.skills.v1',
    worldReady:ready,localNavigationReady:navigate,
    userConfirmationRequired:true,rawPacketAccess:false,
    permittedGoalNames:['survive','explore','follow','return_home','gather','goto'],
    skills:TYPES.map(name=>({name,...result[name]}))
  };
}

function odysseyCapabilityStates(world, manifest) {
  const terrain = world?.terrain?.snapshot?.() ?? {};
  const inventory = manifest?.worldReady
    ? world?.inventoryLedger?.playerInventory?.() ?? null : null;
  const existing = name => manifest?.skills?.find(item => item.name === name) ?? {};
  const state = (value, reason) => ({ state: value, reason });
  const hotbar = world?.layerThree?.hotbarItems?.() ?? {};
  const now = typeof world?.clock === 'function' ? world.clock() : Date.now();
  const hotbarFresh = hotbar.known === true && Number.isFinite(hotbar.observedAt) &&
    now - hotbar.observedAt >= 0 && now - hotbar.observedAt <= 10000;
  return {
    world_observation: state(manifest?.worldReady ? 'ready' : 'blocked',
      manifest?.worldReady ? 'authenticated_bedrock_world' : 'world_not_ready'),
    spatial_observation: state(manifest?.worldReady && terrain.decodedSections > 0 && terrain.collisionClassificationReady === true ? 'ready' : 'blocked',
      manifest?.worldReady && terrain.decodedSections > 0 && terrain.collisionClassificationReady === true ? 'decoded_bedrock_terrain' : 'decoded_terrain_unavailable'),
    inventory_read: state(inventory?.known !== true ? 'blocked'
      : inventory.fresh === true && inventory.registryKnown === true &&
          inventory.unresolvedItemCount === 0 ? 'ready' : 'partial',
      inventory?.known !== true ? 'inventory_not_known'
        : inventory.fresh !== true ? 'inventory_snapshot_stale'
          : inventory.registryKnown !== true ? 'item_registry_not_observed'
            : inventory.unresolvedItemCount > 0 ? 'inventory_contains_unresolved_item_ids'
              : 'fresh_server_authoritative_inventory_snapshot'),
    navigation: state(manifest?.localNavigationReady ? 'experimental' : 'blocked',
      manifest?.localNavigationReady ? 'bounded_server_verified_navigation' : 'verified_navigation_unavailable'),
    mine: state(existing('mine').state ?? 'blocked',
      existing('mine').reason ?? 'single_block_action_unavailable'),
    eat_food: state(existing('eat_food').state ?? 'blocked',
      existing('eat_food').reason ?? 'food_use_unavailable'),
    item_use: state('unsupported', 'general_item_use_transaction_unavailable'),
    bucket_use: state('unsupported', 'bucket_fill_and_placement_transaction_unavailable'),
    combat: state(existing('attack_hostile').state ?? 'blocked',
      existing('attack_hostile').reason ?? 'combat_executor_unavailable'),
    craft: state(existing('craft').state ?? 'blocked',
      existing('craft').reason ?? 'recipe_transaction_unavailable'),
    block_placement: state(existing('block_placement').state ?? 'blocked',
      existing('block_placement').reason ?? 'survival_block_placement_executor_unavailable'),
    equip_items: state('unsupported', 'armor_equipment_transaction_unavailable'),
    hotbar_selection: state(hotbarFresh ? 'experimental' : 'blocked',
      hotbarFresh ? 'fresh_server_observed_hotbar_and_server_equipment_confirmation' : 'fresh_hotbar_inventory_unavailable'),
    collect_resources: state('unsupported', 'only_observed_ground_drop_collection_exists_not_resource_harvesting'),
    breed_animals: state('unsupported', 'animal_interaction_executor_unavailable'),
    fishing: state('unsupported', 'fishing_executor_unavailable'),
    cook: state('unsupported', 'cooking_executor_unavailable'),
    smelt: state('unsupported', 'furnace_transaction_executor_unavailable'),
    farming: state('unsupported', 'crop_tilling_and_planting_executor_unavailable'),
    shear_animals: state('unsupported', 'shearing_executor_unavailable'),
    container_transfer: state(manifest?.worldReady && world?.gameplayTransactions &&
      world?.containerSessions?.snapshot?.().openCount > 0 &&
      world?.stackRequests?.snapshot?.().enabled === true && inventory?.known === true &&
      inventory?.fresh === true && inventory?.registryKnown === true &&
      inventory?.unresolvedItemCount === 0 ? 'experimental' : 'unsupported',
      manifest?.worldReady && world?.containerSessions?.snapshot?.().openCount > 0 &&
      world?.stackRequests?.snapshot?.().enabled === true && inventory?.known === true &&
      inventory?.fresh === true && inventory?.registryKnown === true &&
      inventory?.unresolvedItemCount === 0
        ? 'server_open_container_and_confirmed_stack_transfer'
        : 'server_open_container_and_fresh_resolved_inventory_required'),
    vehicle_control: state('unsupported', 'vehicle_control_executor_unavailable')
  };
}

const engines = new WeakMap();

function learningEngineFor(world) {
  if (!world || typeof world !== 'object') return null;
  let engine = engines.get(world);
  if (!engine) {
    const storagePath = typeof world.commandPath === 'string'
      ? world.commandPath + '.voyager-learning.json' : null;
    engine = new BedrockOpenWorldLearningEngine({ storagePath, clock: world.clock ?? Date.now });
    engines.set(world, engine);
  }
  return engine;
}

function tickLearningEngine(world) {
  const engine = learningEngineFor(world);
  if (!engine) return null;
  return engine.observe(world, evaluateCapabilities(world));
}

function gameplaySkillManifest(world) {
  const manifest = evaluateCapabilities(world);
  const engine = learningEngineFor(world);
  const odysseyCapabilities = odysseyCapabilityStates(world, manifest);
  const nativeSkillLibrary = bedrockNativeSkillCatalog(world, manifest, engine, odysseyCapabilities);
  return {
    ...manifest,
    nativeSkillLibrary,
    addonFeatureAdaptation: buildAddonFeatureAdaptation(manifest),
    addonCommandCompatibility: buildAddonCommandCompatibility({ nativeSkillLibrary, skills: manifest.skills }),
    skillProgression: skillProgressionSnapshot({ worldReady: manifest.worldReady, navigationReady: manifest.localNavigationReady }),
    skillEcosystem: buildBedrockSkillEcosystem(world, manifest, engine),
    activeSkillWorkflow: skillWorkflowSnapshot(world),
    recipeCatalog: world?.recipeCatalog?.snapshot?.(64) ?? { version:'minepilot.bedrock-recipes.v1', total:0, supported:0, recipes:[] },
    odysseyLibrary: summarizeOdysseyLibrary(odysseyCapabilities),
    // Reading a manifest is observational only. Curriculum state changes happen
    // exclusively on the bridge's explicit runtime tick.
    learning: engine ? engine.snapshot(world, manifest) : {
      version: 'minepilot.voyager-odyssey.v1',
      mode: 'unavailable',
      nextCurriculumTask: null,
      arbitraryCodeExecution: false
    },
    openWorldSkills: engine ? engine.catalog() : {
      version: 'minepilot.voyager-odyssey.v1',
      primitives: [],
      compositions: []
    }
  };
}

function tickBedrockSkillEcosystem(world) {
  // The existing learning engine remains the sole gameplay/movement owner.
  // Workflow orchestration only observes its verified completion and starts the
  // next preflighted task; it never runs a second movement loop.
  const learning = tickLearningEngine(world);
  const manifest = evaluateCapabilities(world);
  const engine = learningEngineFor(world);
  const workflow = tickBedrockSkillWorkflow(world, manifest, engine);
  return { learning, workflow };
}

function startLearningTask(world, taskId, options = {}) {
  const engine = learningEngineFor(world);
  if (!engine) return { status: 'rejected', reason: 'learning_engine_unavailable' };
  return engine.start(world, evaluateCapabilities(world), taskId, options);
}

function stopLearningTask(world, reason) {
  const engine = learningEngineFor(world);
  if (!engine) return { status: 'rejected', reason: 'learning_engine_unavailable' };
  return engine.stop(world, reason);
}

function startLocalAutopilot(world, options = {}) {
  const engine = learningEngineFor(world);
  if (!engine) return { status: 'rejected', reason: 'learning_engine_unavailable' };
  return engine.enableAutopilot(world, evaluateCapabilities(world), options);
}

function stopLocalAutopilot(world, reason) {
  const engine = learningEngineFor(world);
  if (!engine) return { status: 'rejected', reason: 'learning_engine_unavailable' };
  return engine.disableAutopilot(world, reason);
}

function proposeLearningSkill(world, proposal) {
  const engine = learningEngineFor(world);
  if (!engine) return { status: 'rejected', reason: 'learning_engine_unavailable' };
  return engine.propose(proposal);
}

module.exports = {
  gameplaySkillManifest,
  tickLearningEngine,
  tickBedrockSkillEcosystem,
  evaluateCapabilities,
  learningEngineFor,
  startLearningTask,
  stopLearningTask,
  startLocalAutopilot,
  stopLocalAutopilot,
  proposeLearningSkill,
  odysseyCapabilityStates,
  evaluateOdysseySkill,
  listOdysseySkills,
  planOdysseySkill,
  startBedrockNativeSkill,
  executeBedrockNativeObservation,
  planBedrockNativeOdysseySkill
};
