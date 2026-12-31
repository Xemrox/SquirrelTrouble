import type {
  DetailedItemOnLine,
  LuaEntity,
  LuaItemStack,
  LuaTransportLine,
  MapPosition,
  uint32,
} from "factorio:runtime";
import { position as position_math, vector as vector_math } from "math2d";
import * as constants from "../constants";
import type { BeltRide, SquirrelRecord, SquirrelTarget } from "../storage";
import * as carrying_ops from "./carrying";
import * as placeholder_ops from "./placeholder";
import * as render_ops from "./render";
import * as storage_ops from "./storage";
import * as target_ops from "./target";

/**
 * The first lines of a belt begin at its back: two, or four on a splitter, which is two belts wide. The others are the
 * front lines of a splitter, or the tunnel of an underground belt.
 */
function lines_at_back(belt_entity: LuaEntity): uint32 {
  return belt_entity.type === "splitter" ? 4 : 2;
}

// The next line begins at the end of the one before, or less than half a tile beside it. The line of the other half of a
// splitter is farther away.
const LARGEST_GAP = 0.4;

/** How far the place lies beside the line. */
function distance_to_line(line: LuaTransportLine, place: MapPosition): number {
  const front = line.get_line_item_position(0);
  const along = position_math.subtract(line.get_line_item_position(line.line_length), front);
  const entry = position_math.subtract(place, front);
  const share = (entry.x * along.x + entry.y * along.y) / (along.x * along.x + along.y * along.y);
  const remaining = line.line_length * math.max(0, math.min(1, share));
  return position_math.distance(place, line.get_line_item_position(remaining));
}

/**
 * Whether a squirrel can ride on from the end of the line. A dark tunnel scares it.
 * LuaTransportLine::output_lines does not help: it is empty as soon as the game has joined the lines of several belts,
 * about 90 ticks after they were built.
 */
function leads_on(line: LuaTransportLine): boolean {
  const belt_entity = line.owner;
  if (belt_entity.type === "splitter" && line.index <= lines_at_back(belt_entity)) return true;

  const place = line.get_line_item_position(0);
  let nearest_type: string | undefined;
  let nearest_distance = LARGEST_GAP;
  // This can also be a loader.
  for (const next_belt of belt_entity.belt_neighbours.outputs) {
    for (const line_index of $range(1, lines_at_back(next_belt))) {
      const distance = distance_to_line(next_belt.get_transport_line(line_index), place);
      if (distance < nearest_distance) {
        nearest_type = next_belt.type;
        nearest_distance = distance;
      }
    }
  }

  return nearest_type === "transport-belt" || nearest_type === "splitter";
}

/** Every kind of belt has a speed. The type does not say so, because it is the same for the prototypes of all entities. */
function speed_of(belt_entity: LuaEntity): number {
  return assert(belt_entity.prototype.belt_speed);
}

/**
 * Whether a squirrel at this distance to the end of the line must hop off now: at the end of the belts, or because robots
 * come to mine the belt. They first carry its items away, and would take the placeholder again and again.
 */
function must_hop_off(line: LuaTransportLine, remaining: number): boolean {
  const belt_entity = line.owner;
  if (belt_entity.to_be_deconstructed()) return true;

  // On a very fast belt, the squirrel would be behind the end in the next tick.
  const speed = speed_of(belt_entity);
  return remaining < math.max(constants.squirrel_belt_ride_edge_distance, speed) && !leads_on(line);
}

/** The space of one item on a belt, where a squirrel can sit. */
export interface BeltPlace {
  line: LuaTransportLine;
  /** The distance to the end of the line. */
  remaining: number;
  /** The item that lies there. */
  stack?: LuaItemStack;
}

/** On how many lines of a belt a squirrel can sit. They are the first ones. It does not sit in a tunnel. */
function count_of_lines_to_sit_on(belt_entity: LuaEntity): uint32 {
  return belt_entity.type === "splitter" ? 8 : 2;
}

/** The lines of a belt where a squirrel can sit, and first the given one. */
function lines_to_sit_on(belt_entity: LuaEntity, first_index: uint32): LuaTransportLine[] {
  const count = count_of_lines_to_sit_on(belt_entity);
  const lines: LuaTransportLine[] = [];
  for (const offset of $range(0, count - 1)) {
    lines.push(belt_entity.get_transport_line(((first_index - 1 + offset) % count) + 1));
  }
  return lines;
}

/** The free place that is the farthest from the end of the belt, so that the ride is long. */
export function free_place(belt_entity: LuaEntity, first_index: uint32): BeltPlace | undefined {
  const edge = constants.squirrel_belt_ride_edge_distance;
  for (const line of lines_to_sit_on(belt_entity, first_index)) {
    // At the end of a line, the game could put the placeholder onto the next belt.
    for (const remaining of $range(line.line_length - edge, edge, -constants.squirrel_belt_place_search_step)) {
      if (line.can_insert_at(remaining)) return { line, remaining };
    }
  }
  return undefined;
}

/** The place of the wanted item that is the farthest from the end of the belt. */
export function item_place(
  belt_entity: LuaEntity,
  first_index: uint32,
  is_wanted: (stack: LuaItemStack) => boolean,
): BeltPlace | undefined {
  for (const line of lines_to_sit_on(belt_entity, first_index)) {
    let place: BeltPlace | undefined;
    for (const { stack, position } of line.get_detailed_contents()) {
      // Another squirrel sits on a placeholder.
      const is_item = stack.name !== constants.names.belt_placeholder;
      if (is_item && is_wanted(stack) && (!place || position > place.remaining)) {
        place = { line, remaining: position, stack };
      }
    }
    if (place) return place;
  }
  return undefined;
}

function set_record_belt_rider(record: SquirrelRecord, active: boolean): void {
  const riders = storage_ops.get_active_belt_riders();
  if (active) {
    riders.set(record.squirrel_id, true);
  } else {
    riders.delete(record.squirrel_id);
  }
}

/** The squirrel stays at the place, but blocks it no longer. */
function unblock_place(record: SquirrelRecord, ride: BeltRide): void {
  const surface = game.surfaces[record.surface_index];
  if (surface && ride.placeholder_id !== undefined) {
    placeholder_ops.remove(surface, ride.position, ride.placeholder_id);
  }
  ride.placeholder_id = undefined;
}

export function clear_belt_ride(record: SquirrelRecord): void {
  const ride = record.belt_ride;
  if (!ride) return;

  unblock_place(record, ride);
  record.belt_ride = undefined;
  set_record_belt_rider(record, false);

  const surface = game.surfaces[record.surface_index];
  if (ride.drops_item && surface) carrying_ops.spill(record, surface, ride.position);
}

function refresh_belt_target_from_ride(record: SquirrelRecord, belt_entity: LuaEntity): void {
  const current_target: Partial<SquirrelTarget> = record.target ?? {};
  const target = target_ops.target_of(belt_entity, "belt", current_target.item_name, current_target.count ?? 1);
  record.target = target;
  target.line_index = current_target.line_index ?? 1;
}

/**
 * Older versions tried to stop the belt under a squirrel, and stored its ride in other ways. The squirrels of such a save
 * finish their visit without a ride.
 */
export function end_old_rides(): void {
  for (const [, record] of storage_ops.get_squirrel_store()) {
    record.belt_ride = undefined;
  }
  storage.squirrel_active_belt_riders = new LuaMap();
}

/**
 * The squirrel sits down at the place, which must be free now. It blocks nothing without a place, and where it must hop
 * off at once. With `drops_item`, the squirrel only holds the item that lay there.
 */
export function begin_belt_ride(
  record: SquirrelRecord,
  entity: LuaEntity,
  belt_entity: LuaEntity,
  place?: BeltPlace,
  drops_item?: boolean,
): void {
  clear_belt_ride(record);

  const line_index = (record.target && record.target.line_index) ?? 1;
  // The target can be a line in a tunnel, where no squirrel sits.
  const line_to_sit_on = ((line_index - 1) % count_of_lines_to_sit_on(belt_entity)) + 1;
  let line = place ? place.line : belt_entity.get_transport_line(line_to_sit_on);
  let remaining = place ? place.remaining : line.line_length - constants.squirrel_belt_ride_edge_distance;
  let placeholder_id: uint32 | undefined;
  if (place && !must_hop_off(line, remaining)) {
    const [line_of_item, item] = placeholder_ops.put(line, remaining);
    if (line_of_item && item) {
      line = line_of_item;
      remaining = item.position;
      placeholder_id = item.unique_id;
    }
  }

  const belt_under_squirrel = line.owner;
  const position = line.get_line_item_position(remaining);
  record.belt_ride = {
    belt: target_ops.target_of(belt_under_squirrel, "belt", undefined, 1),
    line_index: line.index,
    remaining,
    position,
    placeholder_id,
    drops_item: drops_item ? true : undefined,
  };
  set_record_belt_rider(record, true);
  entity.teleport(position);
  refresh_belt_target_from_ride(record, belt_under_squirrel);
}

/**
 * A squirrel that is not at its place on the line glides there: a line can begin beside the end of the one before, for
 * example when a belt leads into the side of another one.
 */
function glide_to(entity: LuaEntity, place: MapPosition, reach: number): void {
  let offset = position_math.subtract(place, entity.position);
  const distance = vector_math.length(offset);
  if (distance > reach) offset = position_math.multiply_scalar(offset, reach / distance);
  entity.teleport(position_math.add(entity.position, offset));
}

type FoundPlace = LuaMultiReturn<[line: LuaTransportLine | undefined, item: DetailedItemOnLine | undefined]>;

/**
 * Something took the placeholder, for example an inserter. The squirrel stays, and blocks its place again.
 * Returns nil when the belt is gone, or takes no placeholder.
 */
function block_place_again(record: SquirrelRecord, ride: BeltRide, entity: LuaEntity): FoundPlace {
  placeholder_ops.take_back(entity.surface, ride.position);
  const belt_entity = target_ops.resolve_target_reference(record.surface_index, ride.belt);
  if (!belt_entity) return $multi(undefined, undefined);

  const [line, item] = placeholder_ops.put(belt_entity.get_transport_line(ride.line_index), ride.remaining);
  if (item) ride.placeholder_id = item.unique_id;
  return $multi(line, item);
}

/** The placeholder, which can be on another belt since the last tick. */
function find_place(record: SquirrelRecord, ride: BeltRide, id: uint32, entity: LuaEntity): FoundPlace {
  const belt_entity = target_ops.resolve_entity_reference(ride.belt.entity);
  if (belt_entity) {
    const line = belt_entity.get_transport_line(ride.line_index);
    const item = placeholder_ops.find_on_line(line, id);
    if (item) return $multi(line, item);
  }

  const [line, item] = placeholder_ops.find_near(entity.surface, ride.position, id);
  if (item) return $multi(line, item);

  return block_place_again(record, ride, entity);
}

/** The squirrel follows its placeholder. Call it in every tick. */
export function advance_belt_ride(record: SquirrelRecord, entity: LuaEntity, tick: uint32): void {
  const ride = record.belt_ride;
  if (!ride) return;

  if (ride.placeholder_id === undefined) {
    // The belt also carries units, but this squirrel waits here for the end of its visit.
    entity.teleport(ride.position);
    const belt_entity = target_ops.resolve_entity_reference(ride.belt.entity);
    if (!belt_entity) {
      clear_belt_ride(record);
    } else if (must_hop_off(belt_entity.get_transport_line(ride.line_index), ride.remaining)) {
      record.action_due_tick = tick;
    }
    return;
  }

  const [line, item] = find_place(record, ride, ride.placeholder_id, entity);
  if (!(line && item)) {
    clear_belt_ride(record);
    return;
  }

  const belt_entity = line.owner;
  const remaining = item.position;
  ride.line_index = line.index;
  ride.remaining = remaining;
  ride.position = line.get_line_item_position(remaining);
  if (belt_entity !== ride.belt.entity) {
    ride.belt = target_ops.target_of(belt_entity, "belt", undefined, 1);
    refresh_belt_target_from_ride(record, belt_entity);
  }

  entity.direction = belt_entity.direction;
  entity.orientation = render_ops.direction_to_orientation(belt_entity.direction);
  glide_to(entity, ride.position, speed_of(belt_entity) * constants.squirrel_belt_ride_catch_up);

  if (must_hop_off(line, remaining)) {
    // The visit ends at the next update. A thief grabs once more.
    unblock_place(record, ride);
    record.action_due_tick = tick;
  }
}

/**
 * Takes items of one quality: the given one, or else the first that it finds.
 * Returns the count and the quality.
 */
export function remove_belt_item(
  belt_entity: LuaEntity,
  item_name: string,
  count?: uint32,
  quality?: string,
): LuaMultiReturn<[removed: uint32, quality: string | undefined]> {
  const max_line_index = math.min(
    belt_entity.get_max_transport_line_index(),
    constants.squirrel_transport_line_scan_limit,
  );

  for (const line_index of $range(1, max_line_index)) {
    const line = belt_entity.get_transport_line(line_index);

    if (line.valid) {
      for (const item of line.get_contents()) {
        if (item.name === item_name && (quality === undefined || item.quality === quality)) {
          return $multi(line.remove_item({ name: item_name, count: count ?? 1, quality: item.quality }), item.quality);
        }
      }
    }
  }

  return $multi(0, undefined);
}

export function advance_active_belt_riders(tick: uint32): void {
  for (const [squirrel_id] of storage_ops.get_active_belt_riders()) {
    const [record, entity] = storage_ops.find_squirrel(squirrel_id);

    if (
      record &&
      entity &&
      record.target &&
      record.target.target_type === "belt" &&
      record.mode === "blocking" &&
      record.belt_ride
    ) {
      advance_belt_ride(record, entity, tick);
    } else if (record) {
      clear_belt_ride(record);
    } else {
      storage_ops.get_active_belt_riders().delete(squirrel_id);
    }
  }
}
