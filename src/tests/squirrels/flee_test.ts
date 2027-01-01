// Behavioral tests for scripts/squirrels/flee.ts. A real squirrel chooses its way on the real surface: how long the fear
// lasts, where the squirrel runs, and when it makes no progress.

import type { Command, LuaEntity, LuaPlayer, LuaSurface, MapPosition, uint32 } from "factorio:runtime";
import * as excursion from "../../scripts/squirrels/excursion";
import * as constants from "../../scripts/constants";
import * as regions from "../../scripts/regions/module";
import * as belt_ops from "../../scripts/squirrels/belt";
import * as flee from "../../scripts/squirrels/flee";
import * as squirrels_debug from "../../scripts/squirrels/debug";
import * as squirrels from "../../scripts/squirrels/module";
import type { SquirrelSnapshot } from "../../scripts/squirrels/view";
import * as target_ops from "../../scripts/squirrels/target";
import type { SquirrelMode, SquirrelRecord } from "../../scripts/storage";
import * as scene from "../scene";
import { record_with } from "./records";

// The squirrel stands in the middle of a tile. The tests give all other places in tiles from there.
const START = { x: 5200.5, y: 5200.5 };
const surface = scene.surface;

let squirrel: LuaEntity;

function player(): LuaPlayer {
  return game.players[1]!;
}

function at(dx: number, dy: number): MapPosition {
  return { x: START.x + dx, y: START.y + dy };
}

function build_wall(dx: number, dy: number): void {
  surface().create_entity({ name: "stone-wall", position: at(dx, dy), force: "player" });
}

/** Fills the field with walls and leaves only the given tiles free. */
function wall_in(free_tiles: [dx: number, dy: number][]): void {
  const free = new LuaSet<string>();
  free.add("0:0");
  for (const [dx, dy] of free_tiles) free.add(`${dx}:${dy}`);

  for (const dx of $range(-6, 6)) {
    for (const dy of $range(-6, 6)) {
      if (!free.has(`${dx}:${dy}`)) build_wall(dx, dy);
    }
  }
}

function set_up(): void {
  scene.set_up(START);
  squirrel = surface().create_entity({ name: constants.names.squirrel, position: START, force: "neutral" })!;
  assert.is_not_nil(squirrel);
}

function new_record(home?: MapPosition): SquirrelRecord {
  return record_with({
    squirrel_id: 10,
    entity: squirrel,
    surface_index: surface().index,
    home_position: home ?? at(0, 0),
    mode: "idle",
  });
}

/** The tests give the record another mode, as `modes.begin` does. The other fields of the old mode stay. */
function change_mode(record: SquirrelRecord, mode: SquirrelMode): void {
  const changeable: { mode: SquirrelMode } = record;
  changeable.mode = mode;
}

function assert_position(expected: MapPosition, actual: MapPosition | undefined): void {
  assert.is_not_nil(actual);
  assert.is_true(
    math.abs(expected.x - actual!.x) < 0.01 && math.abs(expected.y - actual!.y) < 0.01,
    string.format(
      "expected %.2f, %.2f but got %.2f, %.2f",
      expected.x - START.x,
      expected.y - START.y,
      actual!.x - START.x,
      actual!.y - START.y,
    ),
  );
}

/** The fields of the command of the squirrel, whatever its type is. */
function squirrel_command(): Partial<Extract<Command, { type: defines.command.go_to_location }>> {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the tests check the type, and other fields are nil
  return squirrel.commandable!.command as never;
}

function assert_walks_to(expected: MapPosition): void {
  const command = squirrel_command();
  assert.equal(defines.command.go_to_location, command.type);
  assert_position(expected, command.destination);
}

function assert_stopped(): void {
  assert.equal(defines.command.stop, squirrel_command().type);
}

function assert_shows_loot(record: SquirrelRecord, entity: LuaEntity): void {
  assert.is_not_nil(record.render_id);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the picture belongs to an entity
  const target = record.render_id!.target as { entity: LuaEntity };
  assert.equal(entity, target.entity);
}

/** In remote view, position is the place on the map, and physical_position is the engineer. */
function engineer(valid = true): LuaPlayer {
  const stand_in = { valid, index: 3, position: at(50, 50), physical_position: at(-2, 1) };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the tested code reads only these fields
  return stand_in as unknown as LuaPlayer;
}

describe("squirrels.flee fear", () => {
  before_each(set_up);
  after_each(scene.tear_down);

  it("lasts 30 seconds and then leaves no trace", () => {
    const record = new_record();

    assert.equal(2800, flee.set_squirrel_fear(record, engineer(), 1000));
    assert_position(at(-2, 1), flee.current_fear_position(record, 2799));

    record.flight_goal_position = at(32, 0);
    assert.is_nil(flee.current_fear_position(record, 2800));
    assert.is_nil(record.feared_player_index);
    assert.is_nil(record.fear_until_tick);
    assert.is_nil(record.fear_position);
    assert.is_nil(record.flight_goal_position);
  });

  it("is over when nobody looked at the squirrel in the moment it ended", () => {
    const record = new_record();
    flee.set_squirrel_fear(record, engineer(), 1000);

    assert.is_nil(flee.current_fear_position(record, 2900));
  });

  it("starts the 30 seconds again when the engineer scares the squirrel again", () => {
    const record = new_record();
    flee.set_squirrel_fear(record, engineer(), 1000);

    assert.equal(4500, flee.set_squirrel_fear(record, engineer(), 2700));
    assert_position(at(-2, 1), flee.current_fear_position(record, 4499));
  });

  it("follows the engineer and remembers the last place it saw", () => {
    const position_before = player().position;
    const record = new_record();
    flee.set_squirrel_fear(record, engineer(), 1000);

    player().teleport(at(20, 6), surface());
    record.feared_player_index = player().index;
    const seen = flee.current_fear_position(record, 1100);
    player().teleport(position_before, surface());

    assert_position(at(20, 6), seen);

    // This player does not exist.
    record.feared_player_index = 99;
    assert_position(at(20, 6), flee.current_fear_position(record, 1200));
  });

  it("needs an engineer who exists", () => {
    const record = new_record();
    const gone = engineer(false);

    assert.is_nil(flee.set_squirrel_fear(record, undefined, 1000));
    assert.is_nil(flee.set_squirrel_fear(record, gone, 1000));
    assert.is_nil(flee.set_squirrel_fear(undefined, engineer(), 1000));
    assert.is_nil(record.fear_until_tick);
    assert.is_nil(flee.current_fear_position(record, 1000));
    assert.is_nil(flee.current_fear_position(undefined, 1000));
  });
});

function indexed_record(): SquirrelRecord {
  const record = new_record();
  record.entity = squirrel;
  record.entity_unit_number = squirrel.unit_number;
  return record;
}

describe("squirrels.flee reaction to the player", () => {
  const TICK = 1000;

  before_each(set_up);
  after_each(scene.tear_down);

  it("scares the squirrel, which flees at once", () => {
    const record = indexed_record();

    flee.scare(record, squirrel, player(), TICK);

    assert.equal("flee", record.mode);
    assert.equal(player().index, record.feared_player_index);
    assert.equal(TICK + constants.squirrel_fear_duration, record.fear_until_tick);
  });

  it("flees only while the squirrel is afraid", () => {
    const record = indexed_record();
    assert.is_false(flee.flee_if_afraid(record, squirrel, TICK));
    assert.equal("idle", record.mode);

    flee.set_squirrel_fear(record, player(), TICK);
    assert.is_true(flee.flee_if_afraid(record, squirrel, TICK));
    assert.equal("flee", record.mode);

    change_mode(record, "idle");
    assert.is_false(flee.flee_if_afraid(record, squirrel, TICK + constants.squirrel_fear_duration));
    assert.equal("idle", record.mode);
  });

  it("knows for a while which player scared the squirrel", () => {
    const record = indexed_record();
    const scarer = player();
    assert.is_false(flee.was_just_scared_by(record, scarer, TICK));

    flee.set_squirrel_fear(record, scarer, TICK);

    const last_tick = TICK + constants.squirrel_step_reaction_cooldown - 1;
    assert.is_true(flee.was_just_scared_by(record, scarer, last_tick));
    assert.is_false(flee.was_just_scared_by(record, scarer, last_tick + 1));

    // Now another player scared the squirrel.
    record.feared_player_index = scarer.index + 1;
    assert.is_false(flee.was_just_scared_by(record, scarer, last_tick));
  });
});

describe("squirrels.flee flight", () => {
  before_each(set_up);
  after_each(scene.tear_down);

  it("runs toward home, one step at a time", () => {
    const record = new_record(at(20, 0));
    record.carrying = { name: "iron-plate", count: 1 };
    flee.start_flee(record, squirrel, 1000, at(-3, 0));

    assert_position(at(32, 0), record.flight_goal_position);
    assert_position(at(4, 0), record.destination);
    assert_walks_to(at(4, 0));
    assert_shows_loot(record, squirrel);
  });

  it("runs straight away from the engineer when it is at home", () => {
    const record = new_record();
    flee.start_flee(record, squirrel, 1000, at(-3, -4));

    assert_position(at(19.2, 25.6), record.flight_goal_position);
    assert_position(at(2, 3), record.destination);
  });

  it("picks a direction from its number and step when the engineer stands on it at home", () => {
    const record = new_record();
    record.roam_step = 4;
    flee.start_flee(record, squirrel, 1000, at(0, 0));

    // 10 * 67 + 5 * 31 = 825, which is 105 degrees.
    assert_position(at(-8.28, 30.91), record.flight_goal_position);
  });

  it("runs past an engineer who blocks the way home, and gets no closer", () => {
    const record = new_record(at(20, 0));
    flee.start_flee(record, squirrel, 1000, at(2, -1));

    // Two tiles straight ahead are nearer to home, but not farther from the engineer.
    assert_position(at(3, 2), record.destination);
  });

  it("dodges to its right when the engineer stands exactly in its way", () => {
    const record = new_record(at(20, 0));
    flee.start_flee(record, squirrel, 1000, at(2, 0));

    // The tile at 3, -2 is just as good.
    assert_position(at(3, 2), record.destination);
  });

  it("runs straight away when the engineer stands between it and its home", () => {
    for (const distance of [5, 10, 16, 18, 40]) {
      const record = new_record(at(20, 0));
      flee.start_flee(record, squirrel, 1000, at(distance, 0));

      assert_position(at(-32, 0), record.flight_goal_position);
      assert_position(at(-3, 0), record.destination);
      assert_walks_to(at(-3, 0));
    }
  });

  it("keeps running away from an engineer who stays between it and its home", () => {
    const record = new_record(at(20, 0));
    for (const [step, place] of ipairs([at(-3, 0), at(-6, 0)])) {
      flee.start_flee(record, squirrel, 1000 + step * 8, at(10, 0));
      assert_position(place, record.destination);
      squirrel.teleport(record.destination!);
    }
  });

  it("rests when its goal is less than one step away and the next step leads to the engineer", () => {
    const record = new_record();
    record.flight_goal_position = at(3, 0);
    flee.start_flee(record, squirrel, 1000, at(20, 0));
    assert.is_nil(record.destination);
    assert_stopped();
    assert_position(at(3, 0), record.flight_goal_position);

    record.flight_goal_position = at(4, 0);
    flee.start_flee(record, squirrel, 1008, at(20, 0));
    assert_position(at(-3, 0), record.destination);
  });

  it("runs straight away when the way home ends less than 16 tiles from the engineer", () => {
    const record = new_record(at(20, 0));
    flee.start_flee(record, squirrel, 1000, at(32, 16));
    assert_position(at(32, 0), record.flight_goal_position);

    record.flight_goal_position = undefined;
    flee.start_flee(record, squirrel, 1000, at(24, 10));
    assert_position(at(-29.54, -12.31), record.flight_goal_position);
  });

  it("keeps its goal until the engineer comes closer than 16 tiles to it", () => {
    const record = new_record();
    flee.start_flee(record, squirrel, 1000, at(-3, 0));
    assert_position(at(32, 0), record.flight_goal_position);

    flee.start_flee(record, squirrel, 1008, at(32, 16));
    assert_position(at(32, 0), record.flight_goal_position);

    flee.start_flee(record, squirrel, 1016, at(0, -3));
    assert_position(at(32, 0), record.flight_goal_position);

    // A step toward the old goal would still get away from the engineer here.
    flee.start_flee(record, squirrel, 1024, at(20, 6));
    assert_position(at(-30.65, -9.2), record.flight_goal_position);
  });

  it("takes a side way when walls block the straight one", () => {
    // Each free tile is in reach of only one of the directions that the squirrel tries.
    // The engineer stands on the other side, so that each tile is farther away from him.
    const tiles: [dx: number, dy: number][] = [
      [5, 3],
      [4, 4],
      [3, 5],
      [-1, 4],
    ];
    for (const [dx, dy] of tiles) {
      for (const side of [1, -1]) {
        set_up();
        wall_in([[dx, dy * side]]);

        const record = new_record(at(20, 0));
        flee.start_flee(record, squirrel, 1000, at(0, -5 * side));
        assert_position(at(dx, dy * side), record.destination);
      }
    }
  });

  it("takes the free tile that is nearest to its goal", () => {
    wall_in([
      [2, 3],
      [5, -3],
      [3, -5],
    ]);
    const record = new_record(at(20, 0));
    flee.start_flee(record, squirrel, 1000, at(-5, 0));

    assert_position(at(5, -3), record.destination);
  });

  it("stands still when no way is free", () => {
    wall_in([]);
    const record = new_record(at(20, 0));
    record.carrying = { name: "iron-plate", count: 1 };
    flee.start_flee(record, squirrel, 1000, at(-3, 0));

    assert.is_nil(record.destination);
    assert_stopped();
    assert_shows_loot(record, squirrel);
    assert.equal("flee", record.mode);
  });

  it("does not take a step shorter than 0.9 tiles", () => {
    wall_in([[1, 1]]);
    const record = new_record(at(20, 20));

    // The free tile is 1.06 tiles away, then 0.78 tiles.
    squirrel.teleport(at(0.25, 0.25));
    flee.start_flee(record, squirrel, 1000, at(-3, -3));
    assert_position(at(1, 1), record.destination);

    squirrel.teleport(at(0.45, 0.45));
    flee.start_flee(record, squirrel, 1008, at(-3, -3));
    assert.is_nil(record.destination);
  });

  it("stands still when it has reached its goal", () => {
    const record = new_record();
    record.flight_goal_position = at(0, 0);
    flee.start_flee(record, squirrel, 1000, at(-20, 0));

    assert.is_nil(record.destination);
    assert_stopped();
  });

  it("drops what it was doing", () => {
    const record = new_record(at(20, 0));
    const belt = surface().create_entity({ name: "transport-belt", position: START, force: "player" })!;
    const target = target_ops.serialize_target(belt, "belt", "iron-plate", 1);
    record.roam_step = 4;
    record.intent = "steal";
    record.target = target;
    excursion.set_excursion_focus(record, target, "steal");
    belt_ops.begin_belt_ride(record, belt);
    record.feeder_nibbles_remaining = 2;
    record.blocking_until_tick = 5000;
    flee.start_flee(record, squirrel, 1000, at(-3, 0));

    assert.equal("flee", record.mode);
    assert.equal(5, record.roam_step);
    assert.is_nil(record.intent);
    assert.is_nil(record.target);
    assert.is_nil(record.feeder_nibbles_remaining);
    assert.is_nil(record.blocking_until_tick);
    assert.is_nil(record.belt_ride);
    assert.is_nil(record.excursion_target);
    assert.is_nil(record.excursion_intent);
  });

  it("plans the next step after 8 ticks, or earlier when the fear ends", () => {
    const record = new_record(at(20, 0));
    flee.start_flee(record, squirrel, 1000, at(-3, 0));
    assert.equal(1008, record.action_due_tick);
    assert.equal(1008, record.next_decision_tick);

    record.fear_until_tick = 1500;
    flee.start_flee(record, squirrel, 1008, at(-3, 0));
    assert.equal(1016, record.action_due_tick);

    record.fear_until_tick = 1019;
    flee.start_flee(record, squirrel, 1016, at(-3, 0));
    assert.equal(1019, record.action_due_tick);
    assert.equal(1019, record.next_decision_tick);
  });

  it("flees with the entity that replaces a squirrel of another variant", () => {
    squirrel.destroy();
    const sitting = surface().create_entity({
      name: constants.names.squirrel_sitting,
      position: START,
      force: "neutral",
    })!;
    const record = new_record(at(20, 0));
    record.entity = sitting;
    record.carrying = { name: "iron-plate", count: 1 };
    flee.start_flee(record, sitting, 1000, at(-3, 0));

    assert.is_false(sitting.valid);
    squirrel = record.entity;
    assert.equal(constants.names.squirrel, squirrel.name);
    assert_position(at(4, 0), record.destination);
    assert_walks_to(at(4, 0));
    assert_shows_loot(record, squirrel);
  });
});

function build_walls(left: number, right: number, top: number, bottom: number): void {
  for (const dx of $range(left, right)) {
    for (const dy of $range(top, bottom)) build_wall(dx, dy);
  }
}

describe("squirrels.flee end of the flight", () => {
  before_each(set_up);
  after_each(scene.tear_down);

  let tick: uint32;

  /** Lets the squirrel run 1.5 tiles toward each destination, as far as it gets in 8 ticks. */
  function run(record: SquirrelRecord, engineer_position: MapPosition, ticks: uint32): void {
    for (const _ of $range(1, ticks / 8)) {
      tick += 8;
      flee.start_flee(record, squirrel, tick, engineer_position);
      if (record.destination) {
        const from = squirrel.position;
        const to = record.destination;
        const share = math.min(1, 1.5 / math.sqrt((to.x - from.x) ** 2 + (to.y - from.y) ** 2));
        squirrel.teleport({ x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share });
      }
    }
  }

  function assert_rests(record: SquirrelRecord, engineer_position: MapPosition): void {
    const place = squirrel.position;
    for (const _ of $range(1, 30)) {
      run(record, engineer_position, 8);
      assert.is_nil(record.destination);
      assert_position(place, squirrel.position);
    }
  }

  before_each(() => {
    tick = 1000;
  });

  it("rests at its goal until the engineer comes closer than 16 tiles to it", () => {
    for (const place of [at(-4, 0), at(-4, 0.3), at(-4.2, 0.4), at(-3.5, 1)]) {
      squirrel.teleport(place);
      const record = new_record();
      record.flight_goal_position = at(2, 0);
      run(record, at(-20, 0), 80);
      assert_rests(record, at(-20, 0));
      assert_rests(record, at(-14, 0));

      run(record, at(-13.9, 0), 8);
      assert.is_not_nil(record.destination);
    }
  });

  it("rests in front of an obstacle that blocks its goal", () => {
    build_walls(2, 8, -4, 4);
    squirrel.teleport(at(-4, 0.3));
    const record = new_record();
    record.flight_goal_position = at(6, 0);
    run(record, at(-20, 0), 320);

    assert.is_true(squirrel.position.x < at(2, 0).x);
    assert_rests(record, at(-20, 0));
  });

  it("rests in front of an obstacle near the engineer, until the engineer comes closer", () => {
    build_walls(2, 8, -8, 8);
    squirrel.teleport(at(0, 0.3));
    const record = new_record(at(20, 0));
    run(record, at(-12, 0), 320);
    assert.is_true(squirrel.position.x < at(2, 0).x);
    assert_rests(record, at(-12, 0));
    assert_rests(record, at(-13, 0));

    run(record, at(-11, 0), 8);
    assert.is_not_nil(record.destination);
  });

  it("has almost 3 seconds for each detour that brings it no nearer to its goal", () => {
    const record = new_record(at(20, 0));
    for (const place of [at(0, 0), at(2, 0)]) {
      squirrel.teleport(place);
      run(record, at(-20, 0), 8);

      for (const _ of $range(1, 22)) {
        squirrel.teleport({ x: place.x - 1, y: place.y + 3 });
        run(record, at(-20, 0), 8);
        assert.is_not_nil(record.destination);
      }
    }
  });
});

describe("squirrels.flee flight in an old save", () => {
  before_each(set_up);
  after_each(scene.tear_down);

  // What src/migrations/2026-12-28-rename-flee-goals.ts calls, because a test cannot run a migration.
  it("keeps its goal under the new names", () => {
    const resting = new_record();
    const fields: Record<string, unknown> = {
      flee_goal_position: at(32, 0),
      flee_goal_min_distance_squared: 9,
      flee_nearest_goal_distance: 12,
      flee_nearest_goal_tick: 100,
    };
    for (const [name, value] of pairs(new_record())) fields[name] = value;
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- it has the fields of a record too
    const fleeing = fields as unknown as SquirrelRecord;
    storage.squirrels.set(10, fleeing);
    storage.squirrels.set(11, resting);

    flee.rename_flee_goals();

    const expected = new_record();
    expected.flight_goal_position = at(32, 0);
    expected.flight_goal_min_distance_squared = 9;
    expected.flight_nearest_goal_distance = 12;
    expected.flight_nearest_goal_tick = 100;
    assert.same(expected, fleeing);
    assert.same(new_record(), resting);
  });
});

function fleeing_record(): SquirrelRecord {
  const record = new_record(at(20, 0));
  flee.start_flee(record, squirrel, 1000, at(-3, 0));
  return record;
}

describe("squirrels.flee flight without progress", () => {
  before_each(set_up);
  after_each(scene.tear_down);

  it("needs a new step after 8 ticks without progress", () => {
    const record = fleeing_record();

    assert.is_false(flee.makes_no_progress(record, squirrel, 1007));
    assert.is_true(flee.makes_no_progress(record, squirrel, 1008));
    assert.is_true(flee.makes_no_progress(record, squirrel, 1020));
  });

  it("counts a move of less than 0.2 tiles as no progress", () => {
    const record = fleeing_record();
    squirrel.teleport(at(0.19, 0));

    assert.is_true(flee.makes_no_progress(record, squirrel, 1008));
  });

  it("gets another 8 ticks after each move of 0.2 tiles", () => {
    const record = fleeing_record();

    squirrel.teleport(at(0.21, 0));
    assert.is_false(flee.makes_no_progress(record, squirrel, 1008));
    assert.is_false(flee.makes_no_progress(record, squirrel, 1015));

    squirrel.teleport(at(0.42, 0));
    assert.is_false(flee.makes_no_progress(record, squirrel, 1016));
    assert.is_false(flee.makes_no_progress(record, squirrel, 1023));
    assert.is_true(flee.makes_no_progress(record, squirrel, 1024));
  });

  it("starts to measure when a fleeing squirrel has no last place", () => {
    const record = new_record();
    change_mode(record, "flee");

    assert.is_false(flee.makes_no_progress(record, squirrel, 1000));
    assert.is_false(flee.makes_no_progress(record, squirrel, 1007));
    assert.is_true(flee.makes_no_progress(record, squirrel, 1008));
  });

  it("counts only for a squirrel that flees and still exists", () => {
    const record = fleeing_record();
    const other_modes: SquirrelMode[] = ["approach", "roam"];
    for (const mode of other_modes) {
      change_mode(record, mode);
      assert.is_false(flee.makes_no_progress(record, squirrel, 2000));
    }

    change_mode(record, "flee");
    assert.is_false(flee.makes_no_progress(undefined, squirrel, 2000));
    assert.is_false(flee.makes_no_progress(record, undefined, 2000));
    squirrel.destroy();
    assert.is_false(flee.makes_no_progress(record, squirrel, 2000));
  });
});

/** The values of the region that a loss of trust would change. */
interface Report {
  rough_handling_penalty: number;
  squirrel_trust: number;
  squirrel_unrest: number;
}

function debug_spawn_squirrel(dx: number, dy: number): uint32 {
  const { x, y } = at(dx, dy);
  return remote.call(constants.mod_name, "debug_spawn_squirrel", surface().index, x, y)!;
}

function get_snapshot(squirrel_id: uint32): SquirrelSnapshot {
  const snapshot = remote.call(constants.mod_name, "debug_get_squirrel_snapshot", squirrel_id);
  assert.is_table(snapshot);
  return snapshot!;
}

function step_at({ x, y }: MapPosition): unknown {
  return remote.call(constants.mod_name, "debug_handle_player_step", player().index, x, y);
}

function advance_runtime(ticks: uint32): void {
  remote.call(constants.mod_name, "debug_advance_squirrel_runtime", ticks);
}

function recompute(): Report {
  const { x, y } = at(6, 2);
  return remote.call(constants.mod_name, "force_recompute_at_position", surface().index, x, y)!;
}

describe("squirrels.flee after a step or rough handling", () => {
  before_each(() => {
    scene.set_up(START);
    player().teleport({ x: 0, y: 0 }, surface());
  });

  after_each(() => {
    player().teleport({ x: 0, y: 0 }, surface());
    scene.tear_down();
  });

  it("makes a squirrel flee from the debug command for a step, without an incident or a loss of trust", () => {
    scene.spawn_forest(18, START);
    const squirrel_id = debug_spawn_squirrel(6, 2);
    const before = recompute();
    const snapshot_before = get_snapshot(squirrel_id);

    assert.is_number(squirrel_id);

    const result = step_at(snapshot_before.position);
    const snapshot_after = get_snapshot(squirrel_id);
    const incidents: unknown = remote.call(constants.mod_name, "debug_get_squirrel_incidents", surface().index);
    const after = recompute();

    assert.is_nil(result);
    assert.same({}, incidents);
    assert.equal("flee", snapshot_after.mode);
    assert.equal(player().index, snapshot_after.feared_player_index);
    assert.is_not_nil(snapshot_after.destination);
    assert.is_true(snapshot_after.destination!.x > snapshot_before.position.x);
    assert.equal(before.rough_handling_penalty, after.rough_handling_penalty);
    assert.equal(before.squirrel_trust, after.squirrel_trust);
    assert.equal(before.squirrel_unrest, after.squirrel_unrest);
  });

  it("lets a squirrel that sits on a belt stand up and flee from a step", () => {
    const squirrel_id = debug_spawn_squirrel(0, 0);
    surface().create_entity({ name: "transport-belt", position: START, force: player().force });
    remote.call(constants.mod_name, "debug_force_belt_sit", surface().index, squirrel_id, START.x, START.y);
    const sitting = squirrels.entity_for_squirrel_id(squirrel_id)!;
    assert.is_not_nil(sitting);
    assert.equal(constants.names.squirrel_sitting, sitting.name);

    step_at(sitting.position);

    const snapshot = squirrels_debug.snapshot(squirrel_id);
    assert.is_not_nil(snapshot);
    assert.is_false(sitting.valid);
    assert.equal(constants.names.squirrel, snapshot!.entity_name);
    assert.equal("flee", snapshot!.mode);
  });

  it("repaths fleeing squirrels away from the player for thirty seconds after rough handling", () => {
    scene.spawn_forest(18, START);
    player().teleport(START, surface());
    const squirrel_id = debug_spawn_squirrel(6, 0);
    const squirrel_entity = squirrels.entity_for_squirrel_id(squirrel_id)!;
    const initial = get_snapshot(squirrel_id);

    assert.is_not_nil(squirrel_entity);
    const character = player().character;
    assert.is_true(squirrel_entity.damage(1, player().force, undefined, character, character) > 0);

    const fleeing = get_snapshot(squirrel_id);

    assert.equal("flee", fleeing.mode);
    assert.equal(constants.names.squirrel, fleeing.entity_name);
    assert.equal(player().index, fleeing.feared_player_index);
    if (fleeing.destination) assert.is_true(fleeing.destination.x > initial.position.x);

    advance_runtime(constants.squirrel_flee_repath_interval);
    player().teleport({ x: START.x + 24, y: START.y }, surface());
    advance_runtime(constants.squirrel_flee_repath_interval);

    const redirected = get_snapshot(squirrel_id);
    const player_position = player().position;

    assert.equal("flee", redirected.mode);
    assert.equal(player_position.x, redirected.fear_position!.x);
    assert.equal(player_position.y, redirected.fear_position!.y);

    advance_runtime(constants.squirrel_fear_duration - constants.squirrel_flee_repath_interval * 2 - 30);

    const almost_expired = get_snapshot(squirrel_id);

    assert.equal("flee", almost_expired.mode);
    assert.equal(fleeing.fear_until_tick, almost_expired.fear_until_tick);
  });

  describe("when the player hurts the squirrel and then leaves the surface", () => {
    let other_surface: LuaSurface;
    let squirrel_id: uint32;
    let record: SquirrelRecord;

    // Only a relocated squirrel stays in the game when no player is near.
    before_each(() => {
      player().teleport({ x: START.x - 12, y: START.y }, surface());
      squirrel_id = squirrels_debug.debug_spawn_squirrel(surface().index, START, game.tick)!;
      record = storage.squirrels.get(squirrel_id)!;
      const coord = regions.position_to_region_coord(START);
      assert.is_table(squirrels.relocate_squirrel(squirrel_id, coord.x + 1, coord.y, game.tick));
      // The other region is outside of the place.
      scene.track_entity(record.entity);
      other_surface = game.create_surface("squirrel-test-other", { width: 64, height: 64 });
    });

    after_each(() => {
      player().teleport(START, surface());
      game.delete_surface(other_surface);
    });

    /**
     * Runs until the last tick of the fear, and then one tick more. Returns the tick after that.
     * The fear must not end in a tick that updates all squirrels: a squirrel near its stash would start its retreat and
     * bring the loot there in the same tick. So the player hurts it one tick after such an update.
     */
    function hurt_and_leave_until_calm(): uint32 {
      const last_seen = player().physical_position;
      const interval = constants.squirrel_update_interval;
      const hurt_tick = game.tick - (game.tick % interval) + interval + 1;
      squirrels.on_hurt(record.entity, hurt_tick, player());
      assert.is_true(player().teleport({ x: 0, y: 0 }, other_surface));

      squirrels_debug.debug_advance_runtime(constants.squirrel_fear_duration - 1, hurt_tick);
      assert.equal("flee", record.mode);
      assert.same(last_seen, record.fear_position);

      squirrels_debug.debug_advance_runtime(1, hurt_tick + constants.squirrel_fear_duration - 1);
      return hurt_tick + constants.squirrel_fear_duration;
    }

    it("lets the squirrel flee from the place where it last saw the player, and then roam", () => {
      hurt_and_leave_until_calm();

      assert.equal("roam", record.mode);
      assert.is_nil(record.fear_position);
    });

    it("lets the squirrel flee from that place with its loot, and then bring it to its stash", () => {
      record.carrying = { name: "iron-plate", count: 4 };
      const calm_tick = hurt_and_leave_until_calm();

      assert.equal("retreat", record.mode);
      const stash_entity = scene.track_entity(record.target!.entity);

      squirrels_debug.debug_advance_runtime(constants.squirrel_update_interval, calm_tick);
      assert.is_nil(record.carrying);
      assert.equal(4, stash_entity.get_inventory(defines.inventory.chest)!.get_item_count("iron-plate"));
    });
  });
});
