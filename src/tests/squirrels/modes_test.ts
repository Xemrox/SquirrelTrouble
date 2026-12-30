// Behavioral tests for scripts/squirrels/modes.ts. A squirrel that is busy with something else starts each mode. The
// tests check its record and the command that the game got for it.

import type { Command, LuaEntity, MapPosition } from "factorio:runtime";
import { position as position_math } from "math2d";
import * as excursion from "../../scripts/squirrels/excursion";
import * as variant_ops from "../../scripts/squirrels/variant";
import * as field from "tests.squirrels.field";
import * as constants from "../../scripts/constants";
import type { RegionReport } from "../../scripts/regions/module";
import * as belt_ops from "../../scripts/squirrels/belt";
import * as modes from "../../scripts/squirrels/modes";
import * as roam_ops from "../../scripts/squirrels/roam";
import * as stash_ops from "../../scripts/squirrels/stash";
import * as target_ops from "../../scripts/squirrels/target";
import type { SquirrelSnapshot } from "../../scripts/squirrels/view";
import type {
  SquirrelFear,
  SquirrelInAnyMode,
  SquirrelIntent,
  SquirrelRecord,
  SquirrelState,
  SquirrelTarget,
} from "../../scripts/storage";
import * as scene from "../scene";

const BELT_ORIGIN = { x: 1360, y: 144 };
const STASH_ID = 7;
const TICK = field.TICK;
const at = field.at;
const place = field.place;
const spawn_squirrel = field.spawn_squirrel;
const surface = scene.surface;

/** A squirrel that sits on a belt and rides along, with loot, a stash, and all fields of the other modes. */
function spawn_busy_squirrel(): LuaMultiReturn<[record: SquirrelRecord, belt: LuaEntity]> {
  const record = spawn_squirrel(at(0, 0), at(-6, 0));
  const belt = place("transport-belt", at(3, 0));
  const feeder = place(constants.names.feeder, at(0, 7));

  const changeable: SquirrelInAnyMode = record;
  changeable.mode = "blocking";
  changeable.intent = "steal";
  changeable.carrying = { name: "iron-plate", count: 3, quality: "normal" };
  changeable.destination = at(3, 0);
  changeable.arrival_distance = 0.1;
  changeable.blocking_until_tick = TICK + 500;
  changeable.feeder_nibbles_remaining = 2;
  excursion.set_excursion_focus(record, target_ops.serialize_target(feeder, "feeder", constants.names.nut, 1), "feed");
  stash_ops.set_record_stash(record, STASH_ID);
  belt_ops.begin_belt_ride(record, record.entity, belt, TICK - 100);
  variant_ops.ensure_entity_variant(record, constants.names.squirrel_sitting, belt.direction);
  assert.equal(1, table_size(storage.squirrel_belt_block_counts));

  return $multi(record, belt);
}

function assert_position(expected: MapPosition, actual: MapPosition | undefined): void {
  assert.is_true(position_math.distance(expected, actual!) < 0.01);
}

/** The fields of the command of the squirrel, whatever its type is. */
function command_of(record: SquirrelRecord): Partial<Extract<Command, { type: defines.command.go_to_location }>> {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the tests check the type, and other fields are nil
  return record.entity.commandable!.command as never;
}

/** The squirrel has the time to run straight to the destination, and the usual time for detours. */
function assert_walks_to(
  record: SquirrelRecord,
  destination: MapPosition,
  arrival_distance: number,
  target?: LuaEntity,
): void {
  const entity = record.entity;
  const command = command_of(record);
  const straight_run = math.ceil(position_math.distance(entity.position, destination) / entity.speed!);
  assert.equal(defines.command.go_to_location, command.type);
  if (target) {
    assert.equal(target, command.destination_entity);
  } else {
    assert_position(destination, command.destination);
  }
  assert_position(destination, record.destination);
  assert.equal(arrival_distance, record.arrival_distance);
  assert.is_true(straight_run > 0);
  assert.equal(TICK + constants.squirrel_move_timeout + straight_run, record.action_due_tick);
  assert.equal(TICK + constants.squirrel_decision_interval, record.next_decision_tick);
}

function assert_retreats_to(record: SquirrelRecord, destination: MapPosition, stash?: LuaEntity): void {
  assert.equal(constants.names.squirrel, record.entity.name);
  assert_walks_to(record, destination, constants.squirrel_stash_reach, stash);
}

function assert_left_the_belt(record: SquirrelRecord): void {
  assert.is_nil(record.belt_ride);
  assert.same({}, storage.squirrel_belt_block_counts);
  assert.is_nil(record.feeder_nibbles_remaining);
}

function assert_no_focus(record: SquirrelRecord): void {
  assert.is_nil(record.excursion_target);
  assert.is_nil(record.excursion_intent);
}

function start_roam(
  record: SquirrelRecord,
  report?: RegionReport,
  focus?: SquirrelTarget,
  focus_intent?: SquirrelIntent,
): void {
  modes.start_roam(record, record.entity, TICK, report, focus, focus_intent);
}

describe("squirrels.modes", () => {
  before_each(field.set_up);
  after_each(field.tear_down);

  it("lets a squirrel stop where it is to idle", () => {
    const [record] = spawn_busy_squirrel();

    modes.enter_idle(record, record.entity, TICK);

    assert.equal("idle", record.mode);
    assert.is_nil(record.intent);
    assert.is_nil(record.target);
    assert.is_nil(record.destination);
    assert.is_nil(record.arrival_distance);
    assert.equal(TICK + roam_ops.idle_pause_duration(record), record.action_due_tick);
    assert.equal(record.action_due_tick, record.next_decision_tick);
    assert.equal(defines.command.stop, command_of(record).type);
    assert.equal(constants.names.squirrel, record.entity.name);
    assert.equal(STASH_ID, record.stash_id);
    assert_left_the_belt(record);
    assert_no_focus(record);
  });

  it("sends a squirrel home and gives up its stash", () => {
    const [record] = spawn_busy_squirrel();

    modes.send_home(record, record.entity, TICK);

    assert.equal("roam", record.mode);
    assert.is_nil(record.intent);
    assert.is_nil(record.target);
    assert_walks_to(record, at(-6, 0), 0.8);
    assert.equal(constants.names.squirrel, record.entity.name);
    assert.is_nil(record.stash_id);
    assert.is_nil(storage.squirrel_stash_target_counts.get(STASH_ID));
    assert_left_the_belt(record);
    assert_no_focus(record);
  });

  it("lets a squirrel retreat to a new stash with its loot", () => {
    const [record] = spawn_busy_squirrel();

    modes.start_retreat(record, record.entity, TICK);

    assert.equal("retreat", record.mode);
    assert.equal("deposit", record.intent);
    assert.equal("stash", record.target!.target_type);
    const stash = record.target!.entity;
    assert.equal(constants.names.stash, stash.name);
    assert_retreats_to(record, stash.position, stash);
    assert.equal(stash, storage.squirrel_stashes.get(surface().index)!.get(record.stash_id!)!.entity);
    assert.equal(1, storage.squirrel_stash_target_counts.get(record.stash_id!));
    assert.same({ name: "iron-plate", count: 3, quality: "normal" }, record.carrying);
    assert.is_nil(record.blocking_until_tick);
    assert_left_the_belt(record);
    assert_no_focus(record);
  });

  it("lets a squirrel retreat to its home when it can have no stash", () => {
    const record = spawn_squirrel(at(0, 0), at(-6, 0));
    record.surface_index = 9999;

    modes.start_retreat(record, record.entity, TICK);

    assert.equal("retreat", record.mode);
    assert.is_nil(record.target);
    assert_retreats_to(record, at(-6, 0));
  });

  it("lets a squirrel roam", () => {
    const [record] = spawn_busy_squirrel();
    record.roam_step = 4;

    start_roam(record);

    assert.equal("roam", record.mode);
    assert.is_nil(record.intent);
    assert.is_nil(record.target);
    assert.equal(5, record.roam_step);
    assert_walks_to(record, record.destination!, 0.8);
    assert.is_nil(record.blocking_until_tick);
    assert.equal(constants.names.squirrel, record.entity.name);
    assert.equal(STASH_ID, record.stash_id);
    assert_left_the_belt(record);
    assert_no_focus(record);
  });

  it("lets a squirrel of an old save roam, which has no roam step yet", () => {
    const record = spawn_squirrel(at(0, 0), at(-6, 0));
    record.roam_step = undefined;

    modes.start_roam(record, record.entity, TICK, undefined);

    assert.equal("roam", record.mode);
    assert.equal(1, record.roam_step);
    assert.is_not_nil(record.destination);
  });

  it("lets a squirrel approach a target", () => {
    const [record, belt] = spawn_busy_squirrel();
    const target = target_ops.serialize_target(belt, "belt", "iron-plate", 1)!;

    modes.start_target_run(record, record.entity, target, "inspect", TICK);

    assert.equal("approach", record.mode);
    assert.equal("inspect", record.intent);
    assert.equal(target, record.target);
    assert_walks_to(record, belt.position, 0.8, belt);
    assert.is_nil(record.blocking_until_tick);
    assert.equal(constants.names.squirrel, record.entity.name);
    assert.equal(STASH_ID, record.stash_id);
    assert_left_the_belt(record);
    assert_no_focus(record);
  });

  it("keeps the fear and the flight goal when the squirrel does something else", () => {
    const [record] = spawn_busy_squirrel();
    const fear: SquirrelFear = {
      feared_player_index: 1,
      fear_until_tick: TICK + 60,
      fear_position: at(-9, 0),
      flight_goal_position: at(20, 0),
      flight_nearest_goal_distance: 12,
      flight_nearest_goal_tick: TICK - 60,
      flight_goal_min_distance_squared: 9,
    };
    const stored: { [Name in keyof SquirrelFear]: unknown } = record;
    for (const [name, value] of pairs(fear)) stored[name] = value;

    modes.start_retreat(record, record.entity, TICK);
    modes.start_inspection(record, record.entity, TICK);
    modes.send_home(record, record.entity, TICK);
    modes.enter_idle(record, record.entity, TICK);

    for (const [name, value] of pairs(fear)) assert.same(value, stored[name], name);
  });

  it("does not let a squirrel come as close to a chest as to a belt", () => {
    const record = spawn_squirrel(at(0, 0), at(-6, 0));
    const chest = place("wooden-chest", at(5, 0));

    const target = target_ops.serialize_target(chest, "chest", "iron-plate", 1)!;
    modes.start_target_run(record, record.entity, target, "steal", TICK);

    assert_walks_to(record, chest.position, 1.6, chest);
  });
});

/** The squirrel stands 8 tiles west of its home, and its focus is even farther west. */
function roam_away_from_home(
  state: SquirrelState,
  report?: RegionReport,
): LuaMultiReturn<[record: SquirrelRecord, belt: LuaEntity]> {
  const record = spawn_squirrel(at(0, 0), at(8, 0));
  record.state = state;
  const belt = place("transport-belt", at(-9, 0));
  start_roam(record, report, target_ops.serialize_target(belt, "belt", "iron-plate", 1), "inspect");
  return $multi(record, belt);
}

describe("squirrels.modes roam destination", () => {
  before_each(field.set_up);
  after_each(field.tear_down);

  // The search for a free place moves a destination to the center of a tile.
  const TILE_SHIFT = 0.75;

  function assert_distance_from_home(expected: number, record: SquirrelRecord): void {
    const distance = position_math.distance(record.home_position, record.destination!);
    assert.is_true(math.abs(distance - expected) <= TILE_SHIFT);
  }

  it("is towards the focus of an excursion, which the squirrel remembers", () => {
    const [record, belt] = roam_away_from_home("agitated");

    assert.equal("roam", record.mode);
    assert.equal(belt, record.excursion_target!.entity);
    assert.equal("inspect", record.excursion_intent);
    assert.is_true(record.destination!.x < at(-3, 0).x);
    assert_walks_to(record, record.destination!, 0.8);
  });

  it("stays close to home for a calm squirrel", () => {
    const [record] = roam_away_from_home("calm");
    assert_distance_from_home(6.5, record);
  });

  it("is farther from home when the habitat pressure is high", () => {
    const [record] = roam_away_from_home("calm", field.report(90));
    assert_distance_from_home(9.5, record);
  });

  it("is a free place", () => {
    const record = spawn_squirrel(at(0, 0), at(0, 0));
    start_roam(record);
    const blocked = record.destination!;
    place("stone-wall", blocked);

    // The same step again.
    record.roam_step = record.roam_step! - 1;
    start_roam(record);

    const destination = record.destination!;
    assert.is_true(position_math.distance(blocked, destination) >= 0.5);
    assert_walks_to(record, destination, 0.8);
  });
});

function get_snapshot(squirrel_id: number): SquirrelSnapshot | undefined {
  return remote.call(constants.mod_name, "debug_get_squirrel_snapshot", squirrel_id);
}

describe("squirrels.modes in the game loop", () => {
  let player_position: MapPosition;

  before_each(() => {
    scene.set_up(BELT_ORIGIN);
    player_position = game.players[1]!.position;
  });

  after_each(() => {
    scene.tear_down();
    game.players[1]!.teleport(player_position, surface());
  });

  it("lets calm squirrels linger in idle mode for longer stretches", () => {
    scene.spawn_forest(18, BELT_ORIGIN);
    game.players[1]!.teleport(BELT_ORIGIN, surface());
    const squirrel_id: number = remote.call(
      constants.mod_name,
      "debug_spawn_squirrel",
      surface().index,
      BELT_ORIGIN.x + 6,
      BELT_ORIGIN.y + 6,
    );

    remote.call(
      constants.mod_name,
      "debug_advance_squirrel_runtime",
      constants.squirrel_move_timeout + constants.squirrel_decision_interval + constants.squirrel_update_interval * 2,
    );

    const before = get_snapshot(squirrel_id);

    assert.is_table(before);
    assert.equal("idle", before!.mode);

    remote.call(constants.mod_name, "debug_advance_squirrel_runtime", 60 * 6);

    const after = get_snapshot(squirrel_id);

    assert.is_table(after);
    assert.equal("idle", after!.mode);
  });
});
