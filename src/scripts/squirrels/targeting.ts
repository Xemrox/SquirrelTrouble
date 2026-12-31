import type { LuaEntity, MapPosition, uint32 } from "factorio:runtime";
import { position as position_math } from "math2d";
import * as constants from "../constants";
import * as feeders from "../feeders/module";
import type { RegionReport } from "../regions/module";
import type { SquirrelIntent, SquirrelRecord, SquirrelState, SquirrelTarget, SquirrelTargetType } from "../storage";
import * as position_util from "../util/position";
import * as cooldowns from "./cooldowns";
import * as intent_ops from "./intent";
import * as item_choice from "./item_choice";
import * as target_ops from "./target";

interface TargetSearch {
  record: SquirrelRecord;
  state: SquirrelState;
  report: RegionReport | undefined;
  tick: uint32;
  origin_position: MapPosition;
  radius: number;
  max_distance_from_origin?: number;
  max_distance_from_home: number;
  /** It is added to the score of a target that the squirrel only inspects. */
  inspect_bonus: number;
}

type FoundTarget = LuaMultiReturn<[target: SquirrelTarget | undefined, intent: SquirrelIntent | undefined]>;

/** Squirrels come back to a target only after a while, and a stocked feeder keeps them off a belt. */
function is_left_alone(entity: LuaEntity, target_type: SquirrelTargetType, tick: uint32): boolean {
  return (
    cooldowns.target_is_on_cooldown(entity, tick) ||
    (target_type === "belt" && feeders.find_protecting_feeder(entity.surface.index, entity.position) !== undefined)
  );
}

/**
 * What the squirrel does at the entity if it acts now, or nil when it leaves the entity alone. It does not
 * look at the items there.
 */
export function intent_at(
  record: SquirrelRecord,
  state: SquirrelState,
  report: RegionReport | undefined,
  entity: LuaEntity,
  target_type: SquirrelTargetType,
  tick: uint32,
): SquirrelIntent | undefined {
  if (is_left_alone(entity, target_type, tick)) return undefined;

  return intent_ops.local_target_intent(state, report, target_type, cooldowns.theft_is_available(record, tick));
}

/** Without a target, the score has no meaning. */
type ScoredTarget = LuaMultiReturn<[target: SquirrelTarget | undefined, score: number]>;

/** The caller checks first that squirrels do not leave the target alone. */
function build_squirrel_target(
  record: SquirrelRecord,
  opportunity: SquirrelTarget,
  origin_position: MapPosition,
  max_distance_from_origin: number | undefined,
  max_distance_from_home: number,
): ScoredTarget {
  const entity = opportunity.entity;
  const current_distance_squared = position_math.distance_squared(origin_position, entity.position);
  if (
    max_distance_from_origin !== undefined &&
    current_distance_squared > max_distance_from_origin * max_distance_from_origin
  ) {
    return $multi(undefined, 0);
  }

  let target_radius: number =
    opportunity.target_type === "belt" ? constants.squirrel_belt_target_radius : constants.squirrel_chest_target_radius;
  target_radius = math.min(target_radius, max_distance_from_home);

  if (position_math.distance_squared(record.home_position, entity.position) > target_radius * target_radius) {
    return $multi(undefined, 0);
  }

  const candidate = target_ops.target_of(entity, opportunity.target_type, opportunity.item_name, opportunity.count);
  candidate.line_index = opportunity.line_index;
  let score = 0;
  if (candidate.item_name !== undefined && record.last_loot_name === candidate.item_name) {
    score += constants.squirrel_repeat_item_bonus;
  }

  score -= current_distance_squared * 0.015;
  if (candidate.target_type === "belt") {
    score += 6;
  } else if (candidate.target_type === "feeder") {
    score += 10;
  }

  return $multi(candidate, score);
}

/**
 * How much a squirrel likes what it finds at a target. The bonus for the item that it stole last is not
 * part of it, because build_squirrel_target adds that bonus. An empty belt has no item.
 */
function target_desirability(
  target_type: SquirrelTargetType,
  item_name: string | undefined,
  report: RegionReport | undefined,
): number {
  if (item_name === undefined) return 4;

  let desirability = item_choice.item_desirability(item_name);
  if (target_type === "feeder") {
    const habitat_pressure = (report && report.habitat_pressure) ?? 0;
    desirability = desirability + 18 + math.min(habitat_pressure / 8, 10);
  }

  return desirability;
}

/** Returns the entity as a target and what the squirrel wants to do there, or nil. */
function consider_scanned_target(
  search: TargetSearch,
  entity: LuaEntity,
  target_type: SquirrelTargetType,
): LuaMultiReturn<[target: SquirrelTarget | undefined, intent: SquirrelIntent | undefined, score: number]> {
  const record = search.record;

  const intent = intent_at(record, search.state, search.report, entity, target_type, search.tick);
  if (intent === undefined) return $multi(undefined, undefined, 0);

  const opportunity = item_choice.choose_item(entity, target_type, record.last_loot_name, intent === "inspect");
  if (!opportunity) return $multi(undefined, undefined, 0);

  const [candidate, base_score] = build_squirrel_target(
    record,
    opportunity,
    search.origin_position,
    search.max_distance_from_origin,
    search.max_distance_from_home,
  );
  if (!candidate) return $multi(undefined, undefined, 0);

  let score = base_score + target_desirability(target_type, candidate.item_name, search.report);
  if (intent === "inspect") score += search.inspect_bonus;

  return $multi(candidate, intent, score);
}

function scan_targets(search: TargetSearch): FoundTarget {
  const surface = game.surfaces[search.record.surface_index];
  if (!surface) return $multi(undefined, undefined);

  const area = position_util.square_around(search.origin_position, search.radius);
  let best: SquirrelTarget | undefined;
  let best_intent: SquirrelIntent | undefined;
  let best_score = -math.huge;

  function consider_all(entities: LuaEntity[], target_type: SquirrelTargetType): void {
    for (const entity of entities) {
      const [candidate, intent, score] = consider_scanned_target(search, entity, target_type);
      if (candidate && score > best_score) {
        best = candidate;
        best_intent = intent;
        best_score = score;
      }
    }
  }

  // A dark tunnel scares squirrels, so they do not sit on underground belts.
  consider_all(surface.find_entities_filtered({ area, type: ["transport-belt", "splitter"] }), "belt");
  consider_all(surface.find_entities_filtered({ area, name: constants.feeder_entity_names }), "feeder");
  consider_all(surface.find_entities_filtered({ area, type: ["container", "logistic-container"] }), "chest");

  return $multi(best, best_intent);
}

export function find_local_target(
  record: SquirrelRecord,
  state: SquirrelState,
  report: RegionReport | undefined,
  tick: uint32,
  origin_position: MapPosition,
): LuaMultiReturn<[target: SquirrelTarget | undefined, intent: SquirrelIntent | undefined]> {
  const radius = intent_ops.state_local_target_radius(state);
  return scan_targets({
    record,
    state,
    report,
    tick,
    origin_position,
    radius,
    max_distance_from_origin: radius,
    max_distance_from_home: intent_ops.state_wander_distance(state, report) + radius,
    inspect_bonus: 4,
  });
}

export function find_excursion_target(
  record: SquirrelRecord,
  state: SquirrelState,
  report: RegionReport | undefined,
  tick: uint32,
  origin_position: MapPosition,
): LuaMultiReturn<[target: SquirrelTarget | undefined, intent: SquirrelIntent | undefined]> {
  const home_limit = intent_ops.state_wander_distance(state, report) + intent_ops.state_local_target_radius(state);

  return scan_targets({
    record,
    state,
    report,
    tick,
    origin_position,
    radius: home_limit,
    max_distance_from_home: home_limit,
    inspect_bonus: 0,
  });
}

/** The next belt for a thief: one where it can sit, or an underground belt beside it. */
export function find_nearby_belt_target(
  record: SquirrelRecord,
  state: SquirrelState,
  report: RegionReport | undefined,
  tick: uint32,
  origin_position: MapPosition,
  item_name: string,
  quality?: string,
): SquirrelTarget | undefined {
  const surface = game.surfaces[record.surface_index];
  if (!surface) return undefined;

  const home_limit = intent_ops.state_wander_distance(state, report) + constants.squirrel_belt_handoff_radius;
  let best: SquirrelTarget | undefined;
  let best_score = -math.huge;

  function consider_all(entities: LuaEntity[]): void {
    for (const entity of entities) {
      const opportunity = !is_left_alone(entity, "belt", tick)
        ? item_choice.choose_belt_item(entity, item_name, false, quality)
        : undefined;
      if (opportunity && opportunity.item_name === item_name) {
        const [candidate, score] = build_squirrel_target(
          record,
          opportunity,
          origin_position,
          constants.squirrel_belt_handoff_radius,
          home_limit,
        );
        if (candidate && score > best_score) {
          best = candidate;
          best_score = score;
        }
      }
    }
  }

  const walk_area = position_util.square_around(origin_position, constants.squirrel_belt_handoff_radius);
  consider_all(surface.find_entities_filtered({ area: walk_area, type: ["transport-belt", "splitter"] }));
  // A squirrel does not sit on an underground belt, so it must reach the items from where it sits.
  const reach_area = position_util.square_around(origin_position, constants.squirrel_underground_belt_reach);
  consider_all(surface.find_entities_filtered({ area: reach_area, type: "underground-belt" }));

  return best;
}
