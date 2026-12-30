// Behavioral tests for scripts/squirrels/belt.ts. Exercises the
// belt mechanics against a live transport
// belt and rider entity plus real storage, so the ongoing decomposition of the
// squirrel runtime cannot silently change belt riding, blocking or theft.

import type { LuaEntity, LuaTransportBeltControlBehavior, MapPosition, uint32 } from "factorio:runtime";
import { position as position_math } from "math2d";
import * as squirrels from "scripts.squirrels.module";
import { set_up, surface, tear_down } from "../scene";
import * as constants from "../../scripts/constants";
import * as belt from "../../scripts/squirrels/belt";
import * as belt_theft from "../../scripts/squirrels/belt_theft";
import * as target_ops from "../../scripts/squirrels/target";
import type {
  BeltRide,
  SquirrelBase,
  SquirrelIntent,
  SquirrelMode,
  SquirrelRecord,
  SquirrelTarget,
} from "../../scripts/storage";
import { record_with } from "./records";

const BELT_POS = { x: 220, y: 220 };

function squirrel_force(): string {
  return game.forces[constants.squirrel_force_name] ? constants.squirrel_force_name : "player";
}

function new_rider(): LuaEntity {
  const rider = surface().create_entity({
    name: constants.names.squirrel,
    position: BELT_POS,
    force: squirrel_force(),
  });
  assert.is_not_nil(rider);
  return rider!;
}

/** Places a belt, splitter, or loader some tiles away from BELT_POS. */
function place(name: string, offset: MapPosition, direction: defines.direction, type?: "input" | "output"): LuaEntity {
  const entity = surface().create_entity({
    name,
    position: { x: BELT_POS.x + offset.x, y: BELT_POS.y + offset.y },
    direction,
    type,
    force: "player",
  });
  assert.is_not_nil(entity);
  return entity!;
}

function place_eastward(name: string, x: number, y = 0): LuaEntity {
  return place(name, { x, y }, defines.direction.east);
}

// Positions in the game are multiples of 1/256, so a step can be a little longer than the way.
const ROUNDING = 0.01;

function new_record(squirrel_id: uint32): SquirrelRecord {
  // The stored target of a real squirrel has all fields, but the ride needs only the line.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the ride replaces this target
  const target = { line_index: 1 } as SquirrelRecord["target"];
  return record_with({ squirrel_id, surface_index: surface().index, target });
}

/** The time that a squirrel needs to ride along this number of belts. */
function ride_ticks(belts: number): uint32 {
  return math.floor(belts / prototypes.entity["transport-belt"]!.belt_speed!);
}

function block_counts(entity: LuaEntity, count: uint32): LuaMap<string, uint32> {
  const counts = new LuaMap<string, uint32>();
  counts.set(tostring(entity.unit_number), count);
  return counts;
}

function total_blocks(): uint32 {
  let total = 0;
  for (const [, count] of storage.squirrel_belt_block_counts) total += count;
  return total;
}

/** The tests give the record another mode, as `modes.begin` does. The other fields of the old mode stay. */
function change_mode(record: SquirrelRecord, mode: SquirrelMode): void {
  const changeable: { mode: SquirrelMode } = record;
  changeable.mode = mode;
}

/** Calls check in every tick with the way that the squirrel moved, until it rests on the last belt. */
function watch_ride(
  record: SquirrelRecord,
  last_belt: LuaEntity,
  check: (moved: number, belt: LuaEntity) => void,
  on_finished?: () => void,
): void {
  async(constants.squirrel_belt_inspect_duration);
  let before = record.entity.position;
  on_tick(() => {
    const position = record.entity.position;
    const moved = position_math.distance(before, position);
    const belt_under_squirrel = record.belt_ride!.belt.entity;
    check(moved, belt_under_squirrel);
    before = position;
    if (belt_under_squirrel === last_belt && moved === 0) {
      if (on_finished) on_finished();
      done();
    }
  });
}

/** The first item on the belts. */
function item_position(belts: LuaEntity[]): MapPosition | undefined {
  for (const part of belts) {
    for (const index of $range(1, part.get_max_transport_line_index())) {
      const line = part.get_transport_line(index);
      if (line.length > 0) {
        const [, position] = line.get_item_position(1);
        return position;
      }
    }
  }
  return undefined;
}

type OwnFields = {
  [Mode in SquirrelMode]: Omit<Extract<SquirrelRecord, { mode: Mode }>, keyof SquirrelBase>;
};

/** What a record needs in each mode. The compiler complains here when a mode is missing. */
function own_fields(target: SquirrelTarget): OwnFields {
  const walk = { destination: BELT_POS, arrival_distance: 0.8 };
  return {
    idle: { mode: "idle" },
    roam: { mode: "roam", ...walk },
    approach: { mode: "approach", target, ...walk },
    inspect: { mode: "inspect", target },
    blocking: { mode: "blocking", target, blocking_until_tick: 500 },
    retreat: { mode: "retreat", intent: "deposit", ...walk },
    flee: { mode: "flee", arrival_distance: 0.8, flee_last_progress_tick: 90 },
  };
}

const ALL_MODES: SquirrelMode[] = ["idle", "roam", "approach", "inspect", "blocking", "retreat", "flee"];

describe("squirrels.belt submodule", () => {
  let belt_entity: LuaEntity;
  let rider: LuaEntity;

  before_each(() => {
    set_up(BELT_POS);
    belt_entity = place_eastward("transport-belt", 0);
    rider = new_rider();
  });

  after_each(tear_down);

  it("begins a belt ride: blocks the belt, registers the rider, records the ride", () => {
    const record = new_record(1);

    belt.begin_belt_ride(record, rider, belt_entity, 100);

    assert.is_not_nil(record.belt_ride);
    assert.is_true(storage.squirrel_active_belt_riders.get(1));
    assert.is_false(belt_entity.active);
    assert.equal("belt", record.target!.target_type);
  });

  it("clears a belt ride: releases the block and deregisters the rider", () => {
    const record = new_record(1);
    belt.begin_belt_ride(record, rider, belt_entity, 100);

    assert.equal(1, total_blocks());

    belt.clear_belt_ride(record);

    assert.is_nil(record.belt_ride);
    assert.is_nil(storage.squirrel_active_belt_riders.get(1));
    // The block count is the deterministic contract. (belt_entity.active toggles
    // back to true here too, but Factorio only reflects that on the next tick,
    // and begin/clear run on the same tick in this test.)
    assert.equal(0, total_blocks());
  });

  it("releases the first belt when the squirrel begins a ride on another one", () => {
    const other_belt = place_eastward("transport-belt", 0, 3);
    const record = new_record(1);
    belt.begin_belt_ride(record, rider, belt_entity, 100);

    belt.begin_belt_ride(record, rider, other_belt, 110);

    assert.same(block_counts(other_belt, 1), storage.squirrel_belt_block_counts);
  });

  it("starts and continues no ride without a record or without a squirrel", () => {
    const record = new_record(1);
    belt.begin_belt_ride(undefined, rider, belt_entity, 100);
    belt.begin_belt_ride(record, undefined, belt_entity, 100);
    assert.is_nil(record.belt_ride);

    belt.begin_belt_ride(record, rider, belt_entity, 100);
    assert.is_false(belt.advance_belt_ride(undefined, rider, 110));
    assert.is_false(belt.advance_belt_ride(record, undefined, 110));
    rider.destroy();
    assert.is_false(belt.advance_belt_ride(record, rider, 110));
  });

  it("removes items from a belt transport line", () => {
    const line = belt_entity.get_transport_line(defines.transport_line.left_line);
    line.insert_at_back({ name: constants.names.nut, count: 1 });

    const [removed] = belt.remove_belt_item(belt_entity, constants.names.nut, 1);

    assert.is_true(removed >= 1);
  });

  it("takes the item that it looks for, not another item that comes first", () => {
    const left = belt_entity.get_transport_line(defines.transport_line.left_line);
    const right = belt_entity.get_transport_line(defines.transport_line.right_line);
    left.insert_at_back({ name: "coal", count: 1 });
    right.insert_at_back({ name: "iron-plate", count: 1 });

    const [removed] = belt.remove_belt_item(belt_entity, "iron-plate", 1);
    assert.equal(1, removed);

    assert.equal(1, left.get_item_count("coal"));
    assert.equal(0, right.get_item_count("iron-plate"));
  });

  it("starts no ride on a belt that is gone", () => {
    const record = new_record(1);
    belt_entity.destroy();

    belt.begin_belt_ride(record, rider, belt_entity, 100);

    assert.is_nil(record.belt_ride);
    assert.same({}, storage.squirrel_active_belt_riders);
  });

  it("does not move a squirrel without a ride", () => {
    const before = rider.position;

    assert.is_false(belt.advance_belt_ride(new_record(1), rider, 110));

    assert.same(before, rider.position);
  });

  const DIRECTIONS: Record<"north" | "east" | "south" | "west", MapPosition> = {
    north: { x: 0, y: -1 },
    east: { x: 1, y: 0 },
    south: { x: 0, y: 1 },
    west: { x: -1, y: 0 },
  };
  for (const [direction, ahead] of pairs(DIRECTIONS)) {
    it(`moves steadily along a belt to the ${direction}`, () => {
      belt_entity.direction = defines.direction[direction];
      const record = new_record(1);
      belt.begin_belt_ride(record, rider, belt_entity, 100);

      const step = ride_ticks(0.25);
      for (const tick of $range(100 + step, 100 + 3 * step, step)) {
        const before = rider.position;
        assert.is_true(belt.advance_belt_ride(record, rider, tick));
        const after = rider.position;
        const x = after.x - before.x;
        const y = after.y - before.y;
        assert.is_true(x * ahead.x + y * ahead.y > 0, `forward at tick ${tick}`);
        assert.equal(0, x * ahead.y + y * ahead.x, `sideways at tick ${tick}`);
      }
      assert.equal(belt_entity, record.belt_ride!.belt.entity);
    });
  }

  it("gets equally far over several belts in one long step and in many short steps", () => {
    let last_belt = belt_entity;
    for (const index of $range(1, 5)) last_belt = place_eastward("transport-belt", index);

    const duration = ride_ticks(2.7);

    function ride(ticks_per_step: uint32): LuaMultiReturn<[belt: LuaEntity, position: MapPosition]> {
      const record = new_record(1);
      belt.begin_belt_ride(record, rider, belt_entity, 100);
      for (const tick of $range(100 + ticks_per_step, 100 + duration, ticks_per_step)) {
        belt.advance_belt_ride(record, rider, tick);
      }
      return $multi(record.belt_ride!.belt.entity, rider.position);
    }

    const [belt_after_short_steps, short_steps] = ride(1);
    const [belt_after_long_step, long_step] = ride(duration);

    assert.is_true(short_steps.x > belt_entity.position.x + 1);
    assert.not_equal(last_belt, belt_after_short_steps);
    assert.equal(belt_after_short_steps, belt_after_long_step);
    assert.is_true(math.abs(short_steps.x - long_step.x) < 0.01);
    assert.equal(short_steps.y, long_step.y);
  });

  it("keeps the item, the count, and the line of the target on the next belt", () => {
    const next_belt = place_eastward("transport-belt", 1);
    const record = new_record(1);
    record.target = target_ops.serialize_target(belt_entity, "belt", "iron-plate", 3)!;
    record.target.line_index = 2;
    belt.begin_belt_ride(record, rider, belt_entity, 100);

    belt.advance_belt_ride(record, rider, 100 + ride_ticks(1.4));

    const target = record.target;
    assert.equal(next_belt, target.entity);
    assert.equal("iron-plate", target.item_name);
    assert.equal(3, target.count);
    assert.equal(2, target.line_index);
  });

  for (const [half, line_index] of pairs({ left: 2, right: 4 })) {
    it(`stays on the ${half} half from one splitter to the next`, () => {
      belt_entity.destroy();
      const splitter = place_eastward("splitter", 0);
      const next_splitter = place_eastward("splitter", 1);
      const record = new_record(1);
      record.target!.line_index = line_index;
      belt.begin_belt_ride(record, rider, splitter, 100);
      const y_before = rider.position.y;

      belt.advance_belt_ride(record, rider, 100 + ride_ticks(1.4));

      assert.equal(next_splitter, record.belt_ride!.belt.entity);
      assert.equal(y_before, rider.position.y);
    });
  }

  const ENDS: Record<string, (record: SquirrelRecord) => void> = {
    roams: (record) => {
      change_mode(record, "roam");
    },
    "walks to a target": (record) => {
      change_mode(record, "approach");
    },
    "wants a chest": (record) => {
      record.target!.target_type = "chest";
    },
    "is gone": (record) => {
      record.entity.destroy();
    },
  };
  for (const [name, change] of pairs(ENDS)) {
    it(`ends the ride when the squirrel ${name}`, () => {
      const record = new_record(1);
      record.entity = rider;
      change_mode(record, "blocking");
      storage.squirrels.set(1, record);
      belt.begin_belt_ride(record, rider, belt_entity, 100);
      belt.advance_active_belt_riders(105);
      assert.is_not_nil(record.belt_ride);

      change(record);
      belt.advance_active_belt_riders(110);

      assert.is_nil(record.belt_ride);
      assert.same({}, storage.squirrel_active_belt_riders);
      assert.same({}, storage.squirrel_belt_block_counts);
    });
  }

  // Saves of older versions hold such records, and a squirrel that flees keeps some fields too.
  for (const mode of ALL_MODES) {
    const rides_on = mode === "blocking";
    it(`${rides_on ? "goes on with" : "ends"} the ride of a squirrel in mode ${mode} with fields of all other modes`, () => {
      const target = target_ops.serialize_target(belt_entity, "belt")!;
      const record = record_with({
        ...new_record(1),
        entity: rider,
        intent: "steal",
        destination: BELT_POS,
        arrival_distance: 0.8,
        excursion_target: target,
        excursion_intent: "inspect",
        blocking_until_tick: 500,
        feeder_nibbles_remaining: 3,
        flee_last_progress_tick: 90,
        flee_last_progress_position: BELT_POS,
        ...own_fields(target)[mode],
        target,
      });
      storage.squirrels.set(1, record);
      belt.begin_belt_ride(record, rider, belt_entity, 100);

      belt.advance_active_belt_riders(105);

      assert.equal(rides_on, record.belt_ride !== undefined);
      assert.equal(rides_on, storage.squirrel_active_belt_riders.has(1));
      assert.equal(mode, record.mode);
      assert.equal(3, record.feeder_nibbles_remaining);
      assert.equal(target, record.excursion_target);
    });
  }

  it("ends the ride when the belt is no longer valid", () => {
    const record = new_record(1);
    belt.begin_belt_ride(record, rider, belt_entity, 100);
    belt_entity.destroy();

    const advanced = belt.advance_belt_ride(record, rider, 110);

    assert.is_false(advanced);
    assert.is_nil(record.belt_ride);
  });

  describe("with two squirrels on one belt", () => {
    let second_rider: LuaEntity;
    let first: SquirrelRecord;
    let second: SquirrelRecord;

    before_each(() => {
      second_rider = new_rider();
      first = new_record(1);
      second = new_record(2);
      storage.squirrels.set(1, first);
      storage.squirrels.set(2, second);
      belt.begin_belt_ride(first, rider, belt_entity, 100);
      belt.begin_belt_ride(second, second_rider, belt_entity, 100);
      assert.same(block_counts(belt_entity, 2), storage.squirrel_belt_block_counts);
    });

    it("keeps the count through the cleanup until the last squirrel leaves", () => {
      belt.forget_unused_belt_blocks();
      assert.same(block_counts(belt_entity, 2), storage.squirrel_belt_block_counts);

      belt.clear_belt_ride(first);
      belt.forget_unused_belt_blocks();
      assert.same(block_counts(belt_entity, 1), storage.squirrel_belt_block_counts);

      belt.clear_belt_ride(second);
      assert.same({}, storage.squirrel_belt_block_counts);
    });

    it("forgets the count when the belt is gone", () => {
      belt_entity.destroy();

      belt.clear_belt_ride(first);
      assert.same({}, storage.squirrel_belt_block_counts);

      belt.clear_belt_ride(second);
      assert.same({}, storage.squirrel_belt_block_counts);
    });

    it("keeps the count of a new belt on the same tile", () => {
      belt_entity.destroy();
      belt_entity = place_eastward("transport-belt", 0);
      belt.clear_belt_ride(second);
      belt.begin_belt_ride(second, second_rider, belt_entity, 110);

      belt.clear_belt_ride(first);

      assert.same(block_counts(belt_entity, 1), storage.squirrel_belt_block_counts);
    });
  });

  it("forgets the count of a replaced belt when the squirrel rides on to the next belt", () => {
    const next_belt = place_eastward("transport-belt", 1);
    const record = new_record(1);
    belt.begin_belt_ride(record, rider, belt_entity, 100);
    belt_entity.destroy();
    belt_entity = place_eastward("transport-belt", 0);

    belt.advance_belt_ride(record, rider, 130);

    assert.equal(next_belt, record.belt_ride!.belt.entity);
    assert.same(block_counts(next_belt, 1), storage.squirrel_belt_block_counts);
  });

  it("keeps the rider at the exit of an underground belt that leads nowhere", () => {
    belt_entity.destroy();
    const exit = place("underground-belt", { x: 0, y: 0 }, defines.direction.east, "output");
    const record = new_record(1);
    belt.begin_belt_ride(record, rider, exit, 100);

    belt.advance_belt_ride(record, rider, 130);

    assert.equal(exit, record.belt_ride!.belt.entity);
  });

  function expect_squirrel_stays_at_the_end(ridden: LuaEntity): void {
    const record = new_record(1);
    belt.begin_belt_ride(record, rider, ridden, 100);

    for (const tick of $range(101, 100 + ride_ticks(3))) belt.advance_belt_ride(record, rider, tick);

    assert.equal(ridden, record.belt_ride!.belt.entity);
    const line_end = ridden.get_line_item_position(
      defines.transport_line.left_line,
      constants.squirrel_belt_ride_edge_distance,
    );
    assert.is_true(position_math.distance(line_end, rider.position) < 0.01);
  }

  it("passes a splitter at the speed of the belt", () => {
    place_eastward("splitter", 1, 0.5);
    place_eastward("transport-belt", 2);
    const record = new_record(1);
    belt.begin_belt_ride(record, rider, belt_entity, 100);
    const start = rider.position.x;

    belt.advance_belt_ride(record, rider, 100 + ride_ticks(2));

    const moved = rider.position.x - start;
    assert.is_true(math.abs(moved - 2) < 0.02, `moved ${moved} tiles`);
  });

  it("leaves a squirrel on the right half of a splitter where it is when the ride ends", () => {
    belt_entity.destroy();
    const record = new_record(1);
    record.entity = rider;
    record.target!.line_index = 3;
    belt.begin_belt_ride(record, rider, place_eastward("splitter", 0), 100);
    const before = rider.position;

    belt.clear_belt_ride(record);

    assert.same(before, rider.position);
  });

  const COURSES: Record<
    string,
    { from: defines.direction; to: defines.direction; before: MapPosition; behind: MapPosition }
  > = {
    "to the east": {
      from: defines.direction.south,
      to: defines.direction.east,
      before: { x: 0, y: -1 },
      behind: { x: -1, y: 0 },
    },
    "to the south": {
      from: defines.direction.east,
      to: defines.direction.south,
      before: { x: -1, y: 0 },
      behind: { x: 0, y: -1 },
    },
  };
  for (const [name, course] of pairs(COURSES)) {
    it(`enters a belt ${name} from the side near its middle`, () => {
      belt_entity.destroy();
      place("transport-belt", course.behind, course.to);
      const crossed = place("transport-belt", { x: 0, y: 0 }, course.to);
      const record = new_record(1);
      belt.begin_belt_ride(record, rider, place("transport-belt", course.before, course.from), 100);

      belt.advance_belt_ride(record, rider, 100 + ride_ticks(0.9));

      assert.equal(crossed, record.belt_ride!.belt.entity);
      const remaining = record.belt_ride!.remaining;
      assert.is_true(remaining > 0.2 && remaining < 0.8, `${remaining} tiles before the end`);
    });
  }

  it("holds the squirrel near the end of a belt that leads nowhere", () => {
    expect_squirrel_stays_at_the_end(belt_entity);
  });

  it("holds the squirrel near the end of a belt that leads into a loader", () => {
    const loader = place("loader", { x: 1.5, y: 0 }, defines.direction.east, "input");
    assert.equal(loader, belt_entity.belt_neighbours.outputs[0]);

    expect_squirrel_stays_at_the_end(belt_entity);
  });

  it("holds a squirrel that sits on an entrance in front of the tunnel", () => {
    belt_entity.destroy();
    const entrance = place("underground-belt", { x: 0, y: 0 }, defines.direction.east, "input");
    const exit = place("underground-belt", { x: 4, y: 0 }, defines.direction.east, "output");
    assert.equal(exit, entrance.underground_belt_neighbour);

    expect_squirrel_stays_at_the_end(entrance);
  });

  // Each case is a ride as an older version stored it, and the line that continues it.
  const OLD_RIDES: Record<string, { belt: string; line_index: uint32; half_offset?: number; line_after: uint32 }> = {
    "a belt": { belt: "transport-belt", line_index: 2, half_offset: 0, line_after: 2 },
    "the belt after a splitter": { belt: "transport-belt", line_index: 3, half_offset: 0, line_after: 1 },
    "the left half of a splitter": { belt: "splitter", line_index: 6, half_offset: -0.5, line_after: 2 },
    "the right half of a splitter": { belt: "splitter", line_index: 1, half_offset: 0.5, line_after: 3 },
    "a splitter, without its half": { belt: "splitter", line_index: 2, line_after: 2 },
  };
  for (const [name, old_ride] of pairs(OLD_RIDES)) {
    it(`continues a ride from an old save on ${name}`, () => {
      belt_entity.destroy();
      belt_entity = place_eastward(old_ride.belt, 0);
      const record = new_record(1);
      const stored_ride = {
        belt: target_ops.serialize_target(belt_entity, "belt", undefined, 1),
        line_index: old_ride.line_index,
        half_offset: old_ride.half_offset,
        progress: 0.2,
        last_tick: 100,
      };
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- an old ride has other fields
      record.belt_ride = stored_ride as unknown as BeltRide;
      storage.squirrels.set(1, record);
      storage.squirrels.set(2, new_record(2));

      belt.convert_old_rides();
      // A second run changes nothing.
      belt.convert_old_rides();

      const ride: Partial<BeltRide> = record.belt_ride;
      assert.is_true(math.abs(ride.remaining! - 0.3) < 0.001);
      ride.remaining = undefined;
      assert.same({ belt: ride.belt, line_index: old_ride.line_after, last_tick: 100 }, ride);
      assert.is_nil(storage.squirrels.get(2)!.belt_ride);
    });
  }

  it("prunes active-rider entries that no longer have a record", () => {
    storage.squirrel_active_belt_riders.set(999, true);

    belt.advance_active_belt_riders(200);

    assert.is_nil(storage.squirrel_active_belt_riders.get(999));
  });
});

// The squirrel rides in the real game loop, and the tests look at it in every tick.
tags("slow_belts");
describe("squirrels.belt ride in the game loop", () => {
  let player_position: MapPosition;

  before_each(() => {
    set_up(BELT_POS);
    const player = game.players[1]!;
    player_position = player.position;
    player.teleport({ x: BELT_POS.x - 12, y: BELT_POS.y }, surface());
  });

  after_each(() => {
    tear_down();
    game.players[1]!.teleport(player_position, surface());
  });

  const EAST = defines.direction.east;
  const NORTH = defines.direction.north;
  const SOUTH = defines.direction.south;

  /** How far east and south of the start it lies. */
  interface CourseBelt extends MapPosition {
    direction: defines.direction;
    name?: string;
    type?: "input" | "output";
  }

  /** Places the belts and puts a squirrel onto the first one. */
  function start_ride(
    course: CourseBelt[],
    line_index: uint32,
    intent?: SquirrelIntent,
  ): LuaMultiReturn<[record: SquirrelRecord, belts: LuaEntity[]]> {
    const belts: LuaEntity[] = [];
    for (const part of course) belts.push(place(part.name ?? "transport-belt", part, part.direction, part.type));
    const start = { x: BELT_POS.x, y: BELT_POS.y + 2 };
    const squirrel_id = squirrels.debug_spawn_squirrel(surface().index, start, game.tick)!;
    const record = storage.squirrels.get(squirrel_id)!;
    const changeable: { intent?: SquirrelIntent } = record;
    changeable.intent = intent ?? "inspect";
    record.target = target_ops.serialize_target(belts[0], "belt", "iron-plate", 1)!;
    record.target.line_index = line_index;
    belt_theft.start_belt_block(record, record.entity, belts[0]!, game.tick);
    return $multi(record, belts);
  }

  function with_belts(course: CourseBelt[], name: string): CourseBelt[] {
    const result: CourseBelt[] = [];
    for (const { x, y, direction } of course) result.push({ x, y, direction, name });
    return result;
  }

  const LEFT_CURVE: CourseBelt[] = [
    { x: 0, y: 0, direction: EAST },
    { x: 1, y: 0, direction: NORTH },
    { x: 1, y: -1, direction: NORTH },
    { x: 1, y: -2, direction: NORTH },
  ];
  const RIGHT_CURVE: CourseBelt[] = [
    { x: 0, y: 0, direction: EAST },
    { x: 1, y: 0, direction: SOUTH },
    { x: 1, y: 1, direction: SOUTH },
    { x: 1, y: 2, direction: SOUTH },
  ];

  const SMOOTH_COURSES: Record<string, CourseBelt[]> = {
    "straight belts": [
      { x: 0, y: 0, direction: EAST },
      { x: 1, y: 0, direction: EAST },
      { x: 2, y: 0, direction: EAST },
      { x: 3, y: 0, direction: EAST },
    ],
    "a curve to the left": LEFT_CURVE,
    "a curve to the right": RIGHT_CURVE,
    "fast belts with a curve": with_belts(LEFT_CURVE, "fast-transport-belt"),
    "express belts with a curve": with_belts(RIGHT_CURVE, "express-transport-belt"),
    "belts that become faster": [
      { x: 0, y: 0, direction: EAST },
      { x: 1, y: 0, direction: EAST },
      { x: 2, y: 0, direction: EAST, name: "express-transport-belt" },
      { x: 3, y: 0, direction: EAST, name: "express-transport-belt" },
    ],
  };
  for (const [name, course] of pairs(SMOOTH_COURSES)) {
    for (const [lane, line_index] of pairs({ left: 1, right: 2 })) {
      it(`moves smoothly beside an item over ${name} on the ${lane} lane`, () => {
        const [record, belts] = start_ride(course, line_index);
        const last_belt = belts[belts.length - 1]!;
        const line = belts[0]!.get_transport_line(line_index);
        assert.is_true(
          line.insert_at(1 - constants.squirrel_belt_ride_edge_distance, { name: "iron-plate", count: 1 }),
        );

        watch_ride(record, last_belt, (moved, belt_under_squirrel) => {
          const speed = belt_under_squirrel.prototype.belt_speed!;
          assert.is_true(moved <= speed + ROUNDING, `moved ${moved} tiles in one tick`);
          const distance = position_math.distance(record.entity.position, item_position(belts)!);
          const is_at_end = belt_under_squirrel === last_belt && record.belt_ride!.remaining < 0.2;
          // At the end, only the item goes on to the edge.
          assert.is_true(distance < (is_at_end ? 0.2 : 0.11), `${distance} tiles away from the item`);
        });
      });
    }
  }

  const COURSES_WITHOUT_JUMP: Record<string, { line_index: uint32; line_after: uint32; course: CourseBelt[] }> = {
    "through a splitter on its half": {
      line_index: 1,
      line_after: 1,
      course: [
        { x: 0, y: 0, direction: EAST },
        { x: 1, y: 0.5, direction: EAST, name: "splitter" },
        { x: 2, y: 1, direction: EAST },
        { x: 2, y: 0, direction: EAST },
      ],
    },
    "through a splitter to the only half that leads on": {
      line_index: 1,
      line_after: 1,
      course: [
        { x: 0, y: 0, direction: EAST },
        { x: 1, y: 0.5, direction: EAST, name: "splitter" },
        { x: 2, y: 1, direction: EAST },
      ],
    },
    "into the side of another belt": {
      line_index: 2,
      line_after: 2,
      course: [
        { x: 0, y: 0, direction: EAST },
        { x: 1, y: -1, direction: SOUTH },
        { x: 1, y: 0, direction: SOUTH },
        { x: 1, y: 1, direction: SOUTH },
      ],
    },
  };
  for (const [name, { line_index, line_after, course }] of pairs(COURSES_WITHOUT_JUMP)) {
    it(`moves without a jump ${name}`, () => {
      const [record, belts] = start_ride(course, line_index);
      const last_belt = belts[belts.length - 1]!;

      watch_ride(
        record,
        last_belt,
        (moved, belt_under_squirrel) => {
          // Between two steps of the ride, the game also carries the squirrel along with the belt.
          const speed = belt_under_squirrel.prototype.belt_speed!;
          const limit = speed * (constants.squirrel_belt_ride_catch_up + 1) + ROUNDING;
          assert.is_true(moved <= limit, `moved ${moved} tiles in one tick`);
        },
        () => {
          const end = last_belt.get_line_item_position(line_after, constants.squirrel_belt_ride_edge_distance);
          assert.is_true(position_math.distance(end, record.entity.position) < ROUNDING);
        },
      );
    });
  }

  const ENTRANCE: CourseBelt = { x: 2, y: 0, direction: EAST, name: "underground-belt", type: "input" };
  const EXIT: CourseBelt = { x: 5, y: 0, direction: EAST, name: "underground-belt", type: "output" };

  const COURSES_TO_TUNNELS: Record<string, CourseBelt[]> = {
    "a belt": [{ x: 0, y: 0, direction: EAST }, { x: 1, y: 0, direction: EAST }, ENTRANCE, EXIT],
    "an express belt": [{ x: 1, y: 0, direction: EAST, name: "express-transport-belt" }, ENTRANCE, EXIT],
    "a splitter": [
      { x: 0, y: 0, direction: EAST },
      { x: 1, y: 0.5, direction: EAST, name: "splitter" },
      ENTRANCE,
      EXIT,
    ],
    "a belt when the tunnel has no exit": [{ x: 0, y: 0, direction: EAST }, { x: 1, y: 0, direction: EAST }, ENTRANCE],
    "a belt that leads into the side of an exit": [
      { x: 5, y: -2, direction: SOUTH },
      { x: 5, y: -1, direction: SOUTH },
      EXIT,
    ],
  };
  const MODE_AFTER: Record<"inspect" | "steal", SquirrelMode> = { inspect: "roam", steal: "retreat" };
  for (const [name, course] of pairs(COURSES_TO_TUNNELS)) {
    for (const [intent, mode_after] of pairs(MODE_AFTER)) {
      it(`hops off before an underground belt from ${name} with the intent ${intent}`, () => {
        const [record, belts] = start_ride(course, 1, intent);
        for (const part of belts) {
          for (const line_index of $range(1, part.get_max_transport_line_index())) {
            part.get_transport_line(line_index).insert_at_back({ name: "iron-plate", count: 1 });
          }
        }

        async(constants.squirrel_belt_inspect_duration - 60);
        on_tick(() => {
          if (record.belt_ride) {
            assert.not_equal("underground-belt", record.belt_ride.belt.entity.type);
            return;
          }
          assert.equal(mode_after, record.mode);
          assert.equal(intent === "steal", record.carrying !== undefined);
          done();
        });
      });
    }
  }

  it("stops while a circuit condition stops the belt, and rides on without a jump", () => {
    const course = [
      { x: 0, y: 0, direction: EAST },
      { x: 1, y: 0, direction: EAST },
      { x: 2, y: 0, direction: EAST },
    ];
    const [record, belts] = start_ride(course, 1);
    const stopped_belt = belts[1]!;
    const combinator = place("constant-combinator", { x: 1, y: 3 }, NORTH);
    const red = defines.wire_connector_id.circuit_red;
    const belt_connector = stopped_belt.get_wire_connector(red, true);
    assert.is_true(belt_connector.connect_to(combinator.get_wire_connector(red, true)));
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a belt has this kind of behavior
    const behavior = stopped_belt.get_or_create_control_behavior() as LuaTransportBeltControlBehavior;
    behavior.circuit_condition = {
      comparator: ">",
      first_signal: { type: "virtual", name: "signal-A" },
      constant: 0,
    };
    behavior.circuit_enable_disable = true;

    async(200);
    after_ticks(60, () => {
      const stop = record.entity.position;
      assert.equal(stopped_belt, record.belt_ride!.belt.entity);

      after_ticks(30, () => {
        assert.same(stop, record.entity.position);
        behavior.circuit_enable_disable = false;

        watch_ride(record, belts[2]!, (moved) => {
          const speed = stopped_belt.prototype.belt_speed!;
          assert.is_true(moved <= speed + ROUNDING, `moved ${moved} tiles in one tick`);
        });
      });
    });
  });
});
