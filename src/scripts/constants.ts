// The settings, data and runtime stage have no common module with this type. The Lua type check knows the name.
type uint32 = number;

export const mod_name = "squirrel_madness";
export const primary_surface_name = "nauvis";
export const region_chunk_span = 2;
export const chunk_size = 32;
export const region_tile_span = region_chunk_span * chunk_size;
/** The values of a region are calculated again when they are this old. */
export const region_max_age = 60 * 10;
export const active_region_radius = 2;
export const region_refresh_batch_size = 3;
export const metric_min = 0;
export const metric_max = 100;
export const stocked_feeder_threshold = 20;
export const feeder_visual_stock_threshold = 1;
export const feeder_visual_update_interval = 15;
export const recent_tree_loss_window = 60 * 60 * 5;
/** At most one sample of the pollution of a region enters its average in this time. */
export const pollution_sample_interval = 60 * 10;
export const pollution_sample_limit = 18;
export const full_canopy_tree_count = 72;
export const nut_tree_bonus_per_tree = 4;
export const max_nut_tree_bonus = 20;
export const stocked_feeder_bonus_per_feeder = 12;
export const max_stocked_feeder_bonus = 36;
export const empty_feeder_penalty_per_feeder = 6;
export const max_empty_feeder_penalty = 18;
export const relocation_bonus_per_event = 10;
export const max_relocation_bonus = 20;
export const squirrel_death_penalty_per_event = 16;
export const max_squirrel_death_penalty = 40;
export const squirrel_rough_handling_penalty_per_event = 6;
export const max_squirrel_rough_handling_penalty = 18;
export const pollution_penalty_multiplier = 3.5;
export const max_pollution_penalty = 65;
export const tree_loss_penalty_per_tree = 6;
export const max_tree_loss_penalty = 70;
export const nut_sapling_growth_time = 60 * 60 * 12;
export const nut_tree_harvest_regrowth_time = 60 * 60 * 5;
export const nut_tree_seed_min_regular_trees = 10;
export const nut_trees_per_chunk_divisor = 24;
export const max_nut_trees_per_chunk = 3;
export const starting_grove_radius = 96;
export const starting_grove_target = 6;
export const starting_grove_fallback_attempts = 16;
export const tutorial_tree_loss_threshold = 3;
export const reforestation_bonus_per_sapling = 2;
export const max_reforestation_bonus = 12;
export const survey_station_exact_radius = 24;
export const survey_cluster_min_tree_count = 6;
export const survey_cluster_seed_search_radius = 1;
export const survey_cluster_search_radius = 1;
export const survey_overlay_refresh_interval = 60;
/** How often the mod forgets what is over, and lets the trees grow whose time has come. */
export const cleanup_interval = 60 * 10;
export const squirrel_update_interval = 20;
/** How often the mod looks for squirrels that vanished without an event. */
export const squirrel_cleanup_interval = 60 * 5;
export const squirrel_active_region_radius = 1;
export const squirrel_spawn_batch_per_update = 1;
export const max_visible_squirrels_per_region = 8;
export const squirrel_min_tree_count = 8;
export const squirrel_tree_count_per_population_step = 10;
export const squirrel_min_forest_health = 15;
export const squirrel_stable_tree_count = 12;
export const squirrel_dense_tree_count = 18;
export const squirrel_chunk_seed_min_tree_count = 6;
export const squirrel_curious_pressure = 55;
export const squirrel_mischief_pressure = 62;
export const squirrel_agitated_pressure = 85;
export const squirrel_chest_pressure_threshold = 70;
export const max_stashes_per_region = 2;
export const squirrel_belt_target_radius = 128;
export const squirrel_chest_target_radius = 40;
export const squirrel_region_target_search_margin = 48;
export const squirrel_target_snapshot_interval = 60;
export const squirrel_spawn_player_buffer = 18;
export const squirrel_spawn_relaxed_player_buffer = 12;
export const squirrel_idle_pause_min = 60 * 5;
export const squirrel_idle_pause_max = 60 * 10;
export const squirrel_roam_step_min_distance = 1.5;
export const squirrel_roam_step_max_distance = 3.5;
export const squirrel_home_wander_min_distance = 2.5;
export const squirrel_home_wander_distance = 6.5;
export const squirrel_curious_wander_distance = 12;
export const squirrel_mischievous_wander_distance = 24;
export const squirrel_agitated_wander_distance = 36;
export const squirrel_grieving_wander_distance = 42;
export const squirrel_calm_local_target_radius = 12;
export const squirrel_curious_local_target_radius = 14;
export const squirrel_mischievous_local_target_radius = 18;
export const squirrel_agitated_local_target_radius = 22;
export const squirrel_grieving_local_target_radius = 26;
export const squirrel_belt_handoff_radius = 8;
// From anywhere on a belt, this reaches the underground belt that touches it, but none farther away. The
// game measures to the collision box, which begins 0.1 tiles inside the tile.
export const squirrel_underground_belt_reach = 1.1;
export const squirrel_excursion_step_min_distance = 3;
export const squirrel_excursion_step_max_distance = 6;
export const squirrel_transport_line_scan_limit = 8;
export const squirrel_move_timeout = 60 * 6;
export const squirrel_decision_interval = 60;
export const squirrel_fear_duration = 60 * 30;
export const squirrel_flee_repath_interval = 8;
export const squirrel_flee_step_distance = 3.5;
export const squirrel_flight_goal_distance = chunk_size;
export const squirrel_flee_min_distance_from_player = chunk_size / 2;
export const squirrel_flee_no_progress_ticks = 8;
export const squirrel_flee_progress_distance = 0.2;
export const squirrel_flee_min_step_distance = 0.9;
export const squirrel_flee_detour_ticks = 60 * 3;
export const squirrel_belt_block_duration = 60 * 6;
export const squirrel_belt_inspect_duration = 60 * 5;
export const squirrel_belt_grab_interval = 10;
export const squirrel_belt_grab_amount = 5;
// How far from the edge of a belt a squirrel sits down, and where it hops off when no belt follows.
export const squirrel_belt_ride_edge_distance = 0.15;
// Half of the length that an item takes on a belt.
export const squirrel_belt_place_search_step = 0.125;
// How many times faster than the belt a squirrel can move to get to its place on the belt.
export const squirrel_belt_ride_catch_up = 2;
export const squirrel_curious_pause_duration = 60;
export const squirrel_feeder_protection_radius = 12;
export const squirrel_feeder_visit_duration = 60 * 6;
export const squirrel_feeder_nibble_interval = 45;
export const debug_squirrel_selection_overlay: boolean = false;
export const squirrel_step_trigger_radius = 0.65;
export const squirrel_step_reaction_cooldown = 60 * 3;
export const squirrel_selection_hold_ticks = 60 * 60;
export const squirrel_action_cooldown = 60 * 20;
export const squirrel_region_action_cooldown = 60 * 12;
export const squirrel_target_cooldown = 60 * 15;
export const squirrel_repeat_item_bonus = 12;
export const squirrel_grief_duration = 60 * 60 * 3;
export const squirrel_stash_search_radius = 10;
// The game ends the walk to a stash up to 1 tile away from it, and then the squirrel wanders off. This
// distance is large enough that the next squirrel update still finds the squirrel at the stash.
export const squirrel_stash_reach = 2;
// Tree sprites are drawn from their base upward, and entities with a greater y are drawn on top. A
// stash placed north of a trunk therefore disappears behind its canopy even though nothing collides,
// leaving it invisible and unlootable without felling the tree. These reaches describe that occlusion
// shadow: how far south a trunk can sit and still cover a stash, and how far to either side.
// A vanilla tree's selection box extends 2.2 tiles above its centre; the nut tree scales that by 1.5.
export const squirrel_stash_occlusion_reach = 3.5;
export const squirrel_stash_occlusion_width = 1.5;
export const squirrel_conflict_window = 60 * 60 * 10;
export const squirrel_damage_attribution_cooldown = 60 * 3;
export const relocation_search_radius = 6;
export const relocation_min_forest_health = 60;
export const relocation_max_habitat_pressure = 45;
export const relocation_min_tree_count = 12;
export const relocation_min_trust = 35;
export const retaliation_window = 60 * 60 * 10;
export const retaliation_step_severity = 1;
export const retaliation_death_severity = 3;
export const retaliation_spawner_search_radius = 192;
export const retaliation_feedback_duration = 60 * 60;
export const retaliation_wave_delay = 60 * 3;
export const retaliation_wave_attack_radius = 12;
export const retaliation_wave_spawn_radius = 8;
export const retaliation_wave_spawn_search_radius = 24;
export const retaliation_wave_max_members = 6;
export const squirrel_force_name = "squirrel-madness-fauna";

export const technologies = {
  arboriculture: "arboriculture",
  wildlife_diversion: "wildlife-diversion",
  forest_surveying: "forest-surveying",
  wildlife_relocation: "wildlife-relocation",
  ecological_stabilization: "ecological-stabilization",
} as const;

export const names = {
  nut: "nut",
  belt_placeholder: "squirrel-belt-placeholder",
  nut_sapling_item: "nut-sapling",
  nut_sapling: "nut-sapling",
  nut_tree: "nut-tree",
  nut_tree_harvested: "nut-tree-harvested",
  squirrel: "squirrel",
  squirrel_panicked: "squirrel-panicked",
  squirrel_corpse: "squirrel-corpse",
  squirrel_sitting: "squirrel-sitting",
  feeder: "squirrel-feeder",
  steel_feeder: "steel-squirrel-feeder",
  stash: "forest-stash",
  survey_station: "forest-survey-station",
  survey_input: "squirrel-madness-open-region-survey",
  relocation_input: "squirrel-madness-relocate-selected-squirrel",
} as const;

function lookup_of(listed_names: readonly string[]): Record<string, true> {
  const lookup: Record<string, true> = {};
  for (const name of listed_names) lookup[name] = true;
  return lookup;
}

export const squirrel_entity_name_list = [names.squirrel, names.squirrel_panicked, names.squirrel_sitting] as const;

export const squirrel_entity_names = lookup_of(squirrel_entity_name_list);

export const feeder_entity_names = [names.feeder, names.steel_feeder] as const;

export const is_feeder_name = lookup_of(feeder_entity_names);

export const feeder_item_names = [names.feeder, names.steel_feeder] as const;

// Vanilla dead tree props. They are prototype type "tree" but they are not habitat: nothing lives in a
// dead trunk, so felling them costs no standing and they contribute no canopy. Listed by name rather
// than inferred, because nut-tree-harvested and nut-sapling are also dry-tree clones and must not match.
export const dead_tree_entity_names = [
  "dry-tree",
  "dead-tree-desert",
  "dead-grey-trunk",
  "dead-dry-hairy-tree",
] as const;

// Region health credit granted per stocked feeder, by feeder tier. Steel feeders earn more than the
// wooden tier so the upgrade buys ecological effect rather than only nut buffer. Falls back to
// stocked_feeder_bonus_per_feeder for any feeder not listed here.
export const stocked_feeder_bonus_by_name: Record<string, uint32> = {
  [names.feeder]: 12,
  [names.steel_feeder]: 18,
};
