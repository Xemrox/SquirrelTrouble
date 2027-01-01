// The interface of the package, and the jobs that go through all squirrels.

import type { int32, LuaEntity, LuaPlayer, MapPosition, uint32 } from "factorio:runtime";
import * as constants from "../constants";
import { handlers_of, named, of_type, type EntityKind } from "../entity_kinds";
import { handle, type Handlers } from "../event_binding";
import * as regions from "../regions/module";
import { every, type Job } from "../repeating_jobs";
import type { SquirrelRecord } from "../storage";
import * as belt_ops from "./belt";
import * as carrying_ops from "./carrying";
import * as cooldowns from "./cooldowns";
import * as decisions from "./decisions";
import * as flee from "./flee";
import * as lifecycle from "./lifecycle";
import * as modes from "./modes";
import * as placeholder_ops from "./placeholder";
import * as population_ops from "./population";
import * as record_ops from "./record";
import * as stash_ops from "./stash";
import * as state_ops from "./state";
import * as storage_ops from "./storage";
import * as target_ops from "./target";
import * as variant_ops from "./variant";
import * as view_ops from "./view";
import type { SquirrelOverlayState } from "./view";

const HURT_SOUND = "squirrel-madness-angry-squeak";

export const is_squirrel_entity: (this: void, entity: LuaEntity | undefined) => boolean = record_ops.is_squirrel_entity;

export const squirrel_id_for_entity: (this: void, entity: LuaEntity | undefined) => uint32 | undefined =
  record_ops.id_for_entity;

export const forget_expired_targets: (this: void, tick: uint32) => void = cooldowns.forget_expired_targets;

export const forget_unknown_loot: (this: void) => void = carrying_ops.forget_unknown_loot;

export const normalize_entity_variants: (this: void) => void = variant_ops.normalize_entity_variants;

/** The squirrel lives in the other region from now on. Returns nil when nothing moved. */
export const relocate_squirrel: (
  this: void,
  squirrel_id: uint32,
  region_x: int32,
  region_y: int32,
  tick?: uint32,
) => { position: MapPosition; region_x: int32; region_y: int32 } | undefined = population_ops.relocate;

function remove_vanished_squirrels(): void {
  for (const [, record] of storage_ops.get_squirrel_store()) {
    if (!target_ops.resolve_entity_reference(record.entity)) lifecycle.remove_vanished(record);
  }
}

/** For surfaces that are gone: the loot goes with them. */
export function remove_records_by_surface(is_gone: (this: void, surface_index: uint32) => boolean): void {
  for (const [, record] of storage_ops.get_squirrel_store()) {
    if (is_gone(record.surface_index)) lifecycle.discard(record);
  }
}

function update_each_squirrel(
  update: (this: void, record: SquirrelRecord, entity: LuaEntity, tick: uint32) => void,
  tick: uint32,
): void {
  for (const [, record] of storage_ops.get_squirrel_store()) {
    const entity = target_ops.resolve_entity_reference(record.entity);
    if (entity) update(record, entity, tick);
  }
}

/** The game loop runs them in this order. */
export const jobs: readonly Job[] = [
  // Before the update, because the visit of a rider whose belt ends is due in the same tick.
  every(1, (tick) => {
    belt_ops.advance_active_belt_riders(tick);
  }),
  // The jobs below skip a squirrel without its entity, so only this one drops its loot and forgets it.
  every(constants.squirrel_cleanup_interval, () => {
    remove_vanished_squirrels();
  }),
  // A fleeing squirrel moves on in every tick, and before the regions change.
  every(1, (tick) => {
    update_each_squirrel(decisions.update_fleeing_squirrel, tick);
  }),
  every(constants.squirrel_update_interval, (tick) => {
    population_ops.update(tick);
  }),
  every(constants.squirrel_update_interval, () => {
    stash_ops.cleanup_empty_stashes();
  }),
  // After the fleeing ones, so a squirrel whose fear has just ended can be updated again in the same tick.
  every(constants.squirrel_update_interval, (tick) => {
    update_each_squirrel(decisions.update_squirrel, tick);
  }),
];

export function on_squirrel_removed(entity: LuaEntity | undefined, tick?: uint32): void {
  if (!record_ops.is_squirrel_entity(entity)) return;

  const record = record_ops.for_entity(entity);
  if (record) lifecycle.remove_killed(record, entity);

  const coord = regions.position_to_region_coord(entity.position);
  state_ops.get_region_activity(entity.surface.index, coord.x, coord.y).grief_until_tick =
    (tick ?? game.tick) + constants.squirrel_grief_duration;
}

/**
 * The squirrel's reaction to rough handling or a step by the player: it flees and squeaks. Returns the squirrel's current
 * entity, which can differ from the given one after a change of the variant.
 */
export function on_hurt(entity: LuaEntity, tick: uint32 | undefined, player: LuaPlayer): LuaEntity {
  const record = record_ops.for_entity(entity);
  if (record) flee.scare(record, entity, player, tick ?? game.tick);

  const active_entity = (record && record.entity) ?? entity;
  player.play_sound({ path: HURT_SOUND, volume_modifier: 0.85 });
  active_entity.surface.play_sound({ path: HURT_SOUND, position: active_entity.position, volume_modifier: 0.65 });
  return active_entity;
}

/**
 * The squirrel reacts to a step of the player on it. The player moves onto it again with each tile, so a squirrel that
 * the player has just scared does not react.
 */
export function on_step(entity: LuaEntity, tick: uint32, player: LuaPlayer): void {
  const record = record_ops.for_entity(entity);
  if (!(record && flee.was_just_scared_by(record, player, tick))) on_hurt(entity, tick, player);
}

export function entity_for_squirrel_id(squirrel_id: uint32 | undefined): LuaEntity | undefined {
  const [, entity] = storage_ops.find_squirrel(squirrel_id);
  return entity;
}

export const selection_overlay_state: (
  this: void,
  entity: LuaEntity | undefined,
  tick?: uint32,
) => SquirrelOverlayState | undefined = view_ops.selection_overlay_state;

/** The squirrels on their way to the stash walk to its new place, or to another stash when it left their region. */
function redirect_squirrels(stash_id: uint32, tick: uint32): void {
  update_each_squirrel((record, entity) => {
    if (record.mode === "retreat" && record.stash_id === stash_id) modes.start_retreat(record, entity, tick);
  }, tick);
}

export const stash_kind: EntityKind = {
  matches: named([constants.names.stash]),
  built: { nothing_because: "The squirrel that creates a stash registers it. The mod does not use other stashes." },
  removed: { nothing_because: "The next cleanup of the empty stashes also forgets those that are gone." },
  cloned(clone) {
    // It belongs to the region where it stands.
    const coord = regions.position_to_region_coord(clone.position);
    stash_ops.register_stash(clone, coord.x, coord.y);
  },
  moved(stash, event) {
    // From now on, it belongs to the region where it stands.
    const coord = regions.position_to_region_coord(stash.position);
    const stash_id = stash_ops.move_stash(stash, event.old_surface_index, coord.x, coord.y);
    if (stash_id !== undefined) redirect_squirrels(stash_id, event.tick);
  },
};

/** The belts on which squirrels sit. The placeholder that holds their place must not go to anybody. */
export const belt_kind: EntityKind = {
  matches: of_type(target_ops.BELT_TYPE_LIST),
  built: { nothing_because: "A new belt is empty." },
  removed(_, event) {
    placeholder_ops.remove_from_mined(event.buffer);
  },
  cloned: placeholder_ops.remove_from_clone,
  moved: { nothing_because: "The game cannot move a belt." },
};

/** An inserter can hold a placeholder, until the squirrel takes it back in the next tick. */
export const inserter_kind: EntityKind = {
  matches: of_type(["inserter"]),
  built: { nothing_because: "A new inserter is empty." },
  removed(_, event) {
    placeholder_ops.remove_from_mined(event.buffer);
  },
  cloned: { nothing_because: "A gap: a clone that is made in this one tick keeps the placeholder." },
  moved: { nothing_because: "The squirrel takes the placeholder back from the inserters near it." },
};

export const handlers: Handlers = {
  events: [
    ...handlers_of(stash_kind),
    ...handlers_of(belt_kind),
    ...handlers_of(inserter_kind),
    handle([defines.events.on_chunk_generated], (event) => {
      population_ops.seed_chunk_population(event.surface, event.position, event.area, game.tick);
    }),
  ],
};
