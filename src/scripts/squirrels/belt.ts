import type { LuaEntity, LuaTransportLine, MapPosition, uint32 } from "factorio:runtime";
import { position as position_math, vector as vector_math } from "math2d";
import * as constants from "../constants";
import type { BeltRide, SquirrelRecord, SquirrelTarget } from "../storage";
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

/**
 * Where a squirrel enters a line when it comes from the given place: the distance to the end of the line, and how far
 * beside the line the place is. A line usually begins where the one before ends. But the lines within a splitter overlap,
 * and a belt can lead into the side of another one.
 */
function line_entry(line: LuaTransportLine, place: MapPosition): LuaMultiReturn<[remaining: number, distance: number]> {
  const front = line.get_line_item_position(0);
  const along = position_math.subtract(line.get_line_item_position(line.line_length), front);
  const entry = position_math.subtract(place, front);
  const share = (entry.x * along.x + entry.y * along.y) / (along.x * along.x + along.y * along.y);
  const remaining = line.line_length * math.max(0, math.min(1, share));
  return $multi(remaining, position_math.distance(place, line.get_line_item_position(remaining)));
}

/** The line of the next belts that begins nearest to the end of the given line. */
function nearest_line(line: LuaTransportLine, next_belts: LuaEntity[]): LuaTransportLine | undefined {
  const place = line.get_line_item_position(0);
  let nearest: LuaTransportLine | undefined;
  let nearest_distance = math.huge;
  for (const next_belt of next_belts) {
    if (target_ops.BELT_TYPES[next_belt.type]) {
      for (const line_index of $range(1, lines_at_back(next_belt))) {
        const candidate = next_belt.get_transport_line(line_index);
        const [, distance] = line_entry(candidate, place);
        if (distance < nearest_distance) {
          nearest = candidate;
          nearest_distance = distance;
        }
      }
    }
  }

  return nearest;
}

/**
 * The line that continues the path of a squirrel, or nil at the end of the belts.
 * LuaTransportLine::output_lines does not help: it is empty as soon as the game has joined the lines of several belts,
 * about 90 ticks after they were built.
 */
function next_line(line: LuaTransportLine): LuaTransportLine | undefined {
  const belt_entity = line.owner;
  const line_index = line.index;
  const is_at_back = line_index <= lines_at_back(belt_entity);
  if (belt_entity.type === "splitter" && is_at_back) return belt_entity.get_transport_line(line_index + 4);

  return nearest_line(line, belt_entity.belt_neighbours.outputs);
}

function set_record_belt_rider(record: SquirrelRecord, active: boolean): void {
  const riders = storage_ops.get_active_belt_riders();
  if (active) {
    riders.set(record.squirrel_id, true);
  } else {
    riders.delete(record.squirrel_id);
  }
}

function set_belt_block_state(belt_entity: LuaEntity, blocked: boolean): void {
  if (!(belt_entity.valid && target_ops.BELT_TYPES[belt_entity.type])) return;

  const counts = storage_ops.get_belt_block_counts();
  const key = target_ops.target_key(belt_entity);
  const current = counts.get(key) ?? 0;

  if (blocked) {
    counts.set(key, current + 1);
    if (current === 0) belt_entity.disabled_by_script = true;
    return;
  }

  if (current <= 1) {
    counts.delete(key);
    belt_entity.disabled_by_script = false;
    return;
  }

  counts.set(key, current - 1);
}

/**
 * Ends the block of the belt under a squirrel. When the belt is gone, belt_entity is nil or a new belt on the same tile.
 * Then the count of the old belt goes away for all its squirrels, and the new belt stays as it is.
 */
function release_ridden_belt(ride: BeltRide, belt_entity: LuaEntity | undefined): void {
  if (belt_entity && belt_entity.unit_number === ride.belt.unit_number) {
    set_belt_block_state(belt_entity, false);
  } else {
    storage_ops.get_belt_block_counts().delete(tostring(ride.belt.unit_number));
  }
}

/** Removes the counts of belts without a squirrel, which older versions left behind. */
export function forget_unused_belt_blocks(): void {
  const used = new LuaSet<string>();
  for (const [, record] of storage_ops.get_squirrel_store()) {
    if (record.belt_ride) used.add(tostring(record.belt_ride.belt.unit_number));
  }

  const counts = storage_ops.get_belt_block_counts();
  for (const [key] of counts) {
    if (!used.has(key)) counts.delete(key);
  }
}

export function clear_belt_ride(record: SquirrelRecord | undefined): void {
  if (!(record && record.belt_ride)) return;

  const belt_entity = target_ops.resolve_target_reference(record.surface_index, record.belt_ride.belt);
  release_ridden_belt(record.belt_ride, belt_entity);

  record.belt_ride = undefined;
  set_record_belt_rider(record, false);
}

function refresh_belt_target_from_ride(record: SquirrelRecord, belt_entity: LuaEntity): void {
  if (!belt_entity.valid) return;

  const current_target: Partial<SquirrelTarget> = record.target ?? {};
  const target = target_ops.serialize_target(belt_entity, "belt", current_target.item_name, current_target.count ?? 1)!;
  record.target = target;
  target.line_index = current_target.line_index ?? 1;
}

/**
 * For rides from saves of older versions. They stored the line where the ride began, the half of a splitter, and the
 * distance from the middle of the belt.
 */
export function convert_old_rides(): void {
  for (const [, record] of storage_ops.get_squirrel_store()) {
    const ride: (BeltRide & { half_offset?: number; progress?: number }) | undefined = record.belt_ride;
    if (ride && ride.progress !== undefined) {
      ride.line_index = ((ride.line_index - 1) % 2) + ((ride.half_offset ?? 0) > 0 ? 3 : 1);
      ride.remaining = 0.5 - ride.progress;
      ride.progress = undefined;
      ride.half_offset = undefined;
    }
  }
}

export function begin_belt_ride(
  record: SquirrelRecord | undefined,
  entity: LuaEntity | undefined,
  belt_entity: LuaEntity | undefined,
  tick: uint32,
): void {
  if (!(record && entity && entity.valid && belt_entity && belt_entity.valid)) return;

  clear_belt_ride(record);

  const item_line_index = (record.target && record.target.line_index) ?? 1;
  const line_index = ((item_line_index - 1) % lines_at_back(belt_entity)) + 1;
  const line = belt_entity.get_transport_line(line_index);
  record.belt_ride = {
    belt: target_ops.serialize_target(belt_entity, "belt", undefined, 1)!,
    line_index,
    remaining: line.line_length - constants.squirrel_belt_ride_edge_distance,
    last_tick: tick,
  };
  set_record_belt_rider(record, true);
  set_belt_block_state(belt_entity, true);
  entity.teleport(line.get_line_item_position(record.belt_ride.remaining));
  refresh_belt_target_from_ride(record, belt_entity);
}

/** Puts the ride on the next line, which can belong to the same belt. */
function enter_line(
  record: SquirrelRecord,
  ride: BeltRide,
  previous_line: LuaTransportLine,
  line: LuaTransportLine,
): void {
  const belt_entity = previous_line.owner;
  ride.line_index = line.index;
  const [remaining] = line_entry(line, previous_line.get_line_item_position(0));
  ride.remaining = remaining;
  if (line.owner === belt_entity) return;

  release_ridden_belt(ride, belt_entity);
  set_belt_block_state(line.owner, true);
  ride.belt = target_ops.serialize_target(line.owner, "belt", undefined, 1)!;
  refresh_belt_target_from_ride(record, line.owner);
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

/**
 * A dark tunnel scares a squirrel, so its visit ends in front of an underground belt, at the next update. A thief grabs
 * once more.
 */
function end_visit(record: SquirrelRecord, tick: uint32): void {
  record.blocking_until_tick = tick;
  record.action_due_tick = tick;
}

export function advance_belt_ride(
  record: SquirrelRecord | undefined,
  entity: LuaEntity | undefined,
  tick: uint32,
): boolean {
  if (!(record && entity && entity.valid && record.belt_ride)) return false;

  const ride = record.belt_ride;
  let belt_entity = target_ops.resolve_target_reference(record.surface_index, ride.belt);
  if (!belt_entity) {
    clear_belt_ride(record);
    return false;
  }

  // A circuit condition can stop a belt. Then the squirrel stays where it is, like the items.
  const is_stopped = belt_entity.status === defines.entity_status.disabled_by_control_behavior;
  const ticks = is_stopped ? 0 : math.max(0, tick - ride.last_tick);
  let speed = belt_entity.prototype.belt_speed!;
  let line = belt_entity.get_transport_line(ride.line_index);
  ride.remaining -= ticks * speed;
  while (ride.remaining < constants.squirrel_belt_ride_edge_distance) {
    let following = next_line(line);
    if (following && following.owner.type === "underground-belt") {
      end_visit(record, tick);
      following = undefined;
    }
    if (!following) {
      ride.remaining = constants.squirrel_belt_ride_edge_distance;
      break;
    }
    if (ride.remaining >= 0) break;

    const ticks_left = -ride.remaining / speed;
    enter_line(record, ride, line, following);
    line = following;
    belt_entity = line.owner;
    speed = belt_entity.prototype.belt_speed!;
    ride.remaining -= ticks_left * speed;
  }

  ride.last_tick = tick;
  entity.direction = belt_entity.direction;
  entity.orientation = render_ops.direction_to_orientation(belt_entity.direction);
  glide_to(entity, line.get_line_item_position(ride.remaining), ticks * speed * constants.squirrel_belt_ride_catch_up);
  return true;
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
