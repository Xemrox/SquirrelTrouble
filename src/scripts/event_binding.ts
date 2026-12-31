// The only module that registers handlers with the game. A mod has one handler for each event, and a second registration
// silently replaces the first one, also its filter. So each package exports its handlers, scripts/runtime.ts lists the
// packages, and bind() registers each event once. docs/adr/0001-own-event-binding.md has the reasons.
//
// All players must register the same handlers, or a joining player desyncs. So nothing here may depend on the state of
// the game.

import type {
  CustomInputEvent,
  EventId,
  LuaEntity,
  LuaEntityClonedEventFilter,
  LuaEntityDamagedEventFilter,
  LuaEntityDiedEventFilter,
  LuaPlayerBuiltEntityEventFilter,
  LuaPlayerMinedEntityEventFilter,
  LuaRobotBuiltEntityEventFilter,
  LuaRobotMinedEntityEventFilter,
  LuaScriptRaisedBuiltEventFilter,
  LuaScriptRaisedDestroyEventFilter,
  LuaScriptRaisedReviveEventFilter,
  LuaScriptRaisedTeleportedEventFilter,
  uint32,
} from "factorio:runtime";

type Handler<Event> = (this: void, event: Event) => void;

export type EntityType = Extract<LuaEntityClonedEventFilter, { filter: "type" }>["type"];

/** The binding must understand each filter, so other kinds of the game, such as a ghost or `invert`, are a type error. */
export type EntityFilter = { filter: "name"; name: string } | { filter: "type"; type: EntityType };

/** The filters of the events that `handle_entities` accepts. Another event with a filter for entities can join them. */
export type GameFilter =
  | LuaPlayerBuiltEntityEventFilter
  | LuaRobotBuiltEntityEventFilter
  | LuaScriptRaisedBuiltEventFilter
  | LuaScriptRaisedReviveEventFilter
  | LuaPlayerMinedEntityEventFilter
  | LuaRobotMinedEntityEventFilter
  | LuaEntityDiedEventFilter
  | LuaScriptRaisedDestroyEventFilter
  | LuaEntityClonedEventFilter
  | LuaEntityDamagedEventFilter
  | LuaScriptRaisedTeleportedEventFilter;

/** All events about an entity have it in one of these fields. */
export interface EntityEvent {
  readonly entity?: LuaEntity;
  /** Only on_entity_cloned has it: the clone. */
  readonly destination?: LuaEntity;
}

/** What `handle` and `handle_entities` create. */
export interface EventHandler {
  readonly events: readonly EventId<object>[];
  /** Without it, the handler wants all of the events. */
  readonly filters?: readonly EntityFilter[];
  /** Written as a method, so that it accepts a handler for a certain event. */
  run(this: void, event: object): void;
}

/** What a package wants to hear from the game. */
export interface Handlers {
  readonly on_init?: (this: void) => void;
  readonly on_configuration_changed?: (this: void) => void;
  readonly on_nth_tick?: { readonly interval: uint32; readonly run: (this: void) => void };
  readonly events?: readonly EventHandler[];
  /** The key is the name of the custom input. */
  readonly inputs?: Readonly<Record<string, Handler<CustomInputEvent>>>;
}

/** The entity that the event is about. */
export function subject_of({ entity, destination }: EntityEvent): LuaEntity | undefined {
  return entity ?? destination;
}

/** The handler gets each of the events, whatever they are about. */
export function handle<Event extends object>(events: readonly EventId<Event>[], handler: Handler<Event>): EventHandler {
  return { events, run: handler };
}

/** The handler gets only the events about an entity that one of the filters allows. */
export function handle_entities<Event extends EntityEvent>(
  events: readonly EventId<Event, GameFilter>[],
  filters: readonly EntityFilter[],
  handler: Handler<Event>,
): EventHandler {
  return { events, filters, run: handler };
}

function add<Key extends AnyNotNil, Item>(lists: LuaMap<Key, Item[]>, key: Key, item: Item): void {
  const list = lists.get(key);
  if (list) list.push(item);
  else lists.set(key, [item]);
}

/** One function for all handlers. A single handler stays as it is, so that the game calls it directly. */
function in_order<Event>(handlers: Handler<Event>[]): Handler<Event> {
  const [first] = handlers;
  if (first && handlers.length === 1) return first;

  return (event) => {
    for (const handler of handlers) handler(event);
  };
}

/** The filter for the game: what any handler allows. Returns undefined when one handler wants all events. */
function common_filter(handlers: EventHandler[]): EntityFilter[] | undefined {
  const common: EntityFilter[] = [];
  for (const { filters } of handlers) {
    if (!filters) return undefined;
    for (const filter of filters) common.push(filter);
  }
  return common;
}

function allows(filters: readonly EntityFilter[], name: string | undefined, type: string | undefined): boolean {
  for (const filter of filters) {
    if (filter.filter === "name" ? filter.name === name : filter.type === type) return true;
  }
  return false;
}

/**
 * The game applies only the common filter, so this checks the filter of each handler. An entity that another mod destroyed
 * during the same event has no name any more, so only the handlers without a filter get it.
 */
function in_order_if_allowed(handlers: EventHandler[]): Handler<object> {
  return (event) => {
    const entity = subject_of(event);
    // Before the first handler, because it can destroy the entity.
    const is_there = entity !== undefined && entity.valid;
    const name = is_there ? entity.name : undefined;
    const type = is_there ? entity.type : undefined;
    for (const { filters, run } of handlers) {
      if (!filters || allows(filters, name, type)) run(event);
    }
  };
}

function bind_event(id: EventId<object>, handlers: EventHandler[]): void {
  const filters = common_filter(handlers);
  const needs_check = handlers.length > 1 && handlers.some((handler) => handler.filters !== undefined);
  const handler = needs_check ? in_order_if_allowed(handlers) : in_order(handlers.map(({ run }) => run));
  if (filters) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only handle_entities adds filters
    script.on_event(id as EventId<object, GameFilter>, handler, filters);
  } else {
    script.on_event(id, handler);
  }
}

/** Registers everything that the packages handle. The handlers of one event run in the order of the packages. */
export function bind(packages: readonly Handlers[]): void {
  const on_init: Handler<void>[] = [];
  const on_configuration_changed: Handler<unknown>[] = [];
  const by_interval = new LuaMap<uint32, Handler<unknown>[]>();
  const by_event = new LuaMap<EventId<object>, EventHandler[]>();
  const by_input = new LuaMap<string, Handler<CustomInputEvent>[]>();

  for (const handlers of packages) {
    if (handlers.on_init) on_init.push(handlers.on_init);
    if (handlers.on_configuration_changed) on_configuration_changed.push(handlers.on_configuration_changed);
    if (handlers.on_nth_tick) add(by_interval, handlers.on_nth_tick.interval, handlers.on_nth_tick.run);
    for (const handler of handlers.events ?? []) {
      for (const id of handler.events) add(by_event, id, handler);
    }
    for (const [name, handler] of pairs(handlers.inputs ?? {})) add(by_input, name, handler);
  }

  script.on_init(in_order(on_init));
  script.on_configuration_changed(in_order(on_configuration_changed));
  for (const [interval, handlers] of by_interval) script.on_nth_tick(interval, in_order(handlers));
  for (const [id, handlers] of by_event) bind_event(id, handlers);

  const inputs = new LuaMap<string, Handler<CustomInputEvent>>();
  /** The same function for each input, because the event names the input. */
  function on_input(event: CustomInputEvent): void {
    const handler = inputs.get(event.input_name);
    if (handler) handler(event);
  }
  for (const [name, handlers] of by_input) {
    inputs.set(name, in_order(handlers));
    script.on_event(name, on_input);
  }
}
