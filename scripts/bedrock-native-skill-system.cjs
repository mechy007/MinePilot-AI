'use strict';

// MinePilot-owned skill catalogue for Minecraft Bedrock Edition.
// This module deliberately contains no Java Edition, Mineflayer or Fabric
// execution assumptions. A skill is startable only when its Bedrock runtime
// prerequisites are currently observable and its existing actor can execute it.

const { getSkillProgression, skillProgressionSnapshot } = require('./bedrock-skill-progression.cjs');
const { executeBedrockObservation, isValidInventoryCounts } = require('./bedrock-odyssey-observation-executor.cjs');
const { evaluateBedrockSkillWorkflow, startBedrockSkillWorkflow } = require('./bedrock-skill-ecosystem.cjs');
const { getBedrockSkillCoordinator } = require('./bedrock-skill-coordinator.cjs');
const { planBedrockResourceProgression } = require('./bedrock-resource-progression.cjs');
const { summarizeBedrockNativeOdysseyCatalog, planBedrockNativeOdysseySkill } = require('./bedrock-odyssey-native-integration.cjs');

const VERSION = 'minepilot.bedrock-skills.v5';

const DEFINITIONS = Object.freeze([
  { id: 'inspect_world', progressionId: 'world_inspection', title: 'Inspect world', family: 'observation',
    description: 'Read the authenticated Bedrock session, player position, dimension and decoded nearby terrain.',
    mode: 'read_only', taskId: null },
  { id: 'inspect_inventory', progressionId: 'inventory_observation', title: 'Inspect inventory', family: 'observation',
    description: 'Read the latest server-observed Bedrock inventory and hotbar snapshot.',
    mode: 'read_only', taskId: null },
  { id: 'inspect_block_above', progressionId: 'inspect_block_above', title: 'Inspect block above', family: 'observation',
    description: 'Read the block state directly above a supplied observed block position. Read-only; unknown cells are rejected.',
    mode: 'read_only', taskId: null, observationPrimitive: 'checkBlockAbove' },
  { id: 'inspect_blocks_around', progressionId: 'inspect_blocks_around', title: 'Inspect nearby blocks', family: 'observation',
    description: 'Read a bounded set of already-observed blocks around the player or supplied position. Unknown cells are omitted, never guessed.',
    mode: 'read_only', taskId: null, observationPrimitive: 'checkBlocksAround' },
  { id: 'find_safe_position', progressionId: 'find_safe_position', title: 'Find a safe standing position', family: 'navigation',
    description: 'Search decoded terrain for the nearest known walkable standing candidate. This observes a candidate; it does not move the bot.',
    mode: 'read_only', taskId: null, observationPrimitive: 'findSuitablePosition' },
  { id: 'count_logs', progressionId: 'count_logs', title: 'Count logs in inventory', family: 'inventory',
    description: 'Count server-observed vanilla log, wood, stem and hyphae items from a fresh inventory snapshot.',
    mode: 'read_only', taskId: null, observationPrimitive: 'getLogsCount' },
  { id: 'count_planks', progressionId: 'count_planks', title: 'Count planks in inventory', family: 'inventory',
    description: 'Count server-observed vanilla plank items from a fresh inventory snapshot.',
    mode: 'read_only', taskId: null, observationPrimitive: 'getPlanksCount' },
  { id: 'recipe_guide', progressionId: 'recipe_knowledge', title: 'Wood and stone crafting recipes', family: 'crafting',
    description: 'Read curated Bedrock recipe layouts and distinguish player-grid recipes, crafting-table recipes and unsupported smelting automation.',
    mode: 'read_only', taskId: null, observationPrimitive: 'getRecipeGuide' },
  { id: 'plan_resource_progression', progressionId: 'resource_progression', title: 'Plan resource progression', family: 'workflow',
    description: 'Build one dependency-aware Bedrock plan linking wood gathering, planks, sticks, crafting-table prerequisites, pickaxe selection, mining targets and verified inventory deltas.',
    mode: 'read_only', taskId: null, observationPrimitive: 'planResourceProgression' },
  { id: 'wood_gathering', progressionId: 'wood_gathering', title: 'Gather wood', family: 'gathering',
    description: 'Break one explicitly selected nearby log or stem and report collection only after a fresh server inventory increase.',
    mode: 'manual_experimental', taskId: null, requires: ['mine'] },
  { id: 'stone_gathering', progressionId: 'stone_gathering', title: 'Gather stone and cobblestone', family: 'gathering',
    description: 'Break one explicitly selected stone-family block with a server-confirmed selected pickaxe; report collection only after a fresh inventory increase.',
    mode: 'manual_experimental', taskId: null, requires: ['mine'] },
  { id: 'safe_exploration', progressionId: 'pathfinding', title: 'Explore safely', family: 'navigation',
    description: 'Explore collision-classified terrain using verified walking, step-up jumps, safe sprint corridors, ladder climbing and swimming when those terrain modes are decoded.',
    mode: 'bounded_agent', taskId: 'safe_exploration', requires: ['explore'] },
  { id: 'automated_jump', progressionId: 'automated_jump', title: 'Automated obstacle jumping', family: 'movement',
    description: 'Use short Bedrock jump pulses only for verified one-block step-ups with known headroom and collision-safe footing.',
    mode: 'bounded_agent', taskId: 'safe_exploration', requires: ['explore'] },
  { id: 'automated_sprint', progressionId: 'automated_sprint', title: 'Automated sprint and sprint-jump', family: 'movement',
    description: 'Sprint across decoded straight corridors, including bounded sprint-jumps only when landing and continuation are verified.',
    mode: 'bounded_agent', taskId: 'safe_exploration', requires: ['explore'] },
  { id: 'swimming_navigation', progressionId: 'swimming_navigation', title: 'Swimming navigation', family: 'movement',
    description: 'Traverse registry-confirmed water cells with known player-body clearance; stop when water or exit terrain is uncertain.',
    mode: 'bounded_agent', taskId: 'safe_exploration', requires: ['explore'] },
  { id: 'climb_navigation', progressionId: 'climb_navigation', title: 'Ladder and vine climbing', family: 'movement',
    description: 'Attach to and climb continuous decoded ladder or vine cells using the shared Bedrock physics controller.',
    mode: 'bounded_agent', taskId: 'safe_exploration', requires: ['explore'] },
  { id: 'survival_patrol', progressionId: 'survival_safety', title: 'Survival patrol', family: 'survival',
    description: 'Observe threats and survival state, then use the existing bounded survival/navigation agent.',
    mode: 'bounded_agent', taskId: 'survival_patrol', requires: ['explore'] },
  { id: 'follow_player', progressionId: 'player_follow', title: 'Follow selected player', family: 'navigation',
    description: 'Follow a player already selected in the Bedrock player-observation layer.',
    mode: 'bounded_agent', taskId: 'escort_selected_player', requires: ['follow_player'] },
  { id: 'return_home', progressionId: 'return_home', title: 'Return home', family: 'navigation',
    description: 'Return to a marked home in the same Bedrock dimension using verified terrain.',
    mode: 'bounded_agent', taskId: 'return_home', requires: ['return_home'] },
  { id: 'retrieve_observed_drop', progressionId: 'observed_drop_retrieval', title: 'Retrieve observed drop', family: 'gathering',
    description: 'Approach a server-observed item drop and require a server-confirmed inventory increase.',
    mode: 'bounded_agent', taskId: 'retrieve_selected_drop', requires: ['collect_observed_drops'] },
  { id: 'select_hotbar_tool', progressionId: 'inventory_observation', title: 'Select hotbar tool', family: 'inventory',
    description: 'Select an already-observed tool from the Bedrock hotbar and wait for server equipment confirmation.',
    mode: 'manual_experimental', taskId: null, requires: ['hotbar_selection'] },
  { id: 'mine_single_block', progressionId: 'single_block_mining', title: 'Mine one block', family: 'gathering',
    description: 'Experimental single-block break only; requires explicit user confirmation and server-side block-change evidence.',
    mode: 'manual_experimental', taskId: null, requires: ['mine'] },
  { id: 'craft_recipe', progressionId: 'single_recipe_crafting', title: 'Craft one recipe', family: 'crafting',
    description: 'Experimental single craft through the Bedrock server recipe ID and item-stack transaction; only exact vanilla ingredients fitting the player 2x2 grid are allowed, with fresh inventory evidence required before and after.',
    mode: 'manual_experimental', taskId: null, requires: ['craft'] },
  { id: 'setup_crafting_table', progressionId: 'crafting_table_setup', title: 'Place and open crafting table', family: 'crafting',
    description: 'Use a server-observed crafting table already in inventory, then verify hotbar transfer, safe survival placement, inventory decrement and the matching server ContainerOpen event.',
    mode: 'manual_experimental', taskId: null },
  { id: 'open_container', progressionId: 'container_open', title: 'Open one container', family: 'inventory',
    description: 'Use one observed supported Bedrock container block and require the server ContainerOpen event for the same dimension and block coordinate before allowing any inventory transfer.',
    mode: 'manual_experimental', taskId: null, requires: ['container_open'] },
  { id: 'transfer_container_items', progressionId: 'container_transfer', title: 'Transfer items to or from an open container', family: 'inventory',
    description: 'Transfer a bounded count between a player slot and a server-open container slot using fresh full snapshots, server stack IDs, a matching item-stack response and verified source/destination slot revisions.',
    mode: 'manual_experimental', taskId: null, requires: ['container_transfer'] },
  { id: 'place_single_block', progressionId: 'single_block_placement', title: 'Place one block', family: 'building',
    description: 'Experimental placement of one vanilla Bedrock block through the dedicated survival ItemUse executor, requiring fresh terrain, a server-confirmed held block, a matching block update and an exact inventory decrement.',
    mode: 'manual_experimental', taskId: null },
  { id: 'guardian_companion', progressionId: 'guardian_companion', title: 'Guardian companion mission', family: 'workflow',
    description: 'Chain the existing survival patrol, selected-player escort and marked-home return tasks. Every hand-off requires a verified Bedrock outcome.',
    mode: 'workflow', taskId: null, workflowId: 'guardian_companion' },
  { id: 'scout_and_return', progressionId: 'scout_and_return', title: 'Safe scout and return', family: 'workflow',
    description: 'Explore verified terrain within the existing movement budget, then autonomously return to the marked home.',
    mode: 'workflow', taskId: null, workflowId: 'scout_and_return' },
  { id: 'collect_and_return', progressionId: 'collect_and_return', title: 'Retrieve resource and return', family: 'workflow',
    description: 'Retrieve an already-selected observed drop, verify the authoritative inventory delta, then return home.',
    mode: 'workflow', taskId: null, workflowId: 'collect_and_return' },
  { id: 'escort_and_return', progressionId: 'escort_and_return', title: 'Player escort and return', family: 'workflow',
    description: 'Escort the already-selected visible player using bounded navigation, then return to the marked home.',
    mode: 'workflow', taskId: null, workflowId: 'escort_and_return' }
]);

const ROADMAP = Object.freeze([
  { id: 'container_open', family: 'inventory', status: 'partial', reason: 'One supported Bedrock block-use request waits for the exact server ContainerOpen event' },
  { id: 'container_transfer', family: 'inventory', status: 'partial', reason: 'Single empty-slot transfers require a live server-open window and acknowledged source/destination inventory postconditions' },
  { id: 'craft_items', family: 'crafting', status: 'partial', reason: 'Serialized ODYSSEY craft/make workflows resolve recursive prerequisites and verify each exact server recipe transaction; missing raw-resource mining, unsupported variants, 3x3 recipes and specialist stations remain unavailable' },
  { id: 'eat_food', family: 'survival', status: 'partial', reason: 'One confirmed allowlisted food consume is experimental; automatic food selection and recovery policy remain unavailable' },
  { id: 'combat', family: 'combat', status: 'unsupported', reason: 'Bedrock attack action and authoritative hit verification not implemented' },
  { id: 'place_blocks', family: 'building', status: 'partial', reason: 'One survival block-use placement is experimental and requires both server block and inventory verification; blueprints and multi-block construction remain unavailable' },
  { id: 'farming', family: 'farming', status: 'unsupported', reason: 'Bedrock tilling, planting and crop-growth action chain not implemented' },
  { id: 'smelt_cook', family: 'crafting', status: 'partial', reason: 'Server-open furnace windows and verified slot transfers are experimental; automated fuel scheduling, cook-cycle monitoring and output collection remain unavailable' },
  { id: 'animal_interaction', family: 'gathering', status: 'unsupported', reason: 'Bedrock entity interaction and inventory-result verification not implemented' },
  { id: 'fishing', family: 'gathering', status: 'unsupported', reason: 'Bedrock rod-use and catch verification not implemented' },
  { id: 'redstone', family: 'building', status: 'unsupported', reason: 'No Bedrock redstone interaction planner or verifier' }
]);

function capability(manifest, name) {
  return manifest?.skills?.find(item => item.name === name) ?? { state: 'blocked', reason: 'capability_not_reported' };
}

function freshness(observedAt, now, ttl) {
  return Number.isFinite(observedAt) && Number.isFinite(now) &&
    now - observedAt >= 0 && now - observedAt <= ttl;
}

function evaluateBedrockSkill(definition, world, manifest, engine = null) {
  if (!world || world.closed || !manifest?.worldReady) {
    return { status: 'blocked', reason: 'authenticated_bedrock_world_required', canStart: false };
  }
  if (definition.workflowId)
    return evaluateBedrockSkillWorkflow(world, manifest, definition.workflowId, engine);
  if (definition.id === 'inspect_world') {
    return { status: 'ready', reason: 'authenticated_bedrock_world_snapshot_available', canStart: true };
  }
  if (definition.id === 'place_single_block') {
    if (world.spawned !== true || !world.position || !world.positionUsable?.())
      return { status: 'blocked', reason: 'fresh_server_position_required', canStart: false };
    if (world.playerGameMode !== 'survival')
      return { status: 'blocked', reason: 'survival_game_mode_required', canStart: false };
    if (world.itemStackNetManager !== true)
      return { status: 'blocked', reason: 'server_authoritative_inventory_not_negotiated', canStart: false };
    if (typeof world.survivalPlacement?.start !== 'function')
      return { status: 'blocked', reason: 'survival_placement_executor_unavailable', canStart: false };
    return { status: 'manual_experimental',
      reason: 'single_survival_item_use_with_server_block_and_inventory_postconditions',
      canStart: true, confirmationRequired: true };
  }
  if (definition.id === 'setup_crafting_table') {
    if (world.spawned !== true || !world.position || !world.positionUsable?.())
      return { status: 'blocked', reason: 'fresh_server_position_required', canStart: false };
    if (world.playerGameMode !== 'survival')
      return { status: 'blocked', reason: 'survival_game_mode_required', canStart: false };
    if (world.itemStackNetManager !== true)
      return { status: 'blocked', reason: 'server_authoritative_inventory_not_negotiated', canStart: false };
    if (typeof world.gameplayTransactions?.startTransfer !== 'function' ||
        typeof world.survivalPlacement?.start !== 'function' ||
        typeof world.containerOpenExecutor?.start !== 'function')
      return { status: 'blocked', reason: 'crafting_table_setup_executors_unavailable', canStart: false };
    const now = typeof world.clock === 'function' ? world.clock() : Date.now();
    const inventory = world.inventoryLedger?.playerInventory?.({ maxAgeMs: 10000 }) ?? null;
    if (inventory?.known !== true || inventory?.fresh !== true || inventory?.fullSnapshotFresh !== true ||
        inventory?.registryKnown !== true || inventory?.unresolvedItemCount !== 0 ||
        inventory?.slotCount !== 36 || !Array.isArray(inventory.items) || !freshness(inventory.observedAt, now, 10000))
      return { status: 'blocked', reason: 'fresh_resolved_36_slot_inventory_required', canStart: false };
    const hasTable = inventory.items.some(item => item?.itemName === 'minecraft:crafting_table' &&
      Number.isInteger(item.count) && item.count > 0 && Number.isInteger(item.slot) && item.slot >= 0 && item.slot <= 35);
    if (!hasTable && world.hasOpenCraftingTable?.() !== true)
      return { status: 'blocked', reason: 'server_observed_crafting_table_required', canStart: false };
    return { status: 'manual_experimental', reason: 'confirmed_table_placement_and_server_open_postconditions',
      canStart: true, confirmationRequired: true };
  }
  if (definition.id === 'plan_resource_progression') {
    const inventory = world.inventoryLedger?.playerInventory?.() ?? null;
    const now = typeof world.clock === 'function' ? world.clock() : Date.now();
    return inventory?.known === true && inventory?.fresh === true && inventory?.fullSnapshotFresh === true &&
      inventory?.registryKnown === true && inventory?.unresolvedItemCount === 0 &&
      Array.isArray(inventory?.items) && freshness(inventory.observedAt, now, 10000)
      ? { status: 'ready', reason: 'fresh_inventory_for_dependency_aware_progression_plan', canStart: true, readOnly: true }
      : { status: 'blocked', reason: 'fresh_resolved_server_inventory_required', canStart: false };
  }
  if (definition.observationPrimitive === 'getRecipeGuide') {
    return { status: 'ready', reason: 'curated_bedrock_recipe_guide_available', canStart: true, readOnly: true };
  }
  if (definition.observationPrimitive) {
    const now = typeof world.clock === 'function' ? world.clock() : Date.now();
    const positionFresh = world.spawned === true && world.position &&
      world.dimension != null && world.receivedChunks?.size > 0 &&
      (typeof world.positionUsable === 'function'
        ? world.positionUsable() === true : freshness(world.lastServerPositionAt, now, 5000));
    if (!positionFresh)
      return { status: 'blocked', reason: 'fresh_position_and_chunk_observation_required', canStart: false };
    if (['getLogsCount', 'getPlanksCount'].includes(definition.observationPrimitive)) {
      try {
        const inventory = world.layerThree?.inventoryItems?.() ?? null;
        if (!inventory?.known || !Number.isFinite(inventory.observedAt) ||
            !isValidInventoryCounts(inventory.counts) || !freshness(inventory.observedAt, now, 10000))
          return { status: 'blocked', reason: 'fresh_server_inventory_required', canStart: false };
        return { status: 'ready', reason: 'fresh_server_inventory_observation', canStart: true,
          readOnly: true, observationPrimitive: definition.observationPrimitive };
      } catch (_) {
        // Readiness is advisory; a broken adapter must never crash catalog rendering.
        return { status: 'blocked', reason: 'fresh_server_inventory_required', canStart: false };
      }
    }
    const terrain = world.terrain?.snapshot?.() ?? {};
    if ((terrain.decodedSections ?? 0) < 1 || (terrain.registryEntries ?? 0) < 1)
      return { status: 'blocked', reason: 'decoded_terrain_registry_unavailable', canStart: false };
    return { status: 'ready', reason: 'decoded_bedrock_terrain_observation', canStart: true,
      readOnly: true, observationPrimitive: definition.observationPrimitive };
  }
  if (definition.id === 'inspect_inventory') {
    const inventory = world.inventoryLedger?.playerInventory?.() ??
      world.layerThree?.inventoryItems?.() ?? null;
    const now = typeof world.clock === 'function' ? world.clock() : Date.now();
    const valid = inventory?.known === true && inventory?.fresh === true &&
      inventory?.registryKnown === true && inventory?.unresolvedItemCount === 0;
    return valid
      ? { status: 'ready', reason: 'fresh_server_authoritative_inventory', canStart: true }
      : { status: 'blocked', reason: 'fresh_resolved_server_inventory_required', canStart: false };
  }

  const required = (definition.requires ?? []).map(name => ({
    name, ...(name === 'explore' ? { state: manifest.localNavigationReady ? 'experimental' : 'blocked',
      reason: manifest.localNavigationReady ? 'bounded_server_verified_navigation' : 'verified_navigation_unavailable' }
      : capability(manifest, name))
  }));
  const blocked = required.find(item => !['ready', 'experimental', 'partial', 'manual_experimental'].includes(item.state));
  if (blocked) return { status: 'blocked', reason: blocked.reason ?? 'bedrock_capability_unavailable', canStart: false };

  if (definition.mode === 'manual_experimental') {
    return { status: 'manual_experimental', reason: 'explicit_user_confirmation_and_server_verification_required',
      canStart: true, confirmationRequired: true };
  }
  if (!world.lifeSenses || !world.intelligence) {
    return { status: 'blocked', reason: 'perception_or_intelligence_unavailable', canStart: false };
  }
  return { status: 'experimental', reason: 'existing_bedrock_agent_with_bounded_server_verified_execution',
    canStart: true, confirmationRequired: true };
}

function bedrockNativeSkillCatalog(world, manifest, engine = null, odysseyCapabilities = {}) {
  const now = typeof world?.clock === 'function' ? world.clock() : Date.now();
  const skills = DEFINITIONS.map(definition => {
    let evaluated;
    try {
      evaluated = evaluateBedrockSkill(definition, world, manifest, engine);
    } catch (_) {
      // Catalog rendering must remain available when an optional Bedrock adapter
      // throws while reporting readiness. Fail this skill closed, not the catalog.
      evaluated = { status: 'blocked', reason: 'skill_readiness_evaluation_failed', canStart: false };
    }
    return { ...definition, ...evaluated, edition: 'bedrock', progression: getSkillProgression(definition.progressionId) };
  });
  const counts = { ready: 0, experimental: 0, manual_experimental: 0, blocked: 0 };
  for (const skill of skills) counts[skill.status] = (counts[skill.status] ?? 0) + 1;
  return {
    version: VERSION,
    edition: 'minecraft_bedrock',
    source: 'minepilot_native',
    total: skills.length,
    executable: skills.filter(skill => skill.canStart && skill.mode !== 'read_only').length,
    readOnly: skills.filter(skill => skill.mode === 'read_only' && skill.canStart).length,
    counts,
    progression: skillProgressionSnapshot({
      worldReady: manifest?.worldReady === true,
      navigationReady: manifest?.localNavigationReady === true
    }),
    skills,
    // All 183 ODYSSEY compositions are represented as MinePilot-owned Bedrock
    // registry entries. Unsupported execution remains gated until a concrete
    // Bedrock executor and authoritative postcondition are registered.
    odyssey: summarizeBedrockNativeOdysseyCatalog(odysseyCapabilities),
    roadmap: ROADMAP.map(item => ({ ...item })),
    policy: {
      javaEditionRuntime: false,
      mineflayerRuntime: false,
      arbitraryCodeExecution: false,
      requireFreshServerEvidence: true,
      requireUserConfirmationForActions: true,
      unsupportedSkillsCanExecute: false
    }
  };
}

function executeBedrockNativeObservation(bridge, skillId, args = {}) {
  const definition = DEFINITIONS.find(item => item.id === skillId);
  if (!definition) return { status: 'rejected', reason: 'unknown_bedrock_native_skill', executable: false };
  if (definition.mode !== 'read_only' || typeof definition.observationPrimitive !== 'string')
    return { status: 'rejected', reason: 'skill_is_not_a_read_only_observation', executable: false };
  let result;
  if (definition.observationPrimitive === 'planResourceProgression') {
    result = planBedrockResourceProgression(bridge, args.goalId ?? args.goal, args);
  } else if (definition.observationPrimitive === 'getRecipeGuide') {
    const snapshot = bridge.recipeCatalog?.snapshot?.(64) ?? {};
    result = { status: 'ok', reason: 'bedrock_recipe_guide', readOnly: true, executed: false,
      guide: snapshot.guide ?? [], serverRecipes: snapshot.recipes ?? [],
      serverRecipeCount: snapshot.supported ?? 0 };
  } else {
    result = executeBedrockObservation(bridge, definition.observationPrimitive, args);
  }
  getBedrockSkillCoordinator(bridge).emit('skill.observed',{skillId, status:result?.status??'unknown',
    reason:result?.reason??'observation_completed'});
  return result;
}

function startBedrockNativeSkill(world, manifest, engine, skillId, options = {}) {
  const definition = DEFINITIONS.find(item => item.id === skillId);
  if (!definition) return { status: 'rejected', reason: 'unknown_bedrock_native_skill' };
  if (definition.mode === 'read_only')
    return { status: 'rejected', reason: 'read_only_skill_does_not_start_gameplay_task' };
  const evaluated = evaluateBedrockSkill(definition, world, manifest, engine);
  if (!evaluated.canStart) return { status: 'rejected', reason: evaluated.reason };
  if (options.confirmed !== true)
    return { status: 'rejected', reason: 'confirmation_required' };
  if (definition.workflowId)
    return startBedrockSkillWorkflow(world, manifest, engine, definition.workflowId, options);
  if (definition.mode === 'manual_experimental')
    return { status: 'rejected', reason: 'manual_experimental_executor_requires_dedicated_action_path' };
  if (!engine || typeof engine.start !== 'function')
    return { status: 'rejected', reason: 'bedrock_learning_engine_unavailable' };
  const started = engine.start(world, manifest, definition.taskId, { confirmed: true });
  if (started?.status === 'accepted') {
    const coordinator = getBedrockSkillCoordinator(world);
    coordinator.publish('skill.active',{skillId,taskId:definition.taskId,status:'running'},
      {dimension:world.dimension,ttlMs:120000,source:'bedrock_native_skill'});
    coordinator.emit('skill.started',{skillId,taskId:definition.taskId,mode:definition.mode});
  }
  return started;
}

module.exports = {
  VERSION, DEFINITIONS, ROADMAP, bedrockNativeSkillCatalog,
  evaluateBedrockSkill, executeBedrockNativeObservation, startBedrockNativeSkill,
  planBedrockNativeOdysseySkill
};
