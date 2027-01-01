// Behavioral tests for scripts/squirrels/belt.ts. Exercises the belt mechanics against a live transport belt and rider
// entity plus real storage. The tests of the placeholder are in placeholder_test.ts.

import type { LuaEntity, LuaTransportBeltControlBehavior, MapPosition, uint32 } from "factorio:runtime";
import { position as position_math } from "math2d";
import * as squirrels_debug from "../../scripts/squirrels/debug";
import * as squirrel_migrations from "../../scripts/squirrels/migrations";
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
import { clone } from "../../scripts/util/position";
import { change_mode, record_with } from "./records";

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

/** How many squirrels block a place on the belt. */
function placeholder_count(belt_with_items: LuaEntity): uint32 {
  return squirrels_debug.debug_blocked_place_count(surface().index, belt_with_items.position);
}

/** A squirrel that sits in a free place of the belt. */
function sit(
  squirrel_id: uint32,
  entity: LuaEntity,
  belt_under_squirrel: LuaEntity,
  line_index: uint32 = 1,
): SquirrelRecord {
  // The stored target of a real squirrel has all fields, but the ride needs only the line.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the ride replaces this target
  const target = { target_type: "belt", line_index } as SquirrelTarget;
  const record = record_with({ squirrel_id, surface_index: surface().index, entity, mode: "blocking", target });
  storage.squirrels.set(squirrel_id, record);
  belt.begin_belt_ride(record, entity, belt_under_squirrel, belt.free_place(belt_under_squirrel, line_index));
  return record;
}

/**
 * Calls check in every tick with the way that the squirrel moved, until it hops off. The last belt is missing when a
 * splitter decides where the ride ends.
 */
function watch_ride(
  record: SquirrelRecord,
  last_belt: LuaEntity | undefined,
  check: (moved: number, belt: LuaEntity) => void,
): void {
  async(constants.squirrel_belt_inspect_duration);
  let before = record.entity.position;
  let belt_under_squirrel: LuaEntity | undefined;
  on_tick(() => {
    if (!record.belt_ride) {
      assert.is_not_nil(belt_under_squirrel);
      assert.equal(last_belt ?? belt_under_squirrel, belt_under_squirrel);
      done();
      return;
    }
    const position = record.entity.position;
    belt_under_squirrel = record.belt_ride.belt.entity;
    check(position_math.distance(before, position), belt_under_squirrel);
    before = position;
  });
}

/** A ride as an older version stored it. */
function old_ride(ridden: LuaEntity): BeltRide {
  const stored = {
    belt: target_ops.serialize_target(ridden, "belt", undefined, 1),
    line_index: 1,
    half_offset: 0,
    progress: 0.2,
    last_tick: 100,
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- an old ride has other fields
  return stored as unknown as BeltRide;
}

/** Runs real game ticks until the squirrel frees its place at the end of the belts. */
function ride_to_end(record: SquirrelRecord, on_finished: () => void): void {
  // Only this test moves the squirrel, not the game loop.
  storage.squirrels = new LuaMap();
  storage.squirrel_active_belt_riders = new LuaMap();
  async(400);
  on_tick(() => {
    belt.advance_belt_ride(record, record.entity, game.tick);
    if (record.belt_ride!.placeholder_id === undefined) {
      on_finished();
      done();
    }
  });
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

  it("begins a belt ride: blocks a place, registers the rider, records the ride", () => {
    const record = sit(1, rider, belt_entity, 2);

    const ride = record.belt_ride!;
    assert.equal(belt_entity, ride.belt.entity);
    assert.equal("belt", ride.belt.target_type);
    assert.equal(2, ride.line_index);
    assert.equal(1, belt_entity.get_transport_line(2).get_item_count(constants.names.belt_placeholder));
    assert.same({ [1]: true }, storage.squirrel_active_belt_riders);
    assert.equal("belt", record.target!.target_type);
    assert.same(ride.position, rider.position);
  });

  it("clears a belt ride: frees the place and deregisters the rider", () => {
    const record = sit(1, rider, belt_entity);

    belt.clear_belt_ride(record);

    assert.is_nil(record.belt_ride);
    assert.same({}, storage.squirrel_active_belt_riders);
    assert.equal(0, placeholder_count(belt_entity));
  });

  it("frees the place on the first belt when the squirrel begins a ride on another one", () => {
    const other_belt = place_eastward("transport-belt", 0, 3);
    const record = sit(1, rider, belt_entity);

    belt.begin_belt_ride(record, rider, other_belt, belt.free_place(other_belt, 1));

    assert.equal(0, placeholder_count(belt_entity));
    assert.equal(1, placeholder_count(other_belt));
  });

  it("blocks nothing when it gets no place, and waits where it sits", () => {
    const record = sit(1, rider, belt_entity);
    belt.begin_belt_ride(record, rider, belt_entity);
    const ride = record.belt_ride!;
    const line = belt_entity.get_transport_line(1);
    assert.same(line.get_line_item_position(1 - constants.squirrel_belt_ride_edge_distance), ride.position);
    rider.teleport({ x: BELT_POS.x + 3, y: BELT_POS.y });

    belt.advance_belt_ride(record, rider, 100);

    assert.equal(0, placeholder_count(belt_entity));
    assert.same(ride.position, rider.position);
    assert.is_table(record.belt_ride);
  });

  it("finds the free place that is the farthest from the end, and none on a full belt", () => {
    const far = belt.free_place(belt_entity, 1)!;
    assert.equal(1, far.line.index);
    assert.is_true(math.abs(far.remaining - 0.85) < 0.001);

    const filled = place_eastward("transport-belt", 0, 2);
    place_eastward("transport-belt", -1, 2);
    for (const line_index of $range(1, 2)) {
      const line = filled.get_transport_line(line_index);
      for (const place_index of $range(0, 4)) line.insert_at(place_index * 0.25, { name: "iron-plate", count: 1 });
    }
    assert.is_nil(belt.free_place(filled, 1));
  });

  it("finds the wanted item that is the farthest from the end, but not the place of another squirrel", () => {
    sit(1, rider, belt_entity);
    const line = belt_entity.get_transport_line(1);
    line.insert_at(0, { name: "coal", count: 1 });
    line.insert_at(0.3, { name: "coal", count: 1 });
    const find = (name: string) => belt.item_place(belt_entity, 2, (stack) => stack.name === name);

    const place_of_coal = find("coal")!;
    assert.is_true(math.abs(place_of_coal.remaining - 0.3) < 0.05);
    assert.equal("coal", place_of_coal.stack!.name);
    assert.is_nil(find("iron-plate"));
    assert.is_nil(find(constants.names.belt_placeholder));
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

  it("does not move a squirrel without a ride", () => {
    const record = sit(1, rider, belt_entity);
    belt.clear_belt_ride(record);
    assert.is_true(rider.teleport(BELT_POS));

    belt.advance_belt_ride(record, rider, 110);

    assert.same(BELT_POS, rider.position);
  });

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
      const record = sit(1, rider, belt_entity);
      belt.advance_active_belt_riders(105);
      assert.is_not_nil(record.belt_ride);

      change(record);
      belt.advance_active_belt_riders(110);

      assert.is_nil(record.belt_ride);
      assert.same({}, storage.squirrel_active_belt_riders);
      assert.equal(0, placeholder_count(belt_entity));
    });
  }

  // Saves of older versions hold such records, and a squirrel that flees keeps some fields too.
  for (const mode of ALL_MODES) {
    const rides_on = mode === "blocking";
    it(`${rides_on ? "goes on with" : "ends"} the ride of a squirrel in mode ${mode} with fields of all other modes`, () => {
      const target = target_ops.serialize_target(belt_entity, "belt")!;
      const record = record_with({
        squirrel_id: 1,
        surface_index: surface().index,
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
      belt.begin_belt_ride(record, rider, belt_entity, belt.free_place(belt_entity, 1));

      belt.advance_active_belt_riders(105);

      assert.equal(rides_on, record.belt_ride !== undefined);
      assert.equal(rides_on, storage.squirrel_active_belt_riders.has(1));
      assert.equal(mode, record.mode);
      assert.equal(3, record.feeder_nibbles_remaining);
      assert.equal(target, record.excursion_target);
    });
  }

  it("ends the ride when the belt is gone", () => {
    const record = sit(1, rider, belt_entity);
    belt_entity.destroy();

    belt.advance_belt_ride(record, rider, 110);

    assert.is_nil(record.belt_ride);
    assert.same({}, storage.squirrel_active_belt_riders);
  });

  it("blocks its place again on a new belt on the same tile", () => {
    const record = sit(1, rider, belt_entity);
    belt_entity.destroy();
    const new_belt = place_eastward("transport-belt", 0);

    belt.advance_belt_ride(record, rider, 110);

    assert.equal(new_belt, record.belt_ride!.belt.entity);
    assert.equal(1, placeholder_count(new_belt));
  });

  it("keeps its only place on a belt that is upgraded", () => {
    const record = sit(1, rider, belt_entity, 2);
    const place_before = clone(record.belt_ride!.position);
    const fast_belt = surface().create_entity({
      name: "fast-transport-belt",
      position: BELT_POS,
      direction: defines.direction.east,
      force: "player",
      fast_replace: true,
      spill: false,
    })!;
    assert.is_false(belt_entity.valid);

    belt.advance_belt_ride(record, rider, 110);

    assert.equal(1, placeholder_count(fast_belt));
    assert.equal(fast_belt, record.belt_ride!.belt.entity);
    assert.same(place_before, record.belt_ride!.position);
    belt.clear_belt_ride(record);
    assert.equal(0, placeholder_count(fast_belt));
  });

  it("gives each of two squirrels its own place, and frees only the place of the one that leaves", () => {
    const first = sit(1, rider, belt_entity);
    const second = sit(2, new_rider(), belt_entity);
    assert.equal(2, placeholder_count(belt_entity));
    assert.not_same(first.belt_ride!.position, second.belt_ride!.position);

    belt.clear_belt_ride(first);

    assert.equal(1, placeholder_count(belt_entity));
    const place_before = clone(second.belt_ride!.position);
    belt.advance_belt_ride(second, second.entity, 110);
    assert.same(place_before, second.belt_ride!.position);
    assert.equal(1, placeholder_count(belt_entity));
  });

  it("sits down on each line of a splitter", () => {
    belt_entity.destroy();
    const splitter = place_eastward("splitter", 0);
    for (const line_index of $range(1, 8)) {
      const record = sit(1, rider, splitter, line_index);
      assert.equal(line_index, record.belt_ride!.line_index);
      const place_before = clone(record.belt_ride!.position);
      belt.clear_belt_ride(record);
      assert.same(place_before, rider.position);
    }
  });

  it("waits on the line of its target when it gets no place, but not on a line in a tunnel", () => {
    const splitter = place_eastward("splitter", 0, 3);
    const rows: [ridden: LuaEntity, target_line: uint32, expected: uint32][] = [
      [splitter, 2, 2],
      [splitter, 8, 8],
      [belt_entity, 2, 2],
      [belt_entity, 4, 2],
    ];
    for (const [ridden, target_line, expected] of rows) {
      const record = sit(1, rider, ridden);
      record.target!.line_index = target_line;

      belt.begin_belt_ride(record, rider, ridden);

      assert.equal(expected, record.belt_ride!.line_index, `${ridden.name}, line ${target_line}`);
    }
  });

  /** A squirrel blocks its place at the end of a line only when the line leads to a belt where it can ride on. */
  function rides_on_from_end(belt_under_squirrel: LuaEntity, line_index: uint32): boolean {
    const record = record_with({ squirrel_id: 1, surface_index: surface().index, entity: rider, mode: "blocking" });
    const line = belt_under_squirrel.get_transport_line(line_index);
    belt.begin_belt_ride(record, rider, belt_under_squirrel, { line, remaining: 0.05 });
    const rides_on = record.belt_ride!.placeholder_id !== undefined;
    belt.clear_belt_ride(record);
    return rides_on;
  }

  it("rides on from the back of a splitter to its front, and hops off there when nothing follows", () => {
    belt_entity.destroy();
    const splitter = place_eastward("splitter", 0, 0.5);

    for (const line_index of $range(1, 8)) {
      assert.equal(line_index <= 4, rides_on_from_end(splitter, line_index), `line ${line_index}`);
    }
  });

  // The upper half of the splitter leads into the side of one belt, and the lower half into the side of another one.
  // Only one of them is a tunnel, so the squirrel must know which of the two belts its line leads to.
  const SIDEWAYS: ["north", "south"] = ["north", "south"];
  for (const [tunnel_half, tunnel_y] of pairs({ upper: 0, lower: 1 })) {
    for (const belt_direction of SIDEWAYS) {
      for (const tunnel_direction of SIDEWAYS) {
        const layout = `${tunnel_half} half, tunnel to the ${tunnel_direction}, belt to the ${belt_direction}`;
        it(`hops off a splitter only at the half that leads into a tunnel: ${layout}`, () => {
          belt_entity.destroy();
          const splitter = place_eastward("splitter", 0, 0.5);
          place("underground-belt", { x: 1, y: tunnel_y }, defines.direction[tunnel_direction], "input");
          place("transport-belt", { x: 1, y: 1 - tunnel_y }, defines.direction[belt_direction]);

          for (const line_index of $range(5, 8)) {
            const is_upper = line_index <= 6;
            const expected = is_upper !== (tunnel_half === "upper");
            assert.equal(expected, rides_on_from_end(splitter, line_index), `line ${line_index}`);
          }
        });
      }
    }
  }

  // A line of the other half is near, so the squirrel must know that its own line does not lead there.
  const HALVES_BESIDE_A_BELT: Record<string, () => void> = {
    "leads nowhere": () => {},
    "leads into a loader": () => {
      place("loader", { x: 1.5, y: 1 }, defines.direction.east, "input");
    },
  };
  for (const [name, place_next] of pairs(HALVES_BESIDE_A_BELT)) {
    it(`hops off a splitter at the half that ${name}, beside a belt`, () => {
      belt_entity.destroy();
      const splitter = place_eastward("splitter", 0, 0.5);
      place_eastward("transport-belt", 1);
      place_next();

      for (const line_index of $range(5, 8)) {
        assert.equal(line_index <= 6, rides_on_from_end(splitter, line_index), `line ${line_index}`);
      }
    });
  }

  it("rides on from the exit of a tunnel only when a belt follows, and never from the entrance", () => {
    belt_entity.destroy();
    const entrance = place("underground-belt", { x: 0, y: 0 }, defines.direction.east, "input");
    const exit = place("underground-belt", { x: 4, y: 0 }, defines.direction.east, "output");
    assert.equal(exit, entrance.underground_belt_neighbour);

    for (const line_index of $range(1, 2)) {
      assert.is_false(rides_on_from_end(entrance, line_index));
      assert.is_false(rides_on_from_end(exit, line_index));
    }
    place_eastward("transport-belt", 5);
    for (const line_index of $range(1, 2)) assert.is_true(rides_on_from_end(exit, line_index));
  });

  it("hops off at once when it sits down where the belt ends, or where robots come to mine it", () => {
    const line = belt_entity.get_transport_line(1);
    const record = sit(1, rider, belt_entity);
    record.action_due_tick = 500;
    belt.begin_belt_ride(record, rider, belt_entity, { line, remaining: 0.05 });
    assert.is_nil(record.belt_ride!.placeholder_id);
    belt.advance_belt_ride(record, rider, 110);
    assert.equal(110, record.action_due_tick);

    record.action_due_tick = 500;
    belt.begin_belt_ride(record, rider, belt_entity);
    belt.advance_belt_ride(record, rider, 120);
    assert.equal(500, record.action_due_tick);

    belt_entity.order_deconstruction("player");
    belt.advance_belt_ride(record, rider, 130);
    assert.equal(130, record.action_due_tick);
  });

  it("ends a ride without a place, too, when the belt is gone", () => {
    const record = sit(1, rider, belt_entity);
    belt.begin_belt_ride(record, rider, belt_entity);
    belt_entity.destroy();

    belt.advance_belt_ride(record, rider, 110);

    assert.is_nil(record.belt_ride);
  });

  it("ends the rides of an old save, also on a belt that is gone", () => {
    const record = sit(1, rider, belt_entity);
    belt.clear_belt_ride(record);
    record.belt_ride = old_ride(belt_entity);
    const gone = sit(2, new_rider(), belt_entity);
    belt.clear_belt_ride(gone);
    const gone_belt = place_eastward("transport-belt", 0, 2);
    gone.belt_ride = old_ride(gone_belt);
    gone_belt.destroy();
    storage.squirrel_active_belt_riders.set(1, true);
    storage.squirrel_active_belt_riders.set(2, true);

    squirrel_migrations.end_old_belt_rides();

    assert.is_nil(record.belt_ride);
    assert.is_nil(gone.belt_ride);
    assert.same({}, storage.squirrel_active_belt_riders);
    assert.equal("blocking", record.mode);
  });

  it("prunes active-rider entries that no longer have a record", () => {
    storage.squirrel_active_belt_riders.set(999, true);

    belt.advance_active_belt_riders(200);

    assert.is_nil(storage.squirrel_active_belt_riders.get(999));
  });

  it("keeps the item, the count, and the line of the target on the next belt", () => {
    const next_belt = place_eastward("transport-belt", 1);
    const record = sit(1, rider, belt_entity, 2);
    record.target = target_ops.serialize_target(belt_entity, "belt", "iron-plate", 3)!;
    record.target.line_index = 2;

    ride_to_end(record, () => {
      const target = record.target!;
      assert.equal(next_belt, target.entity);
      assert.equal("iron-plate", target.item_name);
      assert.equal(3, target.count);
      assert.equal(2, target.line_index);
      assert.equal("belt", record.belt_ride!.belt.target_type);
    });
  });

  const PLACE_NEXT: Record<string, () => void> = {
    "leads nowhere": () => {},
    "leads into a loader": () => {
      place("loader", { x: 1.5, y: 0 }, defines.direction.east, "input");
    },
    "leads into a tunnel": () => {
      place("underground-belt", { x: 1, y: 0 }, defines.direction.east, "input");
      place("underground-belt", { x: 4, y: 0 }, defines.direction.east, "output");
    },
  };
  for (const [name, place_next] of pairs(PLACE_NEXT)) {
    it(`frees its place and ends its visit at the end of a belt that ${name}`, () => {
      place_next();
      const record = sit(1, rider, belt_entity);
      record.action_due_tick = game.tick + 1000;

      ride_to_end(record, () => {
        assert.equal(game.tick, record.action_due_tick);
        assert.equal(belt_entity, record.belt_ride!.belt.entity);
        assert.equal(0, placeholder_count(belt_entity));
        assert.is_true(record.belt_ride!.remaining < constants.squirrel_belt_ride_edge_distance);
      });
    });
  }
});

// The squirrel rides in the real game loop, and the tests look at it in every tick.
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
  const WEST = defines.direction.west;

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
    const squirrel_id = squirrels_debug.debug_spawn_squirrel(surface().index, start, game.tick)!;
    const record = storage.squirrels.get(squirrel_id)!;
    const changeable: { intent?: SquirrelIntent | undefined } = record;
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
    "straight belts to the west": [
      { x: 3, y: 0, direction: WEST },
      { x: 2, y: 0, direction: WEST },
      { x: 1, y: 0, direction: WEST },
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
      it(`moves smoothly over ${name} on the ${lane} lane`, () => {
        const [record, belts] = start_ride(course, line_index);

        watch_ride(record, belts[belts.length - 1], (moved, belt_under_squirrel) => {
          const speed = belt_under_squirrel.prototype.belt_speed!;
          assert.is_true(moved <= speed + ROUNDING, `moved ${moved} tiles in one tick`);
          assert.equal(belt_under_squirrel.direction / 16, record.entity.orientation);
          const distance = position_math.distance(record.entity.position, record.belt_ride!.position);
          assert.is_true(distance < 0.11, `${distance} tiles away from its place`);
        });
      });
    }
  }

  const COURSES_WITHOUT_JUMP: Record<string, { line_index: uint32; has_two_ends?: true; course: CourseBelt[] }> = {
    "through a splitter": {
      line_index: 1,
      has_two_ends: true,
      course: [
        { x: 0, y: 0, direction: EAST },
        { x: 1, y: 0.5, direction: EAST, name: "splitter" },
        { x: 2, y: 1, direction: EAST },
        { x: 2, y: 0, direction: EAST },
      ],
    },
    "through a splitter to the only half that leads on": {
      line_index: 1,
      course: [
        { x: 0, y: 0, direction: EAST },
        { x: 1, y: 0.5, direction: EAST, name: "splitter" },
        { x: 2, y: 1, direction: EAST },
      ],
    },
    "into the side of another belt": {
      line_index: 2,
      course: [
        { x: 0, y: 0, direction: EAST },
        { x: 1, y: -1, direction: SOUTH },
        { x: 1, y: 0, direction: SOUTH },
        { x: 1, y: 1, direction: SOUTH },
      ],
    },
  };
  for (const [name, { line_index, has_two_ends, course }] of pairs(COURSES_WITHOUT_JUMP)) {
    it(`moves without a jump ${name}`, () => {
      const [record, belts] = start_ride(course, line_index);
      const last_belt = has_two_ends ? undefined : belts[belts.length - 1];

      watch_ride(record, last_belt, (moved, belt_under_squirrel) => {
        // Between two steps of the ride, the game also carries the squirrel along with the belt.
        const speed = belt_under_squirrel.prototype.belt_speed!;
        const limit = speed * (constants.squirrel_belt_ride_catch_up + 1) + ROUNDING;
        assert.is_true(moved <= limit, `moved ${moved} tiles in one tick`);
      });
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
      assert.equal(belts[0], record.belt_ride!.belt.entity);

      after_ticks(30, () => {
        assert.same(stop, record.entity.position);
        behavior.circuit_enable_disable = false;

        watch_ride(record, belts[2], (moved) => {
          const speed = stopped_belt.prototype.belt_speed!;
          assert.is_true(moved <= speed + ROUNDING, `moved ${moved} tiles in one tick`);
        });
      });
    });
  });
});
