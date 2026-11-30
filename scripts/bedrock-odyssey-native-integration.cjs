'use strict';

// Converts every ODYSSEY composition into a MinePilot-owned Bedrock skill
// registry entry. This is a metadata/action-contract migration layer: it never
// loads upstream JavaScript, Mineflayer, or an ODYSSEY autopilot runtime.

const { CATALOG, evaluateOdysseySkill, listOdysseySkills, planOdysseySkill } =
  require('./bedrock-odyssey-skill-library.cjs');
const { PRIMITIVES } = require('./bedrock-odyssey-bedrock-adapter.cjs');

const VERSION = 'minepilot.odyssey-bedrock-native.v1';

const API_ADAPTERS = Object.freeze({
  equip: {
    bedrock: 'server_confirmed_hotbar_or_equipment_transaction',
    status: 'partial',
    note: 'Hotbar selection exists for four tools; armor/offhand and inventory equipment moves still need executors.'
  },
  inventory: {
    bedrock: 'bedrock_inventory_ledger',
    status: 'available_read_only',
    note: 'Use fresh, registry-resolved authoritative snapshots and revisioned slot deltas.'
  },
  item_use: {
    bedrock: 'bedrock_item_use_transaction',
    status: 'blocked',
    note: 'A general item-use transaction and host acknowledgement are not registered.'
  },
  pathfinder: {
    bedrock: 'bedrock_gameplay_agent_and_shared_navigation',
    status: 'experimental',
    note: 'Use the existing single movement owner, decoded voxel routes and server-position verification.'
  },
  place_block: {
    bedrock: 'bedrock_verified_block_placement',
    status: 'partial',
    note: 'Only a guarded single-block operator path is available; survival placement and multi-block blueprints remain blocked.'
  },
  world_query: {
    bedrock: 'decoded_bedrock_terrain_and_entity_observations',
    status: 'partial',
    note: 'Only loaded, decoded and fresh observations may be used; unknown cells and entities remain unknown.'
  }
});

const FAMILY_CONTRACTS = Object.freeze({
  breed: {
    consumes: ['inventory.items', 'entities.animals', 'entity.interaction.range', 'survival.safety'],
    produces: ['entities.breeding_state', 'inventory.animal_products'],
    connectsTo: ['collect', 'equip', 'kill', 'make', 'cook']
  },
  catch: {
    consumes: ['inventory.rod', 'terrain.water', 'navigation.safe_approach', 'survival.safety'],
    produces: ['inventory.fish', 'progression.food_supply'],
    connectsTo: ['craft', 'equip', 'collect', 'cook', 'make']
  },
  collect: {
    consumes: ['world.blocks', 'world.entities', 'navigation.route', 'inventory.baseline', 'equipment.tool'],
    produces: ['inventory.resource_delta', 'world.resource_target', 'progression.material_supply'],
    connectsTo: ['mine', 'craft', 'equip', 'hoe', 'plant', 'smelt', 'deposit', 'make']
  },
  cook: {
    consumes: ['inventory.raw_food', 'furnace.slots', 'furnace.fuel', 'survival.safety'],
    produces: ['inventory.cooked_food', 'survival.food_supply'],
    connectsTo: ['collect', 'kill', 'smelt', 'make', 'breed']
  },
  craft: {
    consumes: ['inventory.ingredients', 'recipes.bedrock', 'stations.crafting_table', 'equipment.tool'],
    produces: ['inventory.crafted_output', 'equipment.available', 'building.materials'],
    connectsTo: ['collect', 'mine', 'smelt', 'equip', 'place', 'deposit', 'make']
  },
  deposit: {
    consumes: ['inventory.snapshot', 'container.slots', 'inventory.protected_items'],
    produces: ['container.transfer_receipt', 'inventory.capacity'],
    connectsTo: ['collect', 'craft', 'equip', 'mine', 'smelt', 'plant']
  },
  equip: {
    consumes: ['inventory.items', 'equipment.durability', 'recipes.requirements'],
    produces: ['equipment.selected_tool', 'equipment.held_item', 'equipment.defense'],
    connectsTo: ['mine', 'collect', 'kill', 'hoe', 'catch', 'shear', 'craft']
  },
  hoe: {
    consumes: ['inventory.hoe', 'terrain.soil', 'navigation.safe_position'],
    produces: ['world.farmland_state'],
    connectsTo: ['plant', 'collect', 'breed']
  },
  kill: {
    consumes: ['entities.target', 'entity.threat_score', 'equipment.weapon', 'survival.health', 'navigation.route'],
    produces: ['entities.defeat_evidence', 'inventory.loot_delta', 'survival.food_supply'],
    connectsTo: ['equip', 'collect', 'cook', 'make', 'breed']
  },
  make: {
    consumes: ['inventory.ingredients', 'recipes.bedrock', 'survival.food_supply'],
    produces: ['inventory.food_or_item_output'],
    connectsTo: ['craft', 'collect', 'cook']
  },
  mine: {
    consumes: ['world.blocks', 'world.dimension', 'navigation.reachability', 'equipment.tool_tier', 'inventory.baseline'],
    produces: ['world.block_change', 'inventory.resource_delta', 'progression.material_supply'],
    connectsTo: ['collect', 'craft', 'equip', 'smelt', 'place', 'deposit']
  },
  place: {
    consumes: ['inventory.block_stack', 'world.target_cell', 'world.support_face', 'navigation.reachability'],
    produces: ['world.block_placement_receipt', 'building.structure_progress'],
    connectsTo: ['craft', 'deposit', 'plant', 'hoe', 'smelt']
  },
  plant: {
    consumes: ['inventory.seeds', 'world.farmland_state', 'world.crop_state'],
    produces: ['world.crop_state', 'survival.food_supply', 'progression.farm_yield'],
    connectsTo: ['hoe', 'collect', 'cook', 'breed']
  },
  shear: {
    consumes: ['inventory.shears', 'entities.sheep', 'entity.interaction.range'],
    produces: ['inventory.wool_delta'],
    connectsTo: ['equip', 'collect', 'craft', 'place']
  },
  smelt: {
    consumes: ['inventory.ore_or_input', 'inventory.fuel', 'furnace.slots', 'survival.safety'],
    produces: ['inventory.ingot_or_output_delta', 'progression.processed_materials'],
    connectsTo: ['mine', 'collect', 'craft', 'cook', 'deposit']
  },
  takeAndMove: {
    consumes: ['entities.vehicle', 'terrain.rail_or_route', 'navigation.route', 'survival.safety'],
    produces: ['navigation.vehicle_state', 'world.position_delta'],
    connectsTo: ['collect', 'mine', 'place', 'deposit']
  }
});

const HARD_BLOCKED_CAPABILITIES = new Set([
  'block_placement', 'breed_animals', 'bucket_use', 'collect_resources', 'combat',
  'container_transfer', 'cook', 'craft', 'equip_items', 'farming', 'fishing',
  'shear_animals', 'smelt', 'vehicle_control'
]);

const FAMILY_NAMES = Object.keys(FAMILY_CONTRACTS).sort();

function titleFor(id) {
  return String(id).split('_').filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1)).join(' ');
}

function capabilityState(capabilities, name) {
  const value = capabilities?.[name];
  const state = typeof value === 'string' ? value : value?.state;
  return typeof state === 'string' ? state : 'blocked';
}

function buildSkill(skill, capabilities) {
  const compatibility = evaluateOdysseySkill(skill.id, capabilities);
  const contract = FAMILY_CONTRACTS[skill.family];
  const unsupportedApis = (skill.directBotApis ?? []).filter(name =>
    !API_ADAPTERS[name] || ['blocked'].includes(API_ADAPTERS[name].status));
  const gaps = [...new Set([
    ...(skill.requiredCapabilities ?? []).filter(name =>
      HARD_BLOCKED_CAPABILITIES.has(name) ||
      !['ready', 'experimental', 'partial', 'manual_experimental'].includes(capabilityState(capabilities, name))),
    ...(compatibility.blockedCapabilities ?? []).map(item => 'capability:' + item.name),
    ...(compatibility.partialCapabilities ?? []).map(item => 'partial_capability:' + item.name),
    ...(compatibility.manualCapabilities ?? []).map(item => 'manual_capability:' + item.name),
    ...(compatibility.blockedPrimitives ?? []).map(item => 'primitive:' + item.name),
    ...(compatibility.partialPrimitives ?? []).map(item => 'partial_primitive:' + item.name),
    ...(compatibility.manualPrimitives ?? []).map(item => 'manual_primitive:' + item.name),
    ...unsupportedApis.map(name => 'api:' + name)
  ])].sort();
  const connectedFamilies = [...new Set(contract.connectsTo)].sort();
  const directDependencies = [...new Set(skill.dependencies ?? [])].sort();
  return {
    id: 'odyssey_' + skill.id,
    upstreamId: skill.id,
    title: titleFor(skill.id),
    family: skill.family,
    description: skill.description,
    edition: 'minecraft_bedrock',
    registryOwner: 'minepilot_native',
    executionOwner: 'minepilot_bedrock_runtime',
    migration: {
      state: 'registered',
      sourceMetadataPreserved: true,
      upstreamExecutableCodeImported: false,
      externalAutopilotEnabled: false,
      arbitraryCodeExecution: false
    },
    requirements: {
      capabilities: [...new Set(skill.requiredCapabilities ?? [])].sort(),
      primitives: [...new Set(skill.primitiveCalls ?? [])].sort(),
      sourceApis: [...new Set(skill.directBotApis ?? [])].sort(),
      directDependencies
    },
    bedrockAdaptation: {
      primitiveContracts: [...new Set(skill.primitiveCalls ?? [])].map(name => ({
        name,
        capability: PRIMITIVES[name]?.capability ?? null,
        action: PRIMITIVES[name]?.action ?? null,
        executor: PRIMITIVES[name]?.executor ?? null,
        mode: PRIMITIVES[name]?.mode ?? 'unsupported'
      })),
      apiContracts: [...new Set(skill.directBotApis ?? [])].map(name => ({
        name, ...(API_ADAPTERS[name] ?? { bedrock: null, status: 'blocked',
          note: 'No audited Bedrock replacement is registered.' })
      })),
      compatibilityBand: compatibility.status === 'blocked' || unsupportedApis.length
        ? 'requires_bedrock_executor_or_prerequisite'
        : compatibility.status === 'manual' || compatibility.status === 'partial' || gaps.length
          ? 'experimental_candidate' : 'closest_existing_bedrock_fit',
      remainingGaps: gaps,
      unmappedSourceApis: unsupportedApis
    },
    crossConnections: {
      consumesArtifacts: [...contract.consumes],
      publishesArtifacts: [...contract.produces],
      connectsToFamilies: connectedFamilies,
      prerequisiteSkillIds: directDependencies.map(id => 'odyssey_' + id),
      connected: connectedFamilies.length > 0 || directDependencies.length > 0
    },
    compatibility: {
      status: compatibility.status,
      reason: compatibility.reason,
      executable: false,
      dispatchAllowed: false,
      blockedCapabilities: compatibility.blockedCapabilities ?? [],
      partialCapabilities: compatibility.partialCapabilities ?? [],
      manualCapabilities: compatibility.manualCapabilities ?? [],
      blockedPrimitives: compatibility.blockedPrimitives ?? [],
      dependencyOrder: compatibility.dependencyOrder ?? []
    }
  };
}

function buildBedrockNativeOdysseyCatalog(capabilities = {}) {
  const listed = listOdysseySkills({ capabilities, limit: 183 });
  const skills = listed.map(skill => buildSkill(skill, capabilities));
  const familyCounts = Object.fromEntries(FAMILY_NAMES.map(family =>
    [family, skills.filter(skill => skill.family === family).length]));
  const statusCounts = { ready: 0, partial: 0, manual: 0, blocked: 0 };
  for (const skill of skills) statusCounts[skill.compatibility.status] =
    (statusCounts[skill.compatibility.status] ?? 0) + 1;
  const crossConnected = skills.filter(skill => skill.crossConnections.connected).length;
  return {
    version: VERSION,
    source: 'odyssey_metadata_bedrock_adaptation',
    registryOwner: 'minepilot_native',
    total: skills.length,
    primitiveSkillsReferenceCount: CATALOG.publishedCounts.primitiveSkills,
    compositionCount: CATALOG.publishedCounts.compositionalSkills,
    familyCounts,
    statusCounts,
    crossConnectedSkillCount: crossConnected,
    executableCount: 0,
    execution: 'native_registry_and_dependency_preview_only',
    skills,
    policy: {
      upstreamMineflayerRuntime: false,
      externalOdysseyAutopilot: false,
      generatedCodeExecution: false,
      unsupportedCapabilitiesFailClosed: true,
      requireSingleBedrockActionOwner: true,
      requireFreshServerEvidence: true,
      requireVerifiedPostconditions: true,
      executionRequiresNativeCompositeExecutor: true
    }
  };
}

function summarizeBedrockNativeOdysseyCatalog(capabilities = {}) {
  const statusCounts = { ready: 0, partial: 0, manual: 0, blocked: 0 };
  for (const skill of CATALOG.compositions) {
    const status = evaluateOdysseySkill(skill.id, capabilities).status;
    statusCounts[status] = (statusCounts[status] ?? 0) + 1;
  }
  const crossConnectedSkillCount = CATALOG.compositions.filter(skill =>
    FAMILY_CONTRACTS[skill.family]?.connectsTo?.length > 0 || (skill.dependencies?.length ?? 0) > 0).length;
  return {
    version: VERSION, source: 'odyssey_metadata_bedrock_adaptation',
    registryOwner: 'minepilot_native', total: CATALOG.compositions.length,
    primitiveSkillsReferenceCount: CATALOG.publishedCounts.primitiveSkills,
    compositionCount: CATALOG.publishedCounts.compositionalSkills,
    familyCounts: { ...CATALOG.familyCounts }, statusCounts,
    crossConnectedSkillCount, executableCount: 0,
    execution: 'native_registry_and_dependency_preview_only',
    catalogIncludedInStatus: false,
    policy: {
      upstreamMineflayerRuntime: false, externalOdysseyAutopilot: false,
      generatedCodeExecution: false, unsupportedCapabilitiesFailClosed: true,
      requireSingleBedrockActionOwner: true, requireFreshServerEvidence: true,
      requireVerifiedPostconditions: true, executionRequiresNativeCompositeExecutor: true
    }
  };
}
function planBedrockNativeOdysseySkill(skillId, capabilities = {}) {
  const plan = planOdysseySkill(skillId, capabilities);
  if (plan.status === 'rejected') return plan;
  const skill = CATALOG.compositions.find(item => item.id === skillId);
  const native = skill ? buildSkill(skill, capabilities) : null;
  return {
    ...plan,
    nativeSkillId: native?.id ?? null,
    title: native?.title ?? skillId,
    family: native?.family ?? null,
    crossConnections: native?.crossConnections ?? null,
    compatibilityBand: native?.bedrockAdaptation?.compatibilityBand ?? 'unknown',
    remainingGaps: native?.bedrockAdaptation?.remainingGaps ?? [],
    status: plan.status === 'blocked' ? 'blocked' : 'preview',
    executable: false,
    dispatchAllowed: false,
    execution: 'bedrock_native_composition_preview_only',
    reason: plan.status === 'blocked' ? plan.reason
      : 'composite_executor_and_verified_workflow_not_registered'
  };
}

function validateBedrockNativeOdysseyCatalog() {
  if (CATALOG.compositions.length !== 183) return false;
  const ids = new Set();
  for (const skill of CATALOG.compositions) {
    if (!skill || ids.has(skill.id) || !FAMILY_CONTRACTS[skill.family]) return false;
    ids.add(skill.id);
    if ((skill.directBotApis ?? []).some(name => !API_ADAPTERS[name])) return false;
    if ((skill.primitiveCalls ?? []).some(name => !PRIMITIVES[name])) return false;
    if ((skill.dependencies ?? []).some(id => !CATALOG.compositions.some(item => item.id === id))) return false;
  }
  return ids.size === 183 && FAMILY_NAMES.length === 16;
}

if (!validateBedrockNativeOdysseyCatalog())
  throw new Error('ODYSSEY Bedrock-native migration registry is incomplete');

module.exports = {
  VERSION, API_ADAPTERS, FAMILY_CONTRACTS, HARD_BLOCKED_CAPABILITIES,
  buildBedrockNativeOdysseyCatalog, summarizeBedrockNativeOdysseyCatalog,
  planBedrockNativeOdysseySkill,
  validateBedrockNativeOdysseyCatalog
};
