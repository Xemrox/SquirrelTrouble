import type { BoundingBox, int32, LuaSurface, uint32 } from "factorio:runtime";
import * as constants from "../constants";
import * as feeder_coverage from "../feeders/coverage";
import * as living_trees from "../living_trees";
import type { Region } from "../storage";
import * as events from "./events";
import * as factors from "./factors";
import * as math_ops from "./math";
import * as store from "./store";

function sample_region_pollution(surface: LuaSurface, area: BoundingBox): number {
  const positions = [
    { x: (area.left_top.x + area.right_bottom.x) / 2, y: (area.left_top.y + area.right_bottom.y) / 2 },
    { x: area.left_top.x + 8, y: area.left_top.y + 8 },
    { x: area.right_bottom.x - 8, y: area.left_top.y + 8 },
    { x: area.left_top.x + 8, y: area.right_bottom.y - 8 },
    { x: area.right_bottom.x - 8, y: area.right_bottom.y - 8 },
  ];

  let total = 0;

  for (const position of positions) total += surface.get_pollution(position);

  return total / positions.length;
}

// A region is recomputed whenever it changes, for example for every felled tree.
// Only one sample per pollution_sample_interval enters the average, so that the
// average covers a fixed time.
function note_pollution(region: Region, pollution: number, tick: uint32): number {
  const samples = region.pollution_samples;
  region.instant_pollution = math_ops.round_tenths(pollution);

  if (
    region.last_pollution_sample_tick !== undefined &&
    tick - region.last_pollution_sample_tick < constants.pollution_sample_interval
  ) {
    return region.pollution;
  }

  region.last_pollution_sample_tick = tick;
  samples.push(pollution);
  while (samples.length > constants.pollution_sample_limit) table.remove(samples, 1);

  region.pollution = math_ops.round_tenths(math_ops.average(samples));
  return region.pollution;
}

export function recompute_region(surface: LuaSurface, region_x: int32, region_y: int32, tick?: uint32): Region {
  const region = store.get_or_create(surface.index, region_x, region_y);
  const area = store.region_area(region_x, region_y);
  const current_tick = tick ?? game.tick;

  // Living trees only: if dead trunks counted as canopy, clearing dead wood would lower the measured
  // canopy even though it costs no standing.
  const tree_count = living_trees.count(surface, area);
  let sapling_count = 0;

  if (prototypes.entity[constants.names.nut_sapling]) {
    sapling_count = surface.count_entities_filtered({ area, name: constants.names.nut_sapling });
  }

  let nut_tree_count = 0;
  if (prototypes.entity[constants.names.nut_tree]) {
    nut_tree_count = surface.count_entities_filtered({ area, name: constants.names.nut_tree });
  }

  // A harvested nut tree is a picked tree, not a lost one: it keeps its nut-tree credit until it
  // regrows. Harvesting is the primary way to stock feeders, so charging health and trust for it
  // would make the mitigation loop undermine itself.
  let harvested_nut_tree_count = 0;
  if (prototypes.entity[constants.names.nut_tree_harvested]) {
    harvested_nut_tree_count = surface.count_entities_filtered({ area, name: constants.names.nut_tree_harvested });
  }

  const feeder_credit = feeder_coverage.region_credit(surface, area);
  const feeder_count = feeder_credit.feeder_count;
  const stocked_feeders = feeder_credit.stocked_feeders;
  const stocked_feeder_credit = feeder_credit.stocked_feeder_credit;

  const empty_feeders = math.max(feeder_count - stocked_feeders, 0);
  const rolling_pollution = note_pollution(region, sample_region_pollution(surface, area), current_tick);
  const recent_tree_loss = events.recent_total(region, "tree_loss_events", current_tick);
  const recent_squirrel_deaths = events.recent_total(region, "squirrel_death_events", current_tick);
  const recent_rough_handling = events.recent_total(region, "rough_handling_events", current_tick);
  const recent_relocations = events.recent_total(region, "relocation_events", current_tick);
  const canopy_score = math_ops.clamp((tree_count / constants.full_canopy_tree_count) * 100, 0, 100);
  const nut_tree_bonus = math_ops.clamp(
    (nut_tree_count + harvested_nut_tree_count) * constants.nut_tree_bonus_per_tree,
    0,
    constants.max_nut_tree_bonus,
  );
  const stocked_feeder_bonus = math_ops.clamp(stocked_feeder_credit, 0, constants.max_stocked_feeder_bonus);
  const reforestation_bonus = math_ops.clamp(
    sapling_count * constants.reforestation_bonus_per_sapling,
    0,
    constants.max_reforestation_bonus,
  );
  const empty_feeder_penalty = math_ops.clamp(
    empty_feeders * constants.empty_feeder_penalty_per_feeder,
    0,
    constants.max_empty_feeder_penalty,
  );
  const rolling_pollution_penalty = math_ops.clamp(
    rolling_pollution * constants.pollution_penalty_multiplier,
    0,
    constants.max_pollution_penalty,
  );
  const recent_tree_loss_penalty = math_ops.clamp(
    recent_tree_loss * constants.tree_loss_penalty_per_tree,
    0,
    constants.max_tree_loss_penalty,
  );
  const squirrel_death_penalty = math_ops.clamp(
    recent_squirrel_deaths * constants.squirrel_death_penalty_per_event,
    0,
    constants.max_squirrel_death_penalty,
  );
  const rough_handling_penalty = math_ops.clamp(
    recent_rough_handling * constants.squirrel_rough_handling_penalty_per_event,
    0,
    constants.max_squirrel_rough_handling_penalty,
  );
  const relocation_bonus = math_ops.clamp(
    recent_relocations * constants.relocation_bonus_per_event,
    0,
    constants.max_relocation_bonus,
  );

  region.tree_count = tree_count;
  region.sapling_count = sapling_count;
  region.nut_tree_count = nut_tree_count;
  region.harvested_nut_tree_count = harvested_nut_tree_count;
  region.feeder_count = feeder_count;
  region.stocked_feeders = stocked_feeders;
  region.empty_feeders = empty_feeders;
  region.recent_tree_loss = recent_tree_loss;
  region.recent_squirrel_deaths = recent_squirrel_deaths;
  region.recent_rough_handling = recent_rough_handling;
  region.recent_relocations = recent_relocations;
  region.canopy_score = math_ops.round(canopy_score);
  region.nut_tree_bonus = math_ops.round(nut_tree_bonus);
  region.stocked_feeder_bonus = math_ops.round(stocked_feeder_bonus);
  region.reforestation_bonus = math_ops.round(reforestation_bonus);
  region.relocation_bonus = math_ops.round(relocation_bonus);
  region.empty_feeder_penalty = math_ops.round(empty_feeder_penalty);
  region.recent_tree_loss_penalty = math_ops.round(recent_tree_loss_penalty);
  region.squirrel_death_penalty = math_ops.round(squirrel_death_penalty);
  region.rough_handling_penalty = math_ops.round(rough_handling_penalty);
  region.rolling_pollution_penalty = math_ops.round(rolling_pollution_penalty);
  // Feeders are deliberately absent here. A placed feeder is a diversion tool and says nothing about
  // the health of a forest; only canopy, nut trees, and saplings raise it. Feeders still act on
  // squirrel unrest, trust, and habitat pressure below.
  region.forest_health = math_ops.round(
    math_ops.clamp(
      canopy_score + nut_tree_bonus + reforestation_bonus - rolling_pollution_penalty - recent_tree_loss_penalty,
      0,
      100,
    ),
  );
  region.squirrel_unrest = math_ops.round(
    math_ops.clamp(
      10 +
        recent_tree_loss_penalty +
        squirrel_death_penalty +
        rough_handling_penalty +
        rolling_pollution_penalty +
        empty_feeder_penalty -
        stocked_feeder_bonus -
        relocation_bonus * 0.8 -
        reforestation_bonus * 0.35 -
        region.forest_health * 0.15,
      0,
      100,
    ),
  );
  // canopy_score, not forest_health: standing trees are the habitat signal, and using the composite
  // health score would make nut trees, saplings, pollution, and tree loss each reach trust twice.
  // No tree, no home for the squirrel, so trust in a bare region settles low and only climbs as real
  // canopy returns. The tree-loss weight is reduced accordingly, since felling now also shows up here
  // as lost canopy rather than only as a decaying event.
  region.squirrel_trust = math_ops.round(
    math_ops.clamp(
      45 +
        canopy_score * 0.2 +
        stocked_feeder_bonus +
        nut_tree_bonus +
        relocation_bonus +
        reforestation_bonus * 0.5 -
        empty_feeder_penalty -
        squirrel_death_penalty -
        rough_handling_penalty * 0.75 -
        recent_tree_loss_penalty * 0.4 -
        rolling_pollution_penalty * 0.35,
      0,
      100,
    ),
  );
  region.habitat_pressure = math_ops.round(
    math_ops.clamp(
      (100 - region.forest_health) * 0.55 +
        region.squirrel_unrest * 0.65 +
        empty_feeder_penalty +
        squirrel_death_penalty * 0.35 +
        rough_handling_penalty * 0.2 -
        stocked_feeder_bonus * 0.4 -
        relocation_bonus * 0.5 -
        reforestation_bonus * 0.5,
      0,
      100,
    ),
  );
  factors.set_bands(region);
  region.drivers = factors.drivers(region);
  region.last_updated_tick = current_tick;
  region.dirty = false;

  return region;
}

/** A region of an old save can lack the tick, until the store adds it. */
export function region_needs_recompute(region: Partial<Region>, tick?: uint32): boolean {
  const current_tick = tick ?? game.tick;

  if (region.dirty) return true;

  if (region.last_updated_tick === undefined || region.last_updated_tick <= 0) return true;

  return current_tick - region.last_updated_tick >= constants.region_max_age;
}

export function ensure_region_recomputed(surface: LuaSurface, region_x: int32, region_y: int32, tick?: uint32): Region {
  const region = store.get_or_create(surface.index, region_x, region_y);
  if (region_needs_recompute(region, tick)) return recompute_region(surface, region_x, region_y, tick);

  return region;
}
