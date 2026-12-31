import type { LuaEntity, uint32 } from "factorio:runtime";
import type { EntityType } from "../event_binding";
import type { SquirrelTarget, SquirrelTargetType } from "../storage";
import * as position_ops from "./position";

// Joins the parts with `..`. A template also calls tostring() for each part.
declare const concat: LuaConcat<number | string, number | string, string>;

/** For the filter of a search. */
export const BELT_TYPE_LIST: EntityType[] = ["transport-belt", "underground-belt", "splitter"];

export const BELT_TYPES: Record<string, true> = {};
for (const belt_type of BELT_TYPE_LIST) BELT_TYPES[belt_type] = true;

/** The storage key of a target entity, for target cooldowns. */
export function target_key(entity: LuaEntity): string {
  if (entity.unit_number !== undefined) return tostring(entity.unit_number);

  const place = position_ops.round_key(entity.position);
  return concat(entity.surface.index, concat(":", concat(entity.name, concat(":", place))));
}

export function resolve_entity_reference(entity: LuaEntity | undefined): LuaEntity | undefined {
  if (!(entity && entity.valid)) return undefined;

  return entity;
}

/** The entity must be valid. */
export function target_of(
  entity: LuaEntity,
  target_type: SquirrelTargetType,
  item_name?: string,
  count?: uint32,
): SquirrelTarget {
  return {
    target_type,
    entity,
    unit_number: entity.unit_number,
    name: entity.name,
    position: position_ops.clone(entity.position),
    item_name,
    count: count ?? 1,
  };
}

/** Returns nil when the entity is gone. */
export function serialize_target(
  entity: LuaEntity | undefined,
  target_type: SquirrelTargetType,
  item_name?: string,
  count?: uint32,
): SquirrelTarget | undefined {
  if (!(entity && entity.valid)) return undefined;

  return target_of(entity, target_type, item_name, count);
}

export function resolve_target_reference(
  surface_index: uint32,
  target: SquirrelTarget | undefined,
): LuaEntity | undefined {
  if (!target) return undefined;

  const entity = resolve_entity_reference(target.entity);
  if (entity) return entity;

  const surface = game.surfaces[surface_index];
  // The search raises an error for a name that no longer exists, because the player removed the mod of the entity.
  if (!surface || !prototypes.entity[target.name]) return undefined;

  const matches = surface.find_entities_filtered({
    position: target.position,
    name: target.name,
    limit: 1,
  });

  return matches[0];
}

const NAME_BY_OLD_FEEDER_NAME: Record<string, string> = {
  "squirrel-feeder-empty": "squirrel-feeder",
  "steel-squirrel-feeder-empty": "steel-squirrel-feeder",
};

function rename_old_feeder(target: SquirrelTarget | undefined): void {
  if (target) target.name = NAME_BY_OLD_FEEDER_NAME[target.name] ?? target.name;
}

/**
 * For saves from when an empty feeder was its own entity. The game raises an error for a search with an old name.
 */
export function rename_old_feeders(): void {
  for (const [, record] of storage.squirrels) {
    rename_old_feeder(record.target);
    rename_old_feeder(record.excursion_target);
  }
}
