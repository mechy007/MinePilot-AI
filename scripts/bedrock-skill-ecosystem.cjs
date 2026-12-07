'use strict';

// Shared Bedrock skill dependency graph and bounded multi-skill mission runner.
// Workflows reuse the existing single-owner learning/gameplay agent. This module
// never emits packets, controls movement directly, or invents an action executor.

const { SKILLS, getSkillProgression } = require('./bedrock-skill-progression.cjs');
const { COMPOSITE_SKILLS, taskPreflight } = require('./bedrock-open-world-skills.cjs');
const { getBedrockSkillCoordinator } = require('./bedrock-skill-coordinator.cjs');

const VERSION = 'minepilot.bedrock-skill-ecosystem.v1';

const EDGES = Object.freeze([
  ['world_inspection', 'inventory_observation', 'world_inventory_context'],
  ['world_inspection', 'terrain_awareness', 'decoded_world_terrain'],
  ['world_inspection', 'layered_world_analysis', 'shared_observation_generation'],
  ['world_inspection', 'entity_awareness', 'world_entity_context'],
  ['world_inspection', 'observation_freshness', 'observation_timestamp_context'],
  ['world_inspection', 'container_open', 'dimension_and_spawn_context_for_container_use'],
  ['terrain_awareness', 'container_open', 'decoded_supported_container_block'],
  ['inventory_observation', 'container_open', 'fresh_held_item_and_inventory_baseline'],
  ['container_open', 'container_transfer', 'server_open_window_ownership'],
  ['inventory_observation', 'container_transfer', 'authoritative_source_destination_stack_baselines'],
  ['observation_freshness', 'container_transfer', 'fresh_inventory_transaction_window'],
  ['survival_safety', 'container_open', 'survival_state_container_interaction_gate'],
  ['container_transfer', 'inventory_observation', 'server_verified_transfer_inventory_reconciliation'],
  ['world_inspection', 'inspect_block_above', 'player_position_and_dimension_context'],
  ['world_inspection', 'inspect_blocks_around', 'bounded_world_observation_context'],
  ['world_inspection', 'find_safe_position', 'player_position_and_collision_context'],
  ['inspect_block_above', 'terrain_awareness', 'vertical_block_observation'],
  ['inspect_blocks_around', 'terrain_awareness', 'bounded_nearby_block_observations'],
  ['find_safe_position', 'pathfinding', 'verified_safe_position_candidate'],
  ['terrain_awareness', 'obstacle_avoidance', 'collision_classification'],
  ['obstacle_avoidance', 'pathfinding', 'hazard_free_route_constraints'],
  ['layered_world_analysis', 'entity_awareness', 'consistent_spatial_entity_snapshot'],
  ['observation_freshness', 'entity_awareness', 'fresh_entity_records'],
  ['observation_freshness', 'survival_safety', 'fresh_survival_observations'],
  ['entity_awareness', 'player_follow', 'selected_player_observation'],
  ['entity_awareness', 'observed_drop_retrieval', 'observed_item_entity'],
  ['inventory_observation', 'count_logs', 'resolved_log_inventory'],
  ['inventory_observation', 'resource_progression', 'authoritative_material_and_tool_baseline'],
  ['count_logs', 'resource_progression', 'verified_hand_gatherable_log_supply'],
  ['count_planks', 'resource_progression', 'verified_plank_supply_for_tools_and_station'],
  ['recipe_knowledge', 'resource_progression', 'server_recipe_and_station_constraints'],
  ['wood_gathering', 'resource_progression', 'verified_wood_delta_for_crafting_chain'],
  ['stone_gathering', 'resource_progression', 'verified_cobblestone_delta_for_tool_upgrade'],
  ['resource_progression', 'wood_gathering', 'missing_log_prerequisite'],
  ['resource_progression', 'stone_gathering', 'tool_verified_stone_mining_gate'],
  ['resource_progression', 'inventory_observation', 'post_action_inventory_reconciliation'],
  ['world_inspection', 'wood_gathering', 'fresh_position_and_loaded_terrain'],
  ['world_inspection', 'stone_gathering', 'fresh_position_and_loaded_terrain'],
  ['terrain_awareness', 'wood_gathering', 'verified_log_target'],
  ['terrain_awareness', 'stone_gathering', 'verified_stone_target'],
  ['inventory_observation', 'wood_gathering', 'pre_mining_inventory_baseline'],
  ['inventory_observation', 'stone_gathering', 'pre_mining_inventory_baseline'],
  ['inventory_observation', 'recipe_knowledge', 'resolved_inventory_for_recipe_planning'],
  ['recipe_knowledge', 'wood_gathering', 'wood_to_planks_progression'],
  ['recipe_knowledge', 'stone_gathering', 'cobblestone_to_stone_tool_progression'],
  ['wood_gathering', 'inventory_observation', 'verified_wood_inventory_delta'],
  ['stone_gathering', 'inventory_observation', 'verified_stone_inventory_delta'],
  ['recipe_knowledge', 'single_recipe_crafting', 'recipe_layout_and_station_requirements'],
  ['inventory_observation', 'count_planks', 'resolved_plank_inventory'],
  ['inventory_observation', 'observed_drop_retrieval', 'authoritative_inventory_baseline'],
  ['inventory_observation', 'single_block_mining', 'tool_and_resource_inventory'],
  ['terrain_awareness', 'single_block_mining', 'observed_mining_target'],
  ['count_logs', 'single_recipe_crafting', 'verified_log_material_count'],
  ['count_planks', 'single_recipe_crafting', 'verified_plank_material_count'],
  ['inventory_observation', 'single_recipe_crafting', 'authoritative_crafting_inventory'],
  ['inventory_observation', 'crafting_table_setup', 'server-observed table stack and resolved slot map'],
  ['terrain_awareness', 'crafting_table_setup', 'safe support and placement cell'],
  ['survival_safety', 'crafting_table_setup', 'survival-only placement safety gate'],
  ['movement_priority', 'crafting_table_setup', 'exclusive table setup action ownership'],
  ['crafting_table_setup', 'single_recipe_crafting', 'server-verified 3x3 crafting session'],
  ['crafting_table_setup', 'inventory_observation', 'verified table transfer and inventory reconciliation'],
  ['terrain_awareness', 'single_block_placement', 'verified_air_target'],
  ['inventory_observation', 'single_block_placement', 'placement_item_stack'],
  ['survival_safety', 'pathfinding', 'safety_constrained_navigation'],
  ['pathfinding', 'return_home', 'same_dimension_home_route'],
  ['pathfinding', 'player_follow', 'verified_player_approach_route'],
  ['pathfinding', 'observed_drop_retrieval', 'verified_drop_approach_route'],
  ['pathfinding', 'automated_jump', 'verified_step_up_waypoint'],
  ['pathfinding', 'automated_sprint', 'verified_flat_corridor'],
  ['pathfinding', 'swimming_navigation', 'verified_water_route'],
  ['pathfinding', 'climb_navigation', 'verified_climb_route'],
  ['swimming_navigation', 'pathfinding', 'water_traversal_cost_and_clearance'],
  ['climb_navigation', 'pathfinding', 'climb_traversal_and_attachment'],
  ['pathfinding', 'movement_recovery', 'route_replanning_after_no_progress'],
  ['movement_recovery', 'pathfinding', 'temporarily_blocked_failed_waypoint'],
  ['world_inspection', 'movement_recovery', 'dimension_scoped_recovery_context'],
  ['terrain_awareness', 'swimming_navigation', 'decoded_water_and_body_clearance'],
  ['terrain_awareness', 'climb_navigation', 'decoded_climbable_blocks'],
  ['world_inspection', 'movement_priority', 'authenticated_session_control_context'],
  ['movement_priority', 'manual_movement', 'manual_control_ownership'],
  ['manual_movement', 'movement_priority', 'manual_preemption_and_release'],
  ['automated_jump', 'pathfinding', 'verified_jump_outcome'],
  ['automated_sprint', 'pathfinding', 'verified_sprint_outcome'],
  ['single_block_mining', 'inventory_observation', 'server_confirmed_mining_inventory_delta'],
  ['single_recipe_crafting', 'inventory_observation', 'server_confirmed_crafting_inventory_delta'],
  ['single_block_placement', 'world_inspection', 'server_confirmed_block_update'],
  ['survival_safety', 'guardian_companion', 'survival_gate_for_guardian_mission'],
  ['player_follow', 'guardian_companion', 'selected_player_for_guardian_mission'],
  ['return_home', 'guardian_companion', 'verified_home_completion'],
  ['pathfinding', 'scout_and_return', 'safe_scout_route'],
  ['return_home', 'scout_and_return', 'return_route'],
  ['observed_drop_retrieval', 'collect_and_return', 'server_confirmed_resource_pickup'],
  ['return_home', 'collect_and_return', 'return_route_after_collection'],
  ['player_follow', 'escort_and_return', 'selected_player_escort'],
  ['return_home', 'escort_and_return', 'home_route_after_escort'],
  // Cross-domain links are data contracts: they connect evidence and safety
  // gates, but never create an executor for a capability that is not implemented.
  ['world_inspection', 'pathfinding', 'dimension_and_spawn_reference'],
  ['world_inspection', 'return_home', 'current_dimension_for_home_validation'],
  ['world_inspection', 'survival_safety', 'world_context_for_survival_assessment'],
  ['world_inspection', 'recipe_knowledge', 'bedrock_edition_recipe_context'],
  ['world_inspection', 'single_block_placement', 'dimension_and_world_write_context'],
  ['observation_freshness', 'terrain_awareness', 'fresh_terrain_observation_window'],
  ['observation_freshness', 'inventory_observation', 'fresh_inventory_readiness_gate'],
  ['observation_freshness', 'pathfinding', 'fresh_route_observation_gate'],
  ['observation_freshness', 'find_safe_position', 'fresh_safe_position_search_window'],
  ['observation_freshness', 'wood_gathering', 'fresh_wood_target_and_inventory_gate'],
  ['observation_freshness', 'stone_gathering', 'fresh_stone_target_and_inventory_gate'],
  ['observation_freshness', 'single_block_mining', 'fresh_mining_target_gate'],
  ['observation_freshness', 'single_recipe_crafting', 'fresh_crafting_inventory_gate'],
  ['observation_freshness', 'single_block_placement', 'fresh_placement_target_gate'],
  ['layered_world_analysis', 'terrain_awareness', 'multi_resolution_collision_and_hazard_context'],
  ['layered_world_analysis', 'obstacle_avoidance', 'primary_secondary_tertiary_hazard_layers'],
  ['layered_world_analysis', 'pathfinding', 'graded_route_cost_and_confidence'],
  ['layered_world_analysis', 'pathfinding', 'multi_scale_exploration_constraints'],
  ['terrain_awareness', 'find_safe_position', 'known_footing_and_headroom_candidate'],
  ['terrain_awareness', 'single_block_placement', 'placement_support_and_neighbour_context'],
  ['terrain_awareness', 'wood_gathering', 'decoded_wood_target_and_reach_context'],
  ['terrain_awareness', 'stone_gathering', 'decoded_stone_target_and_reach_context'],
  ['pathfinding', 'wood_gathering', 'safe_approach_to_selected_wood_target'],
  ['pathfinding', 'stone_gathering', 'safe_approach_to_selected_stone_target'],
  ['pathfinding', 'single_block_mining', 'safe_mining_approach_and_escape_route'],
  ['survival_safety', 'automated_jump', 'health_and_fall_risk_jump_gate'],
  ['survival_safety', 'automated_sprint', 'health_hunger_and_hazard_sprint_gate'],
  ['survival_safety', 'wood_gathering', 'survival_safe_resource_action_gate'],
  ['survival_safety', 'stone_gathering', 'survival_safe_mining_action_gate'],
  ['survival_safety', 'single_block_mining', 'health_and_hazard_mining_gate'],
  ['survival_safety', 'single_recipe_crafting', 'survival_state_crafting_priority'],
  ['survival_safety', 'return_home', 'emergency_return_priority'],
  ['survival_safety', 'player_follow', 'survival_constrained_following'],
  ['survival_safety', 'scout_and_return', 'survival_limits_for_scout_mission'],
  ['entity_awareness', 'survival_safety', 'nearby_entity_threat_inputs'],
  ['entity_awareness', 'guardian_companion', 'visible_player_and_threat_context'],
  ['entity_awareness', 'scout_and_return', 'entity_avoidance_during_scout'],
  ['entity_awareness', 'escort_and_return', 'selected_player_and_route_risk_context'],
  ['inventory_observation', 'wood_gathering', 'fresh_hotbar_slot_and_item_identity_for_resource_actions'],
  ['inventory_observation', 'survival_safety', 'food_reserves_and_inventory_capacity'],
  ['inventory_observation', 'guardian_companion', 'equipment_and_resource_readiness'],
  ['inventory_observation', 'single_block_mining', 'tool_and_remaining_durability_context'],
  ['inventory_observation', 'single_block_placement', 'available_block_stack_and_quantity'],
  ['inventory_observation', 'collect_and_return', 'capacity_before_drop_retrieval'],
  ['count_logs', 'recipe_knowledge', 'verified_logs_for_recipe_requirements'],
  ['count_planks', 'recipe_knowledge', 'verified_planks_for_recipe_requirements'],
  ['recipe_knowledge', 'count_logs', 'recipe_driven_log_deficit_check'],
  ['recipe_knowledge', 'count_planks', 'recipe_driven_plank_deficit_check'],
  ['wood_gathering', 'count_logs', 'post_gather_log_count_verification'],
  ['wood_gathering', 'recipe_knowledge', 'verified_wood_as_recipe_ingredient'],
  ['stone_gathering', 'recipe_knowledge', 'verified_stone_as_recipe_ingredient'],
  ['wood_gathering', 'single_recipe_crafting', 'verified_logs_for_supported_craft'],
  ['stone_gathering', 'single_recipe_crafting', 'verified_cobblestone_for_supported_craft'],
  ['inventory_observation', 'wood_gathering', 'server_verified_axe_when_available'],
  ['inventory_observation', 'stone_gathering', 'server_verified_pickaxe_required'],
  ['inventory_observation', 'single_block_mining', 'server_verified_tool_before_mining'],
  ['movement_priority', 'player_follow', 'exclusive_follow_movement_ownership'],
  ['movement_priority', 'return_home', 'exclusive_homeward_movement_ownership'],
  ['movement_priority', 'wood_gathering', 'exclusive_wood_break_action_ownership'],
  ['movement_priority', 'stone_gathering', 'exclusive_stone_break_action_ownership'],
  ['movement_priority', 'single_block_mining', 'exclusive_mining_action_ownership'],
  ['movement_priority', 'single_recipe_crafting', 'exclusive_crafting_action_ownership'],
  ['movement_priority', 'single_block_placement', 'exclusive_placement_action_ownership'],
  ['manual_movement', 'player_follow', 'manual_override_suspends_follow'],
  ['manual_movement', 'return_home', 'manual_override_suspends_return'],
  ['manual_movement', 'wood_gathering', 'manual_override_suspends_wood_gathering'],
  ['manual_movement', 'stone_gathering', 'manual_override_suspends_stone_gathering'],
  ['manual_movement', 'single_block_mining', 'manual_override_suspends_mining'],
  ['manual_movement', 'single_recipe_crafting', 'manual_override_suspends_crafting'],
  ['manual_movement', 'single_block_placement', 'manual_override_suspends_placement'],
  ['world_inspection', 'scout_and_return', 'dimension_and_world_bounds_for_scout'],
  ['terrain_awareness', 'scout_and_return', 'terrain_risk_budget_for_scout'],
  ['observation_freshness', 'scout_and_return', 'fresh_world_state_for_scout'],
  ['pathfinding', 'guardian_companion', 'guardian_route_and_reposition_context'],
  ['survival_safety', 'guardian_companion', 'guardian_retreat_and_emergency_gate'],
  ['entity_awareness', 'player_follow', 'selected_player_visibility_and_distance'],
  ['inventory_observation', 'wood_gathering', 'inventory_headroom_before_wood_gather'],
  ['inventory_observation', 'stone_gathering', 'inventory_headroom_before_stone_gather'],
  ['inventory_observation', 'wood_gathering', 'wood_collection_baseline'],
  ['inventory_observation', 'stone_gathering', 'stone_collection_baseline'],
  ['recipe_knowledge', 'collect_and_return', 'recipe_aware_selected_drop_goal'],
  ['pathfinding', 'collect_and_return', 'resource_retrieval_route_constraints'],
  ['survival_safety', 'collect_and_return', 'survival_gate_for_resource_retrieval'],
  ['observation_freshness', 'guardian_companion', 'fresh_observations_for_guardian_handoffs'],
  ['observation_freshness', 'escort_and_return', 'fresh_player_and_home_state']
].map(([from, to, artifact]) => Object.freeze({ from, to, artifact })));

// Capability solutions describe the missing executors and acceptance gates.
// They are intentionally visible as gaps until the required Bedrock actions and
// server-authoritative postconditions exist; graph connectivity does not unlock them.
const CAPABILITY_SOLUTIONS = Object.freeze([
  { id: 'movement_feedback_and_ownership', family: 'control', status: 'partial',
    title: 'Reliable movement feedback and one action owner',
    currentLimit: 'Inputs, movement ownership and server position must remain continuously reconciled across manual control and autonomy.',
    solution: 'Use one priority arbiter for manual, navigation and gameplay actions; correlate each input tick with server position, collision outcome and correction packets; stop on drift, timeout or ownership loss.',
    dependsOn: ['manual_movement','movement_priority','pathfinding','terrain_awareness','observation_freshness'],
    acceptanceEvidence: ['input request and outbound tick share a correlation ID','server position delta or explicit correction is recorded','manual input preempts and safely releases every autonomous owner'] },
  { id: 'coherent_world_observation', family: 'perception', status: 'partial',
    title: 'Consistent perception across all analysis layers',
    currentLimit: 'Perception quality depends on decoded and fresh Bedrock terrain, entity, inventory and dimension data.',
    solution: 'Publish versioned observation snapshots with generation, dimension, timestamp, coverage and unknown-cell counts; all three analysis layers consume the same generation while retaining separate resolution budgets.',
    dependsOn: ['world_inspection','layered_world_analysis','terrain_awareness','entity_awareness','observation_freshness'],
    acceptanceEvidence: ['all layers report the same observation generation','stale and unknown cells remain explicitly unknown','dimension changes invalidate incompatible cached observations'] },
  { id: 'autonomous_resource_discovery', family: 'gathering', status: 'blocked',
    title: 'Find resources without manually supplied coordinates',
    currentLimit: 'Wood and stone gathering currently require the user to choose one block position.',
    solution: 'Scan only decoded loaded chunks within a bounded radius; classify supported blocks, estimate reachability and risk, rank targets by goal value, then request one target at a time with a fresh position and inventory baseline.',
    dependsOn: ['world_inspection','layered_world_analysis','terrain_awareness','pathfinding','observation_freshness','inventory_observation'],
    acceptanceEvidence: ['target is found in a server-observed loaded chunk','target rank includes distance, risk and goal relevance','unknown or stale target cells are never selected'] },
  { id: 'multi_target_gathering', family: 'gathering', status: 'blocked',
    title: 'Gather a quantity rather than one block',
    currentLimit: 'Gathering is limited to one explicitly selected block per request; there is no autonomous quota loop.',
    solution: 'Add a bounded resource mission with quantity and time budgets, target re-selection after each verified block, inventory-capacity checks, tool checks, cancellation and return-to-owner behavior.',
    dependsOn: ['wood_gathering','stone_gathering','single_block_mining','inventory_observation','pathfinding','movement_priority','survival_safety'],
    acceptanceEvidence: ['each block has its own correlated server block update','each pickup has a fresh inventory delta','mission halts at quota, risk, capacity, timeout or manual override'] },
  { id: 'tool_durability_and_material_planning', family: 'inventory', status: 'partial',
    title: 'Choose tools by block, tier and remaining durability',
    currentLimit: 'Hotbar selection can verify a named tool, but full durability-aware tool planning is not yet a complete mission service.',
    solution: 'Create a shared equipment evaluator using observed item identifiers, selected slot, durability, block hardness and harvest tier; reserve replacements and refuse actions that cannot meet the required harvest tier.',
    dependsOn: ['inventory_observation','inventory_observation','wood_gathering','stone_gathering','single_block_mining','recipe_knowledge'],
    acceptanceEvidence: ['selected slot matches fresh server-observed item identity','tool tier is valid for the target block','durability reserve and replacement plan are reported before mining'] },
  { id: 'general_recipe_planning', family: 'crafting', status: 'partial',
    title: 'Plan any supported recipe from a goal',
    currentLimit: 'The guide explains selected early-game recipes and crafting executes only a limited player-grid subset.',
    solution: 'Represent recipes as a dependency graph; calculate material deficits from resolved inventory; expand prerequisite recipes; include station, fuel, output and ingredient reservation requirements before dispatch.',
    dependsOn: ['recipe_knowledge','inventory_observation','count_logs','count_planks','wood_gathering','stone_gathering','single_recipe_crafting','crafting_table_setup'],
    acceptanceEvidence: ['planner emits an ingredient and station bill of materials','reserved items cannot be double-spent by concurrent tasks','the crafted output is verified by server transaction and inventory delta'] },
  { id: 'crafting_table_recipes', family: 'crafting', status: 'partial',
    title: 'Execute 3x3 crafting-table recipes',
    currentLimit: 'Crafting-table placement/open and exact server-recipe submission are integrated, but the end-to-end flow remains experimental and has not been validated in a live Android Bedrock world.',
    solution: 'Complete live-world regression for table setup, matching ContainerOpen ownership, recipe stack response and newer inventory deltas; expand supported recipes and reservation coverage only after those postconditions pass.',
    dependsOn: ['recipe_knowledge','inventory_observation','general_recipe_planning','crafting_table_setup','movement_priority'],
    acceptanceEvidence: ['server confirms the correct crafting container and recipe','ingredient and output stack responses reconcile exactly','interrupted transactions release reservations and leave no phantom success'] },
  { id: 'furnace_and_smelting', family: 'crafting', status: 'blocked',
    title: 'Use furnaces and smelt resources',
    currentLimit: 'Furnace and smelting recipes are guide-only.',
    solution: 'Add furnace/container observation, input-fuel-output slot planning, fuel duration accounting, asynchronous completion polling and exact output verification.',
    dependsOn: ['recipe_knowledge','inventory_observation','general_recipe_planning','survival_safety'],
    acceptanceEvidence: ['furnace identity and slot contents are server-observed','fuel and input quantities are reserved','output appears in a newer authoritative inventory/container snapshot'] },
  { id: 'food_and_consumable_use', family: 'survival', status: 'blocked',
    title: 'Eat, heal and use consumables autonomously',
    currentLimit: 'The survival layer observes vitals and can plan, but Bedrock item-use execution and authoritative recovery confirmation are not complete.',
    solution: 'Prioritize hunger, health and status-effect emergencies; choose a safe consumable from fresh inventory; send one bounded use action; verify item/vitals changes before retrying.',
    dependsOn: ['survival_safety','inventory_observation','entity_awareness','movement_priority','pathfinding'],
    acceptanceEvidence: ['use action has a unique request ID and bounded timeout','food or effect change is observed from the server','the agent never repeats a use while the first action is unresolved'] },
  { id: 'verified_combat', family: 'combat', status: 'blocked',
    title: 'Combat with threat-aware tactics',
    currentLimit: 'No complete Bedrock attack executor or authoritative hit confirmation is registered.',
    solution: 'Add threat classification, target ownership and range checks, weapon/shield selection, attack cooldown, retreat and friendly-fire policy; require server-side health or combat-event evidence before counting a hit.',
    dependsOn: ['entity_awareness','layered_world_analysis','survival_safety','inventory_observation','inventory_observation','pathfinding','movement_priority'],
    acceptanceEvidence: ['target is a fresh hostile entity within validated range','attack result is confirmed independently of the local animation','low health, creeper proximity or stale target forces a retreat'] },
  { id: 'guardian_defense', family: 'workflow', status: 'partial',
    title: 'Make Guardian defend the selected player',
    currentLimit: 'Guardian currently composes survival patrol, player escort and return-home stages; it is not a full combat bodyguard.',
    solution: 'Extend Guardian with threat-to-owner association, intercept positioning, threat scoring, verified combat only when safe, retreat thresholds and automatic rejoin after the threat clears.',
    dependsOn: ['guardian_companion','entity_awareness','survival_safety','player_follow','pathfinding','verified_combat','return_home'],
    acceptanceEvidence: ['only threats near the selected owner are prioritized','the bot never attacks an unverified or friendly target','retreat and rejoin transitions are server-position verified'] },
  { id: 'blueprint_building', family: 'building', status: 'blocked',
    title: 'Build multi-block structures from blueprints',
    currentLimit: 'Only one experimental block placement is available; no blueprint or multi-block build executor exists.',
    solution: 'Compile a blueprint into ordered support-aware placements; calculate and reserve materials; validate each target cell and placement face; verify every server block update and pause safely on obstruction.',
    dependsOn: ['single_block_placement','terrain_awareness','pathfinding','inventory_observation','recipe_knowledge','movement_priority'],
    acceptanceEvidence: ['blueprint has a material bill of materials and dependency order','each placed block matches the intended state','partial builds are resumable without duplicating or overwriting blocks'] },
  { id: 'farming_and_animal_care', family: 'farming', status: 'blocked',
    title: 'Farm crops and care for animals',
    currentLimit: 'Tilling, planting, harvest, breeding and animal interaction do not have registered Bedrock executors.',
    solution: 'Build explicit crop and animal state machines using block/entity observations, water/light/range checks, item reservations and server-confirmed interaction or block updates.',
    dependsOn: ['world_inspection','terrain_awareness','entity_awareness','inventory_observation','survival_safety','single_block_placement'],
    acceptanceEvidence: ['crop stage or animal state changes are observed from server data','planting and breeding inputs are reserved before use','harvest and breeding loops stop on risk or capacity limits'] },
  { id: 'persistent_world_map', family: 'exploration', status: 'partial',
    title: 'Remember explored chunks, structures and routes',
    currentLimit: 'Layered analysis is primarily local; persistent map, landmark and revisit intelligence is incomplete.',
    solution: 'Store bounded chunk summaries by world session and dimension, merge only authoritative observations, mark stale chunks, and index landmarks, hazards, resource candidates and verified routes.',
    dependsOn: ['world_inspection','layered_world_analysis','terrain_awareness','entity_awareness','observation_freshness','pathfinding','return_home'],
    acceptanceEvidence: ['map entries are keyed by dimension and chunk coordinates','unloaded or stale chunks are labelled as historical, not live','route and landmark recall is validated against a fresh local observation'] },
  { id: 'inventory_and_storage', family: 'inventory', status: 'partial',
    title: 'Manage capacity, reserves and chests',
    currentLimit: 'Inventory observation and recipe counts exist, but general sorting, chest transfers and long-term storage planning are incomplete.',
    solution: 'Add goal-based reservations, stack/slot capacity forecasts, protected rare-item policy and a container transfer transaction with before/after snapshots.',
    dependsOn: ['inventory_observation','count_logs','count_planks','recipe_knowledge','observed_drop_retrieval','movement_priority'],
    acceptanceEvidence: ['reserved materials cannot be consumed by another mission','container transfers match exact item/count deltas','unknown, rare or quest-reserved items are never discarded automatically'] },
  { id: 'vertical_and_fluid_navigation', family: 'navigation', status: 'blocked',
    title: 'Navigate water, ladders, vines and multi-level terrain',
    currentLimit: 'Current verified navigation is bounded and does not provide complete swimming, climbing or complex vertical routing.',
    solution: 'Add movement-mode-specific route edges for swim, climb, ladder, drop and jump; validate fluid state, headroom, landing zone and fall depth before each bounded action.',
    dependsOn: ['terrain_awareness','layered_world_analysis','pathfinding','obstacle_avoidance','automated_jump','automated_sprint','survival_safety'],
    acceptanceEvidence: ['route identifies the required movement mode per segment','entry, transition and exit positions are server-verified','drowning, fall or unknown-collision risk forces a safe hold'] },
  { id: 'dimension_and_structure_exploration', family: 'exploration', status: 'blocked',
    title: 'Explore caves, villages, Nether and End routes',
    currentLimit: 'World navigation and return-home workflows are dimension-bounded; structure discovery and portal transitions are not a full mission system.',
    solution: 'Add structure/biome observations, portal and dimension-transition state machines, dimension-scoped map anchors, return-route feasibility and recovery checkpoints.',
    dependsOn: ['world_inspection','layered_world_analysis','entity_awareness','pathfinding','return_home','survival_safety'],
    acceptanceEvidence: ['structures are identified from observed data, not guessed coordinates','dimension transitions invalidate old movement and terrain state','every expedition has a verified checkpoint and return feasibility test'] },
  { id: 'social_command_intent', family: 'interaction', status: 'partial',
    title: 'Understand and execute contextual player commands',
    currentLimit: 'The runtime has selected-player workflows and explicit skill requests, but a complete command-intent and cancellation model is not yet present.',
    solution: 'Normalize commands into typed goals with target, quantity, range, deadline and autonomy scope; require confirmation for consequential actions and support interrupt, pause, resume and explain.',
    dependsOn: ['entity_awareness','player_follow','guardian_companion','guardian_companion','movement_priority','inventory_observation'],
    acceptanceEvidence: ['ambiguous goals request clarification rather than dispatch','every goal has a cancellation token and owner','the user can inspect planned, active, blocked and verified stages'] },
  { id: 'event_driven_skill_orchestration', family: 'orchestration', status: 'partial',
    title: 'Make skill hand-offs event-driven and conflict-free',
    currentLimit: 'Bounded workflows exist, but a general shared event bus, scheduler and resource/action arbitration service is incomplete.',
    solution: 'Use a shared blackboard of versioned artifacts, typed events, dependency resolver, single action lease, priorities, cancellation and recovery handlers; workflow stages advance only on verified postconditions.',
    dependsOn: ['movement_priority','observation_freshness','survival_safety','pathfinding','inventory_observation','guardian_companion','scout_and_return','collect_and_return','escort_and_return'],
    acceptanceEvidence: ['one action lease exists per gameplay actor','events are idempotent and tied to observation generations','no stage advances on local dispatch acknowledgement alone'] },
  { id: 'adaptive_learning_and_progression', family: 'learning', status: 'partial',
    title: 'Improve skill quality from verified experience',
    currentLimit: 'Level numbers are implementation tiers, not proof of mastery; durable adaptive learning and measured skill progression remain incomplete.',
    solution: 'Record attempts, blockers, verified outcomes, time, resource cost and correction rates; promote a skill only after repeatable tests across deterministic simulation and live-world evidence.',
    dependsOn: ['observation_freshness','movement_priority','pathfinding','inventory_observation','layered_world_analysis','guardian_companion','scout_and_return'],
    acceptanceEvidence: ['every promotion cites repeatable test and live-world evidence','failure patterns update planner constraints without bypassing safety','level labels distinguish implemented, simulated and device-verified'] },
  { id: 'specialist_interactions', family: 'advanced', status: 'blocked',
    title: 'Support redstone, trading, enchanting, brewing and fishing',
    currentLimit: 'These activities lack complete dedicated Bedrock action and verification contracts.',
    solution: 'Implement one specialist executor at a time with a typed interaction model, protocol-version adapter, action lease, bounded retries and server-authoritative outcome checks.',
    dependsOn: ['world_inspection','entity_awareness','inventory_observation','recipe_knowledge','movement_priority','observation_freshness'],
    acceptanceEvidence: ['each specialist has independent preflight and executor tests','all item/block/entity changes reconcile with server snapshots','unsupported protocol versions remain explicitly blocked'] }
].map(solution => Object.freeze({
  ...solution,
  dependsOn: Object.freeze([...solution.dependsOn]),
  acceptanceEvidence: Object.freeze([...solution.acceptanceEvidence])
})));

const WORKFLOWS = Object.freeze([
  Object.freeze({
    id: 'guardian_companion',
    title: 'Guardian companion mission',
    description: 'Run the existing survival patrol, escort the already-selected player, then return to the marked home.',
    taskIds: Object.freeze(['survival_patrol', 'escort_selected_player', 'return_home'])
  }),
  Object.freeze({
    id: 'scout_and_return',
    title: 'Safe scout and return',
    description: 'Explore verified terrain within the existing movement budget, then return to the marked home.',
    taskIds: Object.freeze(['safe_exploration', 'return_home'])
  }),
  Object.freeze({
    id: 'collect_and_return',
    title: 'Retrieve resource and return',
    description: 'Retrieve an already-observed selected drop, require the authoritative inventory delta, then return home.',
    taskIds: Object.freeze(['retrieve_selected_drop', 'return_home'])
  }),
  Object.freeze({
    id: 'escort_and_return',
    title: 'Player escort and return',
    description: 'Escort the already-selected visible player, then return to the marked home.',
    taskIds: Object.freeze(['escort_selected_player', 'return_home'])
  })
]);

const TASK_BY_ID = new Map(COMPOSITE_SKILLS.map(task => [task.id, task]));
const WORKFLOW_BY_ID = new Map(WORKFLOWS.map(workflow => [workflow.id, workflow]));
const activeWorkflows = new WeakMap();

function workflowSnapshotFor(state) {
  if (!state) return { status: 'idle', workflowId: null, stageIndex: 0, stageCount: 0, verifiedStages: [] };
  const workflow = WORKFLOW_BY_ID.get(state.workflowId);
  return {
    status: state.status,
    workflowId: state.workflowId,
    title: workflow?.title ?? state.workflowId,
    stageIndex: state.stageIndex,
    stageCount: workflow?.taskIds.length ?? 0,
    currentTaskId: workflow?.taskIds[state.stageIndex] ?? null,
    verifiedStages: state.verifiedStages.map(item => ({ ...item })),
    reason: state.reason,
    startedAt: state.startedAt,
    updatedAt: state.updatedAt
  };
}

function evaluateBedrockSkillWorkflow(world, manifest, workflowId, engine = null) {
  const workflow = WORKFLOW_BY_ID.get(workflowId);
  if (!workflow) return { status: 'blocked', reason: 'unknown_skill_workflow', canStart: false };
  if (!world || world.closed || !manifest?.worldReady)
    return { status: 'blocked', reason: 'authenticated_bedrock_world_required', canStart: false };
  if (engine?.autopilotEnabled)
    return { status: 'blocked', reason: 'learning_autopilot_owns_task_selection', canStart: false };
  if (engine?.activeRun || world.gameplayAgent?.snapshot?.()?.active)
    return { status: 'blocked', reason: 'gameplay_agent_busy', canStart: false };

  const stages = workflow.taskIds.map(taskId => {
    const task = TASK_BY_ID.get(taskId);
    if (!task) return { taskId, status: 'blocked', reason: 'workflow_task_not_registered' };
    const reason = taskPreflight(world, manifest, task);
    return { taskId, status: reason ? 'blocked' : 'ready', reason };
  });
  const blocker = stages.find(stage => stage.status !== 'ready');
  if (blocker) {
    return {
      status: 'blocked',
      reason: blocker.reason,
      blockedStage: blocker.taskId,
      stages,
      canStart: false
    };
  }
  return {
    status: 'ready',
    reason: 'all_workflow_stages_passed_bedrock_preflight',
    stages,
    stageCount: stages.length,
    canStart: true,
    confirmationRequired: true
  };
}

function startBedrockSkillWorkflow(world, manifest, engine, workflowId, options = {}) {
  if (options.confirmed !== true)
    return { status: 'rejected', reason: 'confirmation_required' };
  if (!world || typeof world !== 'object' || !engine ||
      typeof engine.start !== 'function' || typeof engine.buildPlan !== 'function')
    return { status: 'rejected', reason: 'bedrock_learning_engine_unavailable' };
  const existing = activeWorkflows.get(world);
  if (existing?.status === 'running')
    return { status: 'rejected', reason: 'skill_workflow_already_active' };

  const evaluation = evaluateBedrockSkillWorkflow(world, manifest, workflowId, engine);
  if (!evaluation.canStart)
    return { status: 'rejected', reason: evaluation.reason, blockedStage: evaluation.blockedStage, stages: evaluation.stages };

  const workflow = WORKFLOW_BY_ID.get(workflowId);
  const firstTaskId = workflow.taskIds[0];
  const plan = engine.buildPlan(world, manifest, firstTaskId);
  if (plan?.status !== 'ready')
    return { status: 'rejected', reason: plan?.reason ?? 'workflow_first_stage_preflight_failed', blockedStage: firstTaskId };

  const started = engine.start(world, manifest, firstTaskId, { confirmed: true, owner: 'workflow' });
  if (started?.status !== 'accepted')
    return started ?? { status: 'rejected', reason: 'workflow_first_stage_start_failed' };

  const state = {
    workflowId,
    status: 'running',
    stageIndex: 0,
    startedAt: typeof world.clock === 'function' ? world.clock() : Date.now(),
    updatedAt: typeof world.clock === 'function' ? world.clock() : Date.now(),
    reason: 'workflow_started',
    verifiedStages: [],
    seenRuns: new Set(Array.isArray(engine.recentRuns) ? engine.recentRuns : [])
  };
  activeWorkflows.set(world, state);
  const coordinator = getBedrockSkillCoordinator(world);
  coordinator.publish('workflow.active',{workflowId,status:'running',stageIndex:0,
    taskId:firstTaskId,stageCount:workflow.taskIds.length},
    {dimension:world.dimension,observedAt:state.startedAt,ttlMs:120000,source:'bedrock_skill_workflow'});
  coordinator.emit('workflow.started',{workflowId,taskId:firstTaskId,stageCount:workflow.taskIds.length});
  return {
    status: 'accepted',
    reason: 'bedrock_skill_workflow_started',
    workflowId,
    taskId: firstTaskId,
    stageCount: workflow.taskIds.length,
    plan,
    confirmationRequired: true
  };
}

function tickBedrockSkillWorkflow(world, manifest, engine) {
  const state = world && activeWorkflows.get(world);
  if (!state || state.status !== 'running') return workflowSnapshotFor(state);
  const workflow = WORKFLOW_BY_ID.get(state.workflowId);
  if (!workflow || !engine) {
    state.status = 'blocked';
    state.reason = 'workflow_runtime_unavailable';
    return workflowSnapshotFor(state);
  }
  if (world.closed) {
    state.status = 'interrupted';
    state.reason = 'session_closed';
    state.updatedAt = typeof world.clock === 'function' ? world.clock() : Date.now();
    getBedrockSkillCoordinator(world).recordOutcome(state.workflowId,'interrupted',{reason:state.reason});
    getBedrockSkillCoordinator(world).emit('workflow.interrupted',{workflowId:state.workflowId,reason:state.reason});
    return workflowSnapshotFor(state);
  }

  const expectedTaskId = workflow.taskIds[state.stageIndex];
  if (engine.activeRun) {
    if (engine.activeRun.taskId !== expectedTaskId) {
      state.status = 'blocked';
      state.reason = 'workflow_lost_single_task_ownership';
      state.updatedAt = typeof world.clock === 'function' ? world.clock() : Date.now();
    }
    return workflowSnapshotFor(state);
  }
  if (world.gameplayAgent?.snapshot?.()?.active) return workflowSnapshotFor(state);

  const recentRuns = Array.isArray(engine.recentRuns) ? engine.recentRuns : [];
  const result = recentRuns.find(run => run && !state.seenRuns.has(run) && run.taskId === expectedTaskId);
  if (!result) {
    state.status = 'blocked';
    state.reason = 'workflow_stage_result_not_observed';
    state.updatedAt = typeof world.clock === 'function' ? world.clock() : Date.now();
    return workflowSnapshotFor(state);
  }
  state.seenRuns.add(result);
  state.updatedAt = typeof world.clock === 'function' ? world.clock() : Date.now();
  if (result.outcome !== 'verified') {
    state.status = result.outcome === 'interrupted' ? 'interrupted' : 'failed';
    state.reason = result.reason ?? 'workflow_stage_not_verified';
    const coordinator = getBedrockSkillCoordinator(world);
    coordinator.recordOutcome(expectedTaskId,result.outcome === 'interrupted' ? 'interrupted' : 'failed',
      {workflowId:state.workflowId,reason:state.reason,verifiedSteps:result.verifiedSteps??0});
    coordinator.emit('workflow.stage_failed',{workflowId:state.workflowId,taskId:expectedTaskId,
      outcome:result.outcome,reason:state.reason});
    return workflowSnapshotFor(state);
  }

  const coordinator = getBedrockSkillCoordinator(world);
  coordinator.recordOutcome(expectedTaskId,'verified',{workflowId:state.workflowId,
    verifiedSteps:Number.isSafeInteger(result.verifiedSteps)?result.verifiedSteps:0});
  coordinator.emit('workflow.stage_verified',{workflowId:state.workflowId,taskId:expectedTaskId,
    verifiedSteps:Number.isSafeInteger(result.verifiedSteps)?result.verifiedSteps:0});
  state.verifiedStages.push({
    taskId: expectedTaskId,
    reason: result.reason ?? 'server_verified',
    verifiedSteps: Number.isSafeInteger(result.verifiedSteps) ? result.verifiedSteps : 0
  });
  if (state.stageIndex + 1 >= workflow.taskIds.length) {
    state.status = 'completed';
    state.reason = 'all_workflow_stages_server_verified';
    coordinator.publish('workflow.active',{workflowId:state.workflowId,status:'completed',
      verifiedStages:state.verifiedStages.length},{dimension:world.dimension,ttlMs:120000,source:'bedrock_skill_workflow'});
    coordinator.emit('workflow.completed',{workflowId:state.workflowId,
      verifiedStages:state.verifiedStages.length});
    return workflowSnapshotFor(state);
  }

  const nextIndex = state.stageIndex + 1;
  const nextTaskId = workflow.taskIds[nextIndex];
  const nextPlan = engine.buildPlan(world, manifest, nextTaskId);
  if (nextPlan?.status !== 'ready') {
    state.status = 'blocked';
    state.reason = nextPlan?.reason ?? 'workflow_next_stage_preflight_failed';
    return workflowSnapshotFor(state);
  }
  const started = engine.start(world, manifest, nextTaskId, { confirmed: true, owner: 'workflow' });
  if (started?.status !== 'accepted') {
    state.status = 'blocked';
    state.reason = started?.reason ?? 'workflow_next_stage_start_failed';
    return workflowSnapshotFor(state);
  }
  state.stageIndex = nextIndex;
  coordinator.publish('workflow.active',{workflowId:state.workflowId,status:'running',
    stageIndex:nextIndex,taskId:nextTaskId,stageCount:workflow.taskIds.length},
    {dimension:world.dimension,ttlMs:120000,source:'bedrock_skill_workflow'});
  coordinator.emit('workflow.stage_started',{workflowId:state.workflowId,taskId:nextTaskId,stageIndex:nextIndex});
  state.seenRuns = new Set(Array.isArray(engine.recentRuns) ? engine.recentRuns : []);
  state.reason = 'next_workflow_stage_started';
  return workflowSnapshotFor(state);
}

function skillWorkflowSnapshot(world) {
  return workflowSnapshotFor(world && activeWorkflows.get(world));
}

function buildBedrockSkillEcosystem(world, manifest, engine = null) {
  const nodeIds = new Set(SKILLS.map(skill => skill.id));
  const edges = EDGES.filter(edge => nodeIds.has(edge.from) && nodeIds.has(edge.to))
    .map(edge => ({ ...edge }));
  const adjacency = new Map(SKILLS.map(skill => [skill.id, new Set()]));
  const incoming = new Map(SKILLS.map(skill => [skill.id, 0]));
  const outgoing = new Map(SKILLS.map(skill => [skill.id, 0]));
  for (const edge of edges) {
    adjacency.get(edge.from).add(edge.to);
    outgoing.set(edge.from, outgoing.get(edge.from) + 1);
    incoming.set(edge.to, incoming.get(edge.to) + 1);
  }
  const visited = new Set();
  const queue = nodeIds.has('world_inspection') ? ['world_inspection'] : [];
  while (queue.length) {
    const current = queue.shift();
    if (visited.has(current)) continue;
    visited.add(current);
    for (const neighbour of adjacency.get(current) ?? []) {
      if (!visited.has(neighbour)) queue.push(neighbour);
    }
  }
  const familyById = new Map(SKILLS.map(skill => [skill.id, skill.family]));
  const crossDomainConnectionCounts = new Map(SKILLS.map(skill => [skill.id, 0]));
  for (const edge of edges) {
    if (familyById.get(edge.from) === familyById.get(edge.to)) continue;
    crossDomainConnectionCounts.set(edge.from, crossDomainConnectionCounts.get(edge.from) + 1);
    crossDomainConnectionCounts.set(edge.to, crossDomainConnectionCounts.get(edge.to) + 1);
  }
  const nodes = SKILLS.map(skill => {
    const progression = getSkillProgression(skill.id);
    return {
      id: skill.id,
      title: skill.title,
      family: skill.family,
      level: progression?.level ?? (skill.level ?? 2),
      connected: (incoming.get(skill.id) + outgoing.get(skill.id)) > 0,
      reachableFromWorldInspection: visited.has(skill.id),
      crossDomainConnectionCount: crossDomainConnectionCounts.get(skill.id),
      inputs: [...(incoming.get(skill.id) > 0 ? edges.filter(edge => edge.to === skill.id).map(edge => edge.artifact) : [])],
      outputs: [...(outgoing.get(skill.id) > 0 ? edges.filter(edge => edge.from === skill.id).map(edge => edge.artifact) : [])]
    };
  });
  const workflows = WORKFLOWS.map(workflow => ({
    id: workflow.id,
    title: workflow.title,
    description: workflow.description,
    taskIds: [...workflow.taskIds],
    status: evaluateBedrockSkillWorkflow(world, manifest, workflow.id, engine).status
  }));
  const crossDomainEdges = edges.filter(edge => familyById.get(edge.from) !== familyById.get(edge.to));
  const capabilitySolutions = CAPABILITY_SOLUTIONS.map(solution => ({
    ...solution,
    dependsOn: [...solution.dependsOn],
    acceptanceEvidence: [...solution.acceptanceEvidence],
    linkedSkillIds: solution.dependsOn.filter(skillId => nodeIds.has(skillId))
  }));
  return {
    version: VERSION,
    edition: 'minecraft_bedrock',
    architecture: 'shared_observation_artifacts_cross_domain_dependencies_and_verified_workflow_handoffs',
    nodeCount: nodes.length,
    edgeCount: edges.length,
    crossDomainEdgeCount: crossDomainEdges.length,
    capabilityGapCount: capabilitySolutions.length,
    blockedCapabilityCount: capabilitySolutions.filter(solution => solution.status === 'blocked').length,
    capabilitySolutions,
    connected: nodes.every(node => node.connected && node.reachableFromWorldInspection),
    disconnectedSkillIds: nodes.filter(node => !node.connected || !node.reachableFromWorldInspection).map(node => node.id),
    nodes,
    edges,
    workflows,
    activeWorkflow: skillWorkflowSnapshot(world),
    coordination: world?.skillCoordinator?.snapshot?.() ?? {
      version: 'minepilot.bedrock-skill-coordinator.v1', generation: 0,
      dimension: null, artifactCount: 0, artifacts: [], pendingEvents: 0, lease: null,
      outcomes: {}, status: 'available_when_gameplay_agent_starts'
    },
    policy: {
      oneGameplayMovementOwner: true,
      workflowsReuseExistingBedrockTasks: true,
      requireFreshServerEvidenceBetweenStages: true,
      advanceOnlyAfterVerifiedStage: true,
      unknownTerrainRemainsUnsafe: true,
      readOnlySkillsNeverWriteGameplay: true,
      unsupportedExecutorsRemainBlocked: true,
      crossDomainEdgesAreEvidenceDependencies: true,
      capabilitySolutionsArePlansNotExecutors: true,
      sharedVersionedBlackboard: true,
      idempotentSkillEvents: true,
      priorityActionLeases: true,
      oneActionLeasePerGameplayActor: true,
      arbitraryCodeExecution: false
    }
  };
}

module.exports = {
  VERSION,
  EDGES,
  CAPABILITY_SOLUTIONS,
  WORKFLOWS,
  evaluateBedrockSkillWorkflow,
  startBedrockSkillWorkflow,
  tickBedrockSkillWorkflow,
  skillWorkflowSnapshot,
  buildBedrockSkillEcosystem
};
