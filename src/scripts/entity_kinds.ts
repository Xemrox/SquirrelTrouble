// One description for each kind of entity that the mod reacts to. It says how the kind matches, and what happens when such
// an entity is built, removed, cloned or moved. The filters of these events come from the descriptions.
//
// A description stands in the package that owns the entity, and the package adds handlers_of() to its handlers.
// Leaf module: each package can import it.

import type {
  EventId,
  LuaEntity,
  LuaInventory,
  OnEntityClonedEvent,
  PlayerIndex,
  ScriptRaisedTeleportedEvent,
} from "factorio:runtime";
import {
  handle_entities,
  subject_of,
  type EntityEvent,
  type EntityFilter,
  type EntityType,
  type EventHandler,
  type GameFilter,
} from "./event_binding";

/** What the four events have in common when an entity appears. */
export interface EntityBuiltEvent {
  readonly entity: LuaEntity;
  /** Only on_built_entity has it. */
  readonly player_index?: PlayerIndex;
}

/** What the four events have in common when an entity goes away. */
export interface EntityRemovedEvent {
  readonly entity: LuaEntity;
  readonly name: defines.events;
  /** Only on_player_mined_entity has it. */
  readonly player_index?: PlayerIndex;
  /** Only on_entity_died has it. */
  readonly cause?: LuaEntity;
  /** The items that the player or the robot gets. Only the events for mining have it. */
  readonly buffer?: LuaInventory;
}

/** The entity is valid. For a cloned one, it is the clone. */
type Reaction<Event> = (this: void, entity: LuaEntity, event: Event) => void;

/** Nothing happens, for this reason. The game does not even raise the event for this kind. */
interface Nothing {
  readonly nothing_because: string;
}

/** Each kind must answer all four questions, so a forgotten one is a type error. */
export interface EntityKind {
  /** Two kinds must not match the same entity, or both react. */
  readonly matches: readonly EntityFilter[];
  readonly built: Reaction<EntityBuiltEvent> | Nothing;
  readonly removed: Reaction<EntityRemovedEvent> | Nothing;
  /** Another mod cloned it. */
  readonly cloned: Reaction<OnEntityClonedEvent> | Nothing;
  /** Another mod moved it, maybe to another surface. */
  readonly moved: Reaction<ScriptRaisedTeleportedEvent> | Nothing;
}

export function named(names: readonly string[]): EntityFilter[] {
  return names.map((name) => ({ filter: "name", name }));
}

export function of_type(types: readonly EntityType[]): EntityFilter[] {
  return types.map((type) => ({ filter: "type", type }));
}

const { events } = defines;

function handler_for<Event extends EntityEvent>(
  ids: readonly EventId<Event, GameFilter>[],
  { matches }: EntityKind,
  answer: Reaction<Event> | Nothing,
): EventHandler[] {
  if (typeof answer !== "function") return [];

  return [
    handle_entities(ids, matches, (event: Event) => {
      const entity = subject_of(event);
      // Another mod can destroy it during the same event.
      if (entity && entity.valid) answer(entity, event);
    }),
  ];
}

/** The handlers for all that happens to entities of this kind. */
export function handlers_of(kind: EntityKind): EventHandler[] {
  return [
    ...handler_for<EntityBuiltEvent>(
      [events.on_built_entity, events.on_robot_built_entity, events.script_raised_built, events.script_raised_revive],
      kind,
      kind.built,
    ),
    ...handler_for<EntityRemovedEvent>(
      [
        events.on_player_mined_entity,
        events.on_robot_mined_entity,
        events.on_entity_died,
        events.script_raised_destroy,
      ],
      kind,
      kind.removed,
    ),
    ...handler_for([events.on_entity_cloned], kind, kind.cloned),
    ...handler_for([events.script_raised_teleported], kind, kind.moved),
  ];
}

/** Tells the player who built the entity. A robot or a script gets no message. */
export function tell_builder({ player_index }: EntityBuiltEvent, message_key: string): void {
  const player = player_index !== undefined ? game.get_player(player_index) : undefined;
  if (player) player.print([message_key]);
}
