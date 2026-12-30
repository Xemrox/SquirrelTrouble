// Behavioral tests for scripts/squirrels/belt_theft.ts: how a squirrel sits on a belt, and how a theft from a belt
// continues and ends.

import type { ItemStackDefinition, LuaEntity, LuaPlayer, MapPosition, uint32 } from "factorio:runtime";
import { position as position_math } from "math2d";
import * as cooldowns from "../../scripts/squirrels/cooldowns";
import * as excursion from "../../scripts/squirrels/excursion";
import * as targeting from "../../scripts/squirrels/targeting";
import * as field from "tests.squirrels.field";
import * as constants from "../../scripts/constants";
import * as regions from "../../scripts/regions/module";
import * as belt_ops from "../../scripts/squirrels/belt";
import * as belt_theft from "../../scripts/squirrels/belt_theft";
import * as modes from "../../scripts/squirrels/modes";
import * as squirrels from "../../scripts/squirrels/module";
import * as movement_ops from "../../scripts/squirrels/movement";
import * as stash_ops from "../../scripts/squirrels/stash";
import * as state_ops from "../../scripts/squirrels/state";
import * as target_ops from "../../scripts/squirrels/target";
import type { SquirrelSnapshot } from "../../scripts/squirrels/view";
import type { SquirrelIntent, SquirrelMode, SquirrelRecord } from "../../scripts/storage";
import * as scene from "../scene";
import * as theft_scene from "./theft_scene";

const { BELT_ORIGIN, BELT_POSITION, TICK } = theft_scene;
const { assert_went_home_without_theft, create_belt_line, fell_trees, place, run_real_ticks, start_theft } =
  theft_scene;
const total_belt_item_count = theft_scene.total_belt_item_count;
const spawn_forest = scene.spawn_forest;
const surface = scene.surface;
const track_entity = scene.track_entity;

const LEFT_LINE = defines.transport_line.left_line;

interface Direction {
  name: string;
  value: defines.direction;
  /** The step to the next tile. */
  ahead: { x: number; y: number };
}

/** Clockwise. */
const DIRECTIONS: Direction[] = [
  { name: "north", value: defines.direction.north, ahead: { x: 0, y: -1 } },
  { name: "east", value: defines.direction.east, ahead: { x: 1, y: 0 } },
  { name: "south", value: defines.direction.south, ahead: { x: 0, y: 1 } },
  { name: "west", value: defines.direction.west, ahead: { x: -1, y: 0 } },
];

function player(): LuaPlayer {
  return game.players[1]!;
}

function total_debug_belt_block_count(belts: LuaEntity[]): number {
  let total = 0;

  for (const belt of belts) {
    if (belt.valid) {
      const { x, y } = belt.position;
      const count: number = remote.call(constants.mod_name, "debug_get_belt_block_count", surface().index, x, y);
      total += count;
    }
  }

  return total;
}

function place_belt(item_count: uint32): LuaEntity {
  const belt = place("transport-belt", BELT_POSITION);
  for (const slot of $range(1, item_count)) {
    assert.is_true(belt.get_transport_line(LEFT_LINE).insert_at((slot - 1) * 0.25, { name: "iron-plate", count: 1 }));
  }
  return belt;
}

function belt_count(belt: LuaEntity): uint32 {
  return belt.get_transport_line(LEFT_LINE).get_item_count("iron-plate");
}

// The base game has this quality besides "normal", so the tests need no other mod.
const QUALITY = "quality-unknown";

const FIELD_TICK = field.TICK;
const at = field.at;

/** Each stack takes one place on the belt, from its end to its start. */
function place_plates(stacks: { count?: uint32; quality?: string }[], position?: MapPosition): LuaEntity {
  const belt = field.place("transport-belt", position);
  for (const [slot, stack] of ipairs(stacks)) {
    const count = stack.count ?? 1;
    const item: ItemStackDefinition = { name: "iron-plate", count, quality: stack.quality };
    assert.is_true(belt.get_transport_line(LEFT_LINE).insert_at((slot - 1) * 0.25, item, count));
  }
  return belt;
}

function place_on_field(
  name: string,
  position: MapPosition,
  direction: defines.direction | undefined,
  type?: "input" | "output",
): LuaEntity {
  const entity = surface().create_entity({ name, type, position, direction, force: "player" });
  assert.is_not_nil(entity);
  return entity!;
}

/** The entrance of a tunnel beside the center, with one plate. */
function place_tunnel(): LuaEntity {
  const tunnel = place_on_field("underground-belt", at(1, 0), undefined, "input");
  assert.is_true(tunnel.get_transport_line(LEFT_LINE).insert_at_back({ name: "iron-plate", count: 1 }));
  return tunnel;
}

function spawn_beside(belt: LuaEntity, item_name: string): SquirrelRecord {
  const record = field.spawn_squirrel(at(0, 2), at(-6, 0));
  record.target = target_ops.serialize_target(belt, "belt", item_name, 1);
  return record;
}

/** A squirrel that sits on the belt and is ready for its next grab. It moves, so each grab must stop it. */
function spawn_thief(belt: LuaEntity): SquirrelRecord {
  const record = spawn_beside(belt, "iron-plate");
  belt_theft.start_belt_block(record, record.entity, belt, FIELD_TICK);
  movement_ops.move_entity(record.entity, at(3, 0));
  return record;
}

function grab(record: SquirrelRecord): void {
  belt_theft.perform_belt_theft(record, record.entity, FIELD_TICK);
}

function plate_count(belt: LuaEntity, quality = "normal"): uint32 {
  return belt.get_transport_line(LEFT_LINE).get_item_count({ name: "iron-plate", quality });
}

function is_on_cooldown(belt: LuaEntity): boolean {
  return cooldowns.target_is_on_cooldown(belt, FIELD_TICK);
}

function assert_waits_for_next_grab(record: SquirrelRecord): void {
  assert.equal("blocking", record.mode);
  assert.equal("steal", record.intent);
  assert.equal(FIELD_TICK + constants.squirrel_belt_grab_interval, record.action_due_tick);
  assert.equal(defines.command.stop, record.entity.commandable!.command!.type);
  assert.is_table(record.belt_ride);
}

function assert_went_home(record: SquirrelRecord): void {
  assert.equal("roam", record.mode);
  assert.is_nil(record.belt_ride);
  assert.is_nil(record.carrying);
  assert.same(at(-6, 0), record.destination);
}

/** How far the squirrel sits beside the line of the item, across the direction of the belt. */
function distance_beside_line(belt: LuaEntity, line_index: uint32, squirrel: LuaEntity): number {
  const item_position = belt.get_line_item_position(line_index, 0);
  if (belt.direction === defines.direction.north || belt.direction === defines.direction.south) {
    return math.abs(squirrel.position.x - item_position.x);
  }
  return math.abs(squirrel.position.y - item_position.y);
}

describe("squirrels.belt_theft", () => {
  before_each(field.set_up);
  after_each(field.tear_down);

  const VISITS: { name: string; intent?: SquirrelIntent; duration: uint32; wait: uint32 }[] = [
    { name: "steal", duration: constants.squirrel_belt_block_duration, wait: 0 },
    {
      name: "inspect",
      intent: "inspect",
      duration: constants.squirrel_belt_inspect_duration,
      wait: constants.squirrel_belt_inspect_duration,
    },
  ];
  for (const { name, intent, duration, wait } of VISITS) {
    it(`puts a squirrel on a belt to ${name}`, () => {
      const belt = place_plates([]);
      const record = spawn_beside(belt, "iron-plate");
      record.intent = intent;
      record.target!.line_index = 2;
      record.destination = at(1, 1);
      record.arrival_distance = 0.1;
      record.feeder_nibbles_remaining = 2;
      excursion.set_excursion_focus(record, record.target, "steal");

      const entity = belt_theft.start_belt_block(record, record.entity, belt, FIELD_TICK);

      assert.equal(entity, record.entity);
      assert.equal(constants.names.squirrel_sitting, entity.name);
      assert.equal(defines.command.stop, entity.commandable!.command!.type);
      assert.equal("blocking", record.mode);
      assert.equal(name, record.intent);
      assert.equal(belt, record.target!.entity);
      assert.equal("iron-plate", record.target!.item_name);
      assert.equal(2, record.target!.line_index);
      assert.equal(2, record.belt_ride!.line_index);
      assert.equal(FIELD_TICK + duration, record.blocking_until_tick);
      assert.equal(FIELD_TICK + wait, record.action_due_tick);
      assert.equal(FIELD_TICK + constants.squirrel_decision_interval, record.next_decision_tick);
      assert.is_nil(record.destination);
      assert.is_nil(record.arrival_distance);
      assert.is_nil(record.feeder_nibbles_remaining);
      assert.is_nil(record.excursion_target);
      assert.is_nil(record.excursion_intent);
    });
  }

  const BELTS: { name: string; type?: "input" | "output" }[] = [
    { name: "transport-belt" },
    { name: "underground-belt", type: "input" },
    { name: "underground-belt", type: "output" },
    { name: "splitter" },
  ];
  for (const { name, type } of BELTS) {
    const label = type !== undefined ? `${name} ${type}` : name;
    it(`puts a squirrel beside the item on each line of the ${label}`, () => {
      for (const direction of DIRECTIONS) {
        const belt = place_on_field(name, at(0, 0), direction.value, type);
        for (const line_index of $range(1, belt.get_max_transport_line_index())) {
          const record = spawn_beside(belt, "iron-plate");
          record.target!.line_index = line_index;
          belt_theft.start_belt_block(record, record.entity, belt, FIELD_TICK);

          const line_label = `${direction.name} line ${line_index}`;
          assert.is_true(distance_beside_line(belt, line_index, record.entity) < 0.15, line_label);
          belt_ops.advance_belt_ride(record, record.entity, FIELD_TICK + 6);
          assert.is_true(
            distance_beside_line(belt, line_index, record.entity) < 0.15,
            `${line_label} after some ticks`,
          );
          belt_ops.clear_belt_ride(record);
          record.entity.destroy();
        }
        belt.destroy();
      }
    });
  }

  it("rides from the right half of a splitter onto the middle of the next belt", () => {
    const splitter = place_on_field("splitter", at(0, 0.5), defines.direction.east);
    const next_belt = place_on_field("transport-belt", at(1, 1), defines.direction.east);
    const record = spawn_beside(splitter, "iron-plate");
    record.target!.line_index = 4;
    belt_theft.start_belt_block(record, record.entity, splitter, FIELD_TICK);

    belt_ops.advance_belt_ride(record, record.entity, FIELD_TICK + 30);

    assert.equal(next_belt, record.belt_ride!.belt.entity);
    assert.is_true(distance_beside_line(next_belt, 2, record.entity) < 0.15);
  });

  it("rides onto the half of a splitter that continues the belt", () => {
    for (const { name, value: direction, ahead } of DIRECTIONS) {
      for (const [half, half_offset] of pairs({ left: -0.5, right: 0.5 })) {
        const label = `${name} ${half}`;
        const belt = place_on_field("transport-belt", at(0, 0), direction);
        // The splitter lies ahead of the belt, and its other half lies beside the path of the belt.
        const splitter = place_on_field(
          "splitter",
          at(ahead.x + ahead.y * half_offset, ahead.y - ahead.x * half_offset),
          direction,
        );
        const record = spawn_beside(belt, "iron-plate");
        record.target!.line_index = 2;
        belt_theft.start_belt_block(record, record.entity, belt, FIELD_TICK);

        belt_ops.advance_belt_ride(record, record.entity, FIELD_TICK + 30);

        assert.equal(splitter, record.belt_ride!.belt.entity, label);
        assert.is_true(distance_beside_line(belt, 2, record.entity) < 0.15, label);
        belt_ops.clear_belt_ride(record);
        record.entity.destroy();
        splitter.destroy();
        belt.destroy();
      }
    }
  });

  for (const [turn, quarter_turns] of pairs({ left: 3, right: 1 })) {
    it(`faces the way the belt moves, also after a curve to the ${turn}`, () => {
      for (const [number, before] of ipairs(DIRECTIONS)) {
        const after = DIRECTIONS[(number - 1 + quarter_turns) % 4]!;
        const label = `${before.name} to ${after.name}`;
        const belt = place_on_field("transport-belt", at(0, 0), before.value);
        const curve = place_on_field("transport-belt", at(before.ahead.x, before.ahead.y), after.value);
        const record = spawn_beside(belt, "iron-plate");
        belt_theft.start_belt_block(record, record.entity, belt, FIELD_TICK);
        assert.equal(before.value / 16, record.entity.orientation, `${label} before the curve`);

        belt_ops.advance_belt_ride(record, record.entity, FIELD_TICK + 30);

        assert.equal(curve, record.belt_ride!.belt.entity, label);
        assert.equal(after.value / 16, record.entity.orientation, `${label} after the curve`);
        belt_ops.clear_belt_ride(record);
        record.entity.destroy();
        curve.destroy();
        belt.destroy();
      }
    });
  }

  it("lets a squirrel go home after an inspection and leave the belt alone for a while", () => {
    const belt = place_plates([{}]);
    const record = spawn_thief(belt);

    belt_theft.finish_belt_inspection(record, record.entity, FIELD_TICK);

    assert_went_home(record);
    assert.is_true(is_on_cooldown(belt));
  });

  it("lets a squirrel go home when the belt that it inspects is gone", () => {
    const belt = place_plates([]);
    const record = spawn_thief(belt);
    belt.destroy();

    belt_theft.finish_belt_inspection(record, record.entity, FIELD_TICK);

    assert_went_home(record);
  });

  it("takes nothing when another squirrel of the region stole first", () => {
    const belt = place_plates([{}]);
    const record = spawn_thief(belt);
    const activity = state_ops.get_region_activity(record.surface_index, record.region_x, record.region_y);
    activity.last_theft_tick = FIELD_TICK - 1;

    grab(record);

    assert_went_home(record);
    assert.equal(1, plate_count(belt));
    assert.is_false(is_on_cooldown(belt));
  });

  it("puts a belt that a feeder now protects on cooldown and visits the feeder", () => {
    const belt = place_plates([{}]);
    const record = spawn_thief(belt);
    field.place_filled(constants.names.feeder, constants.names.nut, constants.stocked_feeder_threshold, at(4, 0));

    grab(record);

    assert.equal("feed", record.intent);
    assert.is_true(is_on_cooldown(belt));
  });

  it("takes at most the amount of one grab, and only the first grab starts the wait for the next theft", () => {
    const belt = place_plates([{ count: 4 }, { count: 4 }]);
    const record = spawn_thief(belt);

    grab(record);

    assert.equal(constants.squirrel_belt_grab_amount, record.carrying!.count);
    assert.equal(8 - constants.squirrel_belt_grab_amount, plate_count(belt));
    assert.equal(FIELD_TICK, record.last_action_tick);
    assert_waits_for_next_grab(record);

    record.last_action_tick = FIELD_TICK - 1;
    grab(record);

    assert.equal(8, record.carrying!.count);
    assert.equal(FIELD_TICK - 1, record.last_action_tick);
    assert_waits_for_next_grab(record);
  });

  it("ends with the loot of the last grab when the time is over", () => {
    const belt = place_plates([{}]);
    const record = spawn_thief(belt);
    record.blocking_until_tick = FIELD_TICK;

    grab(record);

    assert.equal(1, record.carrying!.count);
    assert.equal("retreat", record.mode);
    assert.is_true(is_on_cooldown(belt));
  });

  it("walks to a near belt when the item is gone, and takes nothing from there on the way", () => {
    const belt = place_plates([]);
    const record = spawn_thief(belt);
    const near_belt = place_plates([{}], at(0, 5));

    grab(record);

    assert.equal("approach", record.mode);
    assert.equal("steal", record.intent);
    assert.equal(near_belt, record.target!.entity);
    assert.equal("iron-plate", record.target!.item_name);
    assert.same(near_belt.position, record.destination);
    assert.equal(defines.command.go_to_location, record.entity.commandable!.command!.type);
    assert.is_nil(record.belt_ride);
    assert.is_nil(record.carrying);
    assert.equal(1, plate_count(near_belt));
  });

  it("reaches into a tunnel beside its belt when the item is gone, and stays where it sits", () => {
    const belt = place_plates([]);
    const record = spawn_thief(belt);
    const tunnel = place_tunnel();

    grab(record);

    assert.equal(tunnel, record.target!.entity);
    assert_waits_for_next_grab(record);
    assert.equal(belt, record.belt_ride!.belt.entity);

    grab(record);

    assert.equal(1, record.carrying!.count);
    assert.equal(0, plate_count(tunnel));
  });

  it("reaches once more into a tunnel beside its belt when the time is over", () => {
    const belt = place_plates([]);
    const record = spawn_thief(belt);
    record.carrying = { name: "iron-plate", count: 1, quality: "normal" };
    record.blocking_until_tick = FIELD_TICK;
    place_tunnel();

    grab(record);
    assert_waits_for_next_grab(record);
    grab(record);

    assert.equal(2, record.carrying.count);
    assert.equal("retreat", record.mode);
  });

  it("brings its loot home instead of walking to a near belt when the time is over", () => {
    const belt = place_plates([]);
    const record = spawn_thief(belt);
    record.carrying = { name: "iron-plate", count: 1, quality: "normal" };
    record.blocking_until_tick = FIELD_TICK;
    place_plates([{}], at(0, 5));

    grab(record);

    assert.equal("retreat", record.mode);
    assert.is_true(is_on_cooldown(belt));
  });

  it("ends when a near belt has only another quality than the loot", () => {
    const belt = place_plates([]);
    const record = spawn_thief(belt);
    record.carrying = { name: "iron-plate", count: 1, quality: "normal" };
    place_plates([{ quality: QUALITY }], at(0, 5));

    grab(record);

    assert.equal("retreat", record.mode);
    assert.is_true(is_on_cooldown(belt));
  });

  it("takes only normal items when the loot has no quality", () => {
    const belt = place_plates([{ quality: QUALITY }, { quality: "normal" }]);
    const record = spawn_thief(belt);
    record.carrying = { name: "iron-plate", count: 1 };

    grab(record);

    assert.same({ name: "iron-plate", count: 2, quality: "normal" }, record.carrying);

    record.carrying = { name: "iron-plate", count: 2 };
    grab(record);

    assert.equal(1, plate_count(belt, QUALITY));
    assert.equal(2, record.carrying.count);
    assert.equal("retreat", record.mode);
  });
});

describe("squirrels.belt_theft of one squirrel at a belt", () => {
  let squirrel_id: uint32;
  let record: SquirrelRecord;

  before_each(() => {
    theft_scene.set_up();
    [squirrel_id, record] = theft_scene.spawn_squirrel();
  });

  after_each(theft_scene.tear_down);

  function carry(count: uint32): void {
    record.carrying = { name: "iron-plate", count, quality: "normal" };
  }

  function grab_from_belt(): void {
    assert.is_table(squirrels.debug_force_single_belt_grab(surface().index, squirrel_id, BELT_POSITION, TICK));
  }

  it("ends when the squirrel carries a full stack, and starts no new wait", () => {
    const belt = place_belt(4);
    const stack_size = prototypes.item["iron-plate"]!.stack_size;
    carry(stack_size - 3);

    grab_from_belt();

    assert.equal(1, belt_count(belt));
    assert.equal(stack_size, record.carrying!.count);
    assert.equal("retreat", record.mode);
    assert.is_true(cooldowns.target_is_on_cooldown(belt, TICK));
    // The wait began with the first grab of this theft.
    assert.is_true(cooldowns.theft_is_available(record, TICK));
  });

  it("takes nothing when the squirrel already carries a full stack", () => {
    const belt = place_belt(4);
    carry(prototypes.item["iron-plate"]!.stack_size);

    grab_from_belt();

    assert.equal(4, belt_count(belt));
    assert.equal("retreat", record.mode);
    assert.is_true(cooldowns.target_is_on_cooldown(belt, TICK));
  });

  it("ends with the loot when a stocked feeder now protects the belt", () => {
    const belt = place_belt(4);
    const feeder = place(constants.names.feeder, { x: BELT_POSITION.x, y: BELT_POSITION.y + 4 });
    assert.equal(
      constants.stocked_feeder_threshold,
      feeder.insert({ name: constants.names.nut, count: constants.stocked_feeder_threshold }),
    );
    carry(1);

    grab_from_belt();

    assert.equal(4, belt_count(belt));
    assert.equal(1, record.carrying!.count);
    assert.equal("retreat", record.mode);
    assert.is_true(cooldowns.target_is_on_cooldown(belt, TICK));
  });

  it("ends when the belt is gone", () => {
    const belt = place_belt(1);
    start_theft(record, "blocking", target_ops.serialize_target(belt, "belt", "iron-plate", 1));
    belt.destroy();

    squirrels.on_tick(TICK);

    assert_went_home_without_theft(record);
  });

  it("ends with the loot when the belt is gone", () => {
    const belt = place_belt(1);
    start_theft(record, "blocking", target_ops.serialize_target(belt, "belt", "iron-plate", 1));
    carry(1);
    belt.destroy();

    squirrels.on_tick(TICK);

    assert.equal(1, record.carrying!.count);
    assert.equal("retreat", record.mode);
  });

  it("ends when the item left the belt before the first grab", () => {
    const belt = place_belt(0);

    start_theft(record, "blocking", target_ops.serialize_target(belt, "belt", "iron-plate", 1));
    squirrels.on_tick(TICK);

    assert_went_home_without_theft(record);
  });
});

// The next functions are for the tests in the game loop.

function get_snapshot(squirrel_id: uint32): SquirrelSnapshot | undefined {
  return remote.call(constants.mod_name, "debug_get_squirrel_snapshot", squirrel_id);
}

function debug_spawn_squirrel(dx: number): uint32 {
  return remote.call(constants.mod_name, "debug_spawn_squirrel", surface().index, BELT_ORIGIN.x + dx, BELT_ORIGIN.y);
}

function debug_grab(squirrel_id: uint32, belt: LuaEntity): SquirrelSnapshot | undefined {
  const { x, y } = belt.position;
  return remote.call(constants.mod_name, "debug_force_single_belt_grab", surface().index, squirrel_id, x, y);
}

function advance_runtime(ticks: uint32): void {
  remote.call(constants.mod_name, "debug_advance_squirrel_runtime", ticks);
}

function spawn_beside_belt(
  item_name: string,
  count: uint32,
  quality: string,
): LuaMultiReturn<[squirrel_id: uint32, belt: LuaEntity]> {
  const place_beside = { x: BELT_ORIGIN.x + 6, y: BELT_ORIGIN.y };
  const squirrel_id = squirrels.debug_spawn_squirrel(surface().index, place_beside, game.tick)!;
  const belt = create_belt_line({ x: BELT_ORIGIN.x + 8, y: BELT_ORIGIN.y }, 1, item_name, 0)[0]!;
  for (const _ of $range(1, count)) {
    assert.is_true(belt.get_transport_line(LEFT_LINE).insert_at_back({ name: item_name, count: 1, quality }));
  }
  return $multi(squirrel_id, belt);
}

/**
 * Issue #5: squirrels stole from belts although a filled feeder was nearby. Two tests let one pressured squirrel pick its
 * own targets near a stocked belt in real game ticks, with and without a filled feeder inside the protection radius of
 * every belt tile. The case without a feeder proves that the scenario can see theft at all.
 */
function start_natural_theft_scenario(
  with_feeder: boolean,
  on_finished: (initial: uint32, remaining: uint32, feeder?: LuaEntity, feeder_capacity?: uint32) => void,
): void {
  const trees = spawn_forest(18, BELT_ORIGIN);
  const belts = create_belt_line({ x: BELT_ORIGIN.x + 18, y: BELT_ORIGIN.y }, 8, "iron-plate", 16);
  let feeder: LuaEntity | undefined;
  let feeder_capacity: uint32 | undefined;

  if (with_feeder) {
    feeder = track_entity(
      surface().create_entity({
        name: constants.names.feeder,
        position: { x: BELT_ORIGIN.x + 21, y: BELT_ORIGIN.y + 2 },
        force: game.forces["player"],
      }),
    );
    const inventory = feeder!.get_inventory(defines.inventory.chest)!;
    feeder_capacity = inventory.length * prototypes.item[constants.names.nut]!.stack_size;
    assert.equal(feeder_capacity, inventory.insert({ name: constants.names.nut, count: feeder_capacity }));
  }

  const squirrel_id = debug_spawn_squirrel(0);
  player().teleport({ x: BELT_ORIGIN.x - 12, y: BELT_ORIGIN.y }, surface());

  fell_trees(trees, 8);

  const initial = total_belt_item_count(belts, "iron-plate");

  assert.is_number(squirrel_id);
  assert.equal(16, initial);

  run_real_ticks(() => {
    on_finished(initial, total_belt_item_count(belts, "iron-plate"), feeder, feeder_capacity);
  });
}

function steal_far_from_home(): LuaMultiReturn<[record: SquirrelRecord, belt: LuaEntity]> {
  const [, record] = theft_scene.spawn_squirrel();
  const belt = place("transport-belt", { x: BELT_ORIGIN.x + 14.5, y: BELT_ORIGIN.y + 0.5 });
  assert.is_true(belt.get_transport_line(1).insert_at(0.5, { name: "iron-plate", count: 1 }));
  assert.is_true(record.entity.teleport(belt.position));
  record.home_position = { x: BELT_ORIGIN.x, y: BELT_ORIGIN.y };
  // The game can be younger than the wait between two thefts.
  record.last_action_tick = -constants.squirrel_action_cooldown;
  const activity = state_ops.get_region_activity(record.surface_index, record.region_x, record.region_y);
  activity.last_theft_tick = -constants.squirrel_region_action_cooldown;
  start_theft(record, "approach", target_ops.serialize_target(belt, "belt", "iron-plate", 1));
  record.action_due_tick = game.tick;
  return $multi(record, belt);
}

/**
 * The squirrel walks to the belt and sits down in real game ticks. The belt leads nowhere, so the item waits at its end.
 */
function expect_squirrel_sits_at_item(
  distance: number,
  direction: defines.direction,
  line_index: uint32,
  start?: (record: SquirrelRecord, belt: LuaEntity) => void,
): void {
  spawn_forest(18, BELT_ORIGIN);
  player().teleport({ x: BELT_ORIGIN.x - 12, y: BELT_ORIGIN.y }, surface());
  const belt = track_entity(
    surface().create_entity({
      name: "transport-belt",
      position: { x: BELT_ORIGIN.x + distance, y: BELT_ORIGIN.y - 4 },
      direction,
      force: "player",
    }),
  )!;
  assert.is_true(belt.get_transport_line(line_index).insert_at(0.5, { name: "iron-plate", count: 1 }));
  const start_position = { x: BELT_ORIGIN.x, y: BELT_ORIGIN.y - 4 };
  const squirrel_id = squirrels.debug_spawn_squirrel(surface().index, start_position, game.tick)!;
  const record = storage.squirrels.get(squirrel_id)!;
  if (start) start(record, belt);

  const runs_vertically = direction === defines.direction.north || direction === defines.direction.south;
  const across = runs_vertically ? "x" : "y";

  async(60 * 60);
  on_tick(() => {
    if (!record.belt_ride) return;

    const item_position = belt.get_line_item_position(line_index, 0);
    const other_position = belt.get_line_item_position(3 - line_index, 0);
    const position = record.entity.position;
    assert.equal(belt, record.target!.entity);
    assert.is_true(
      math.abs(position[across] - item_position[across]) < math.abs(position[across] - other_position[across]),
      "the squirrel sits on the other side",
    );
    done();
  });
}

/** The squirrel arrives on a roam, so it looks at the belt again and approaches it without a new decision. */
function start_excursion(record: SquirrelRecord, belt: LuaEntity): void {
  const [state, report] = state_ops.squirrel_state_for_region(
    record.surface_index,
    record.region_x,
    record.region_y,
    game.tick,
  );
  record.state = state;
  const [focus, intent] = targeting.find_excursion_target(record, state, report, game.tick, record.entity.position);
  assert.equal(belt, focus!.entity);
  // With the next roam step, squirrel 1 goes straight towards its focus and stops beside the belt.
  record.roam_step = 6;
  modes.start_roam(record, record.entity, game.tick, report, focus, intent);

  let mode: SquirrelMode = "roam";
  on_tick(() => {
    if (record.mode !== mode) {
      assert.equal(mode === "roam" ? "approach" : "blocking", record.mode);
      mode = record.mode;
    }
  });
}

function squirrels_would_steal(): boolean {
  const { x, y } = BELT_ORIGIN;
  const state: string = remote.call(constants.mod_name, "debug_squirrel_state_at_position", surface().index, x, y);
  return state === "mischievous" || state === "agitated";
}

tags("slow_belts");
describe("squirrels.belt_theft in the game loop", () => {
  before_each(theft_scene.set_up);
  after_each(theft_scene.tear_down);

  it("renders both the carried item and stolen count after a belt grab", () => {
    const trees = spawn_forest(18, BELT_ORIGIN);
    const squirrel_id = debug_spawn_squirrel(6);
    const belts = create_belt_line({ x: BELT_ORIGIN.x + 8, y: BELT_ORIGIN.y }, 4, "iron-plate", 20);

    fell_trees(trees, 8);

    const snapshot = debug_grab(squirrel_id, belts[0]!)!;

    assert.is_table(snapshot);
    assert.is_table(snapshot.carrying);
    assert.is_true(snapshot.carrying!.count > 0);
    assert.is_true(snapshot.render_sprite);
    assert.is_true(snapshot.render_count);
  });

  describe("with items of another quality", () => {
    it("keeps the quality of an item that it takes from a belt", () => {
      const [squirrel_id, belt] = spawn_beside_belt("iron-plate", 1, QUALITY);

      squirrels.debug_force_single_belt_grab(surface().index, squirrel_id, belt.position, game.tick);

      const loot = storage.squirrels.get(squirrel_id)!.carrying;
      assert.same({ name: "iron-plate", count: 1, quality: QUALITY }, loot);
      assert.equal(0, total_belt_item_count([belt], "iron-plate"));
    });

    it("does not mix qualities, and goes home when the belt has only another quality", () => {
      const [squirrel_id, belt] = spawn_beside_belt("iron-plate", 1, "normal");
      const record = storage.squirrels.get(squirrel_id)!;
      record.carrying = { name: "iron-plate", count: 1, quality: QUALITY };

      const snapshot = squirrels.debug_force_single_belt_grab(surface().index, squirrel_id, belt.position, game.tick);

      assert.same({ name: "iron-plate", count: 1, quality: QUALITY }, record.carrying);
      assert.equal(1, total_belt_item_count([belt], "iron-plate"));
      assert.equal("retreat", snapshot!.mode);
    });
  });

  it("diverts nearby belt theft into feeder visits once a stocked feeder pacifies that belt area", () => {
    const trees = spawn_forest(18, BELT_ORIGIN);
    const squirrel_id = debug_spawn_squirrel(6);
    const belts = create_belt_line({ x: BELT_ORIGIN.x + 8, y: BELT_ORIGIN.y }, 4, "iron-plate", 40);

    fell_trees(trees, 8);

    const feeder = track_entity(
      surface().create_entity({
        name: constants.names.feeder,
        position: { x: BELT_ORIGIN.x + 9, y: BELT_ORIGIN.y + 1 },
        force: game.forces["player"],
      }),
    )!;
    const inventory = feeder.get_inventory(defines.inventory.chest)!;

    assert.equal(
      constants.stocked_feeder_threshold,
      inventory.insert({ name: constants.names.nut, count: constants.stocked_feeder_threshold }),
    );

    const before_first_grab = total_belt_item_count(belts, "iron-plate");
    const initial = debug_grab(squirrel_id, belts[0]!)!;
    const after_first_grab = total_belt_item_count(belts, "iron-plate");

    assert.is_table(initial);
    assert.equal("blocking", initial.mode);
    assert.equal("feed", initial.intent);
    assert.equal(before_first_grab, after_first_grab);
    assert.is_nil(initial.carrying);

    advance_runtime(constants.squirrel_belt_grab_interval + constants.squirrel_update_interval);

    const after = get_snapshot(squirrel_id);
    const after_runtime_count = total_belt_item_count(belts, "iron-plate");

    assert.equal(after_first_grab, after_runtime_count);
    if (after) assert.is_false(after.mode === "blocking" && after.intent === "steal");
  });

  it("lets a pressured squirrel steal from a belt that no feeder protects", () => {
    start_natural_theft_scenario(false, (initial, remaining) => {
      assert.is_true(remaining <= initial - constants.squirrel_belt_grab_amount);
    });
  });

  it("keeps a pressured squirrel off a belt that a filled feeder protects", () => {
    start_natural_theft_scenario(true, (initial, remaining, feeder, feeder_capacity) => {
      assert.is_true(feeder!.valid);

      const nuts = feeder!.get_inventory(defines.inventory.chest)!.get_item_count(constants.names.nut);

      // The squirrel was active near the belt: it ate from the feeder, which stayed stocked.
      assert.is_true(nuts < feeder_capacity!);
      assert.is_true(nuts >= constants.stocked_feeder_threshold);
      assert.equal(initial, remaining);
    });
  });

  it("stays on belts long enough to steal a meaningful stack before retreating", () => {
    const trees = spawn_forest(18, BELT_ORIGIN);
    debug_spawn_squirrel(0);
    player().teleport({ x: BELT_ORIGIN.x - 12, y: BELT_ORIGIN.y }, surface());
    const belts = create_belt_line({ x: BELT_ORIGIN.x + 8, y: BELT_ORIGIN.y }, 8, "iron-plate", 16);
    fell_trees(trees, 8);
    const initial = total_belt_item_count(belts, "iron-plate");

    run_real_ticks(() => {
      const missing = initial - total_belt_item_count(belts, "iron-plate");
      assert.is_true(missing >= constants.squirrel_belt_grab_amount);
      assert.equal(missing, theft_scene.stolen_total(BELT_ORIGIN, "iron-plate"));
    });
  });

  it("empties one belt, walks to the next one, and takes the item there only when it sits on it", () => {
    async(60 * 12);
    const [record, belt] = steal_far_from_home();
    const next_belt = place("transport-belt", { x: belt.position.x, y: belt.position.y + 5 });
    assert.is_true(next_belt.get_transport_line(1).insert_at(0.5, { name: "iron-plate", count: 1 }));

    let walked = false;
    on_tick(() => {
      if (belt_count(belt) === 0 && record.mode === "approach") {
        walked = true;
        assert.equal(1, record.carrying!.count);
        assert.equal(1, belt_count(next_belt));
      } else if (belt_count(next_belt) === 0) {
        assert.is_true(walked);
        assert.equal(2, record.carrying!.count);
        assert.equal(next_belt, record.belt_ride!.belt.entity);
        done();
      }
    });
  });

  it("runs home with its loot and puts it into the stash there", () => {
    async(60 * 12);
    const [record, belt] = steal_far_from_home();

    let stash: LuaEntity | undefined;
    on_tick(() => {
      if (record.mode === "retreat") {
        stash = record.target!.entity;
        assert.equal(1, record.carrying!.count);
      } else if (stash) {
        assert.is_nil(record.carrying);
        assert.is_true(position_math.distance(belt.position, stash.position) > 10);
        const distance = position_math.distance(record.entity.position, stash.position);
        assert.is_true(distance <= constants.squirrel_stash_reach);
        assert.equal(1, stash.get_inventory(defines.inventory.chest)!.get_item_count("iron-plate"));
        done();
      }
    });
  });

  it("drops its loot and is free again when walls keep it away from the stash", () => {
    async(60 * 12);
    const [record, belt] = steal_far_from_home();
    for (const x of $range(-2, 2)) {
      for (const y of $range(-2, 2)) {
        if (math.max(math.abs(x), math.abs(y)) === 2) {
          place("stone-wall", { x: belt.position.x + x, y: belt.position.y + y });
        }
      }
    }

    let stash: LuaEntity | undefined;
    on_tick(() => {
      if (record.mode === "retreat") {
        stash = record.target!.entity;
      } else if (stash) {
        assert.equal("roam", record.mode);
        assert.is_nil(record.carrying);
        assert.equal(0, stash.get_inventory(defines.inventory.chest)!.get_item_count("iron-plate"));
        const dropped = surface().find_entities_filtered({
          name: "item-on-ground",
          position: belt.position,
          radius: 4,
        });
        assert.equal(1, dropped.length);
        const item = dropped[0]!;
        assert.equal("iron-plate", (item as typeof item & { stack: { name: string } }).stack.name);
        done();
      }
    });
  });

  it("rides belts while inspecting and releases the blocked segment afterwards", () => {
    spawn_forest(18, BELT_ORIGIN);
    const squirrel_id = debug_spawn_squirrel(0);
    const belts = create_belt_line({ x: BELT_ORIGIN.x + 8, y: BELT_ORIGIN.y }, 8, "iron-plate", 8);

    player().teleport({ x: BELT_ORIGIN.x - 10, y: BELT_ORIGIN.y }, surface());

    const { x, y } = belts[0]!.position;
    const initial: SquirrelSnapshot = remote.call(
      constants.mod_name,
      "debug_force_belt_sit",
      surface().index,
      squirrel_id,
      x,
      y,
    );

    assert.is_table(initial);
    assert.equal(constants.names.squirrel_sitting, initial.entity_name);
    assert.equal("blocking", initial.mode);
    assert.equal("inspect", initial.intent);
    assert.is_true(initial.belt_riding);
    assert.is_true(initial.belt_pose_render);
    assert.equal(1, total_debug_belt_block_count(belts));

    const before = get_snapshot(squirrel_id)!;
    advance_runtime(60 * 2);
    const during = get_snapshot(squirrel_id)!;

    assert.is_table(before);
    assert.is_table(during);
    assert.equal(constants.names.squirrel_sitting, during.entity_name);
    assert.equal("blocking", during.mode);
    assert.equal("inspect", during.intent);
    assert.is_true(during.belt_riding);
    assert.is_true(during.belt_pose_render);
    assert.is_true(during.position.x > before.position.x + 0.5);
    assert.equal(1, total_debug_belt_block_count(belts));

    advance_runtime(constants.squirrel_belt_inspect_duration + constants.squirrel_update_interval);

    const after = get_snapshot(squirrel_id)!;

    assert.is_table(after);
    assert.equal(constants.names.squirrel, after.entity_name);
    assert.is_false(after.belt_riding);
    assert.is_false(after.belt_pose_render);
    assert.is_true(after.mode === "roam" || after.mode === "idle");
    assert.equal(0, total_debug_belt_block_count(belts));
  });

  for (const direction of DIRECTIONS) {
    for (const [line_index, side] of ipairs(["left", "right"])) {
      it(`sits at the item on the ${side} side of a near belt that runs ${direction.name}`, () => {
        expect_squirrel_sits_at_item(6, direction.value, line_index);
      });
    }
  }

  for (const [line_index, side] of ipairs(["left", "right"])) {
    it(`sits at the item on the ${side} side of a belt that it set out for on an excursion`, () => {
      expect_squirrel_sits_at_item(4, defines.direction.east, line_index, start_excursion);
    });
  }

  it("rate-limits belt theft per squirrel and per region", () => {
    create_belt_line({ x: BELT_ORIGIN.x + 12, y: BELT_ORIGIN.y - 4 }, 6, "iron-plate", 40);
    create_belt_line({ x: BELT_ORIGIN.x + 12, y: BELT_ORIGIN.y - 8 }, 6, "copper-plate", 40);
    theft_scene.spawn_pressured_pair(BELT_ORIGIN);
    theft_scene.expect_rate_limited_thefts();
  });

  it("lets pressured squirrels range outward and steal from nearby belts in an active forest-edge region", () => {
    const coord = regions.position_to_region_coord(BELT_ORIGIN);
    const trees = scene.fill_region_with_forest(coord.x, coord.y, 8);
    // Squirrels settle at the trees farthest from the player, in the south-east corner of the region. The belts are about
    // 20 tiles west of them.
    const belts = create_belt_line({ x: BELT_ORIGIN.x + 16, y: BELT_ORIGIN.y + 32 }, 8, "iron-plate", 60);
    player().teleport({ x: BELT_ORIGIN.x - 18, y: BELT_ORIGIN.y }, surface());

    let felled = 0;
    while (felled < trees.length && !squirrels_would_steal()) {
      const tree = trees[felled]!;
      felled += 1;
      regions.note_tree_loss(surface().index, tree.position, 1, game.tick);
      tree.destroy();
    }
    assert.is_true(squirrels_would_steal());

    const squirrel_count: uint32 = remote.call(
      constants.mod_name,
      "debug_force_region_squirrels",
      surface().index,
      BELT_ORIGIN.x,
      BELT_ORIGIN.y,
    );
    assert.is_true(squirrel_count >= 2);

    const initial = total_belt_item_count(belts, "iron-plate");
    run_real_ticks(() => {
      const remaining = total_belt_item_count(belts, "iron-plate");
      assert.is_true(remaining <= initial - constants.squirrel_belt_grab_amount);
    });
  });

  it("creates a visible forest stash and deposits stolen loot into it", () => {
    const trees = spawn_forest(18, BELT_ORIGIN);
    debug_spawn_squirrel(0);
    player().teleport({ x: BELT_ORIGIN.x - 12, y: BELT_ORIGIN.y }, surface());
    create_belt_line({ x: BELT_ORIGIN.x + 10, y: BELT_ORIGIN.y }, 8, "copper-plate", 16);
    fell_trees(trees, 8);

    run_real_ticks(() => {
      const stashes = surface().find_entities_filtered({
        area: theft_scene.square_area(BELT_ORIGIN, 64),
        name: constants.names.stash,
      });
      assert.equal(1, stashes.length);
      const stash = stashes[0]!;
      const inventory = stash.get_inventory(defines.inventory.chest)!;
      assert.is_true(inventory.get_item_count("copper-plate") >= constants.squirrel_belt_grab_amount);

      // An empty stash goes away as soon as no squirrel uses it.
      remote.call(constants.mod_name, "debug_clear_surface_squirrels", surface().index);
      inventory.clear();
      assert.equal(1, remote.call(constants.mod_name, "debug_cleanup_empty_stashes", surface().index));
      assert.is_false(stash.valid);
    });
  });

  it("creates an overflow stash instead of dropping carried loot when existing stashes are full", () => {
    const trees = spawn_forest(18, BELT_ORIGIN);
    debug_spawn_squirrel(0);
    player().teleport({ x: BELT_ORIGIN.x - 12, y: BELT_ORIGIN.y }, surface());
    const coord = regions.position_to_region_coord(BELT_ORIGIN);
    const full_stashes: LuaEntity[] = [];
    for (const dx of [3, 6]) {
      const stash = track_entity(
        surface().create_entity({
          name: constants.names.stash,
          position: { x: BELT_ORIGIN.x + dx, y: BELT_ORIGIN.y + 4 },
          force: "neutral",
        }),
      );
      full_stashes.push(stash!);
    }
    create_belt_line({ x: BELT_ORIGIN.x + 10, y: BELT_ORIGIN.y }, 8, "coal", 50);

    for (const stash of full_stashes) stash_ops.register_stash(stash, coord.x, coord.y);

    const fillers = [
      "stone",
      "wood",
      "iron-ore",
      "copper-ore",
      "iron-plate",
      "copper-plate",
      "iron-gear-wheel",
      "electronic-circuit",
    ];
    for (const stash of full_stashes) {
      const inventory = stash.get_inventory(defines.inventory.chest)!;
      assert.is_not_nil(inventory);
      for (const name of fillers) assert.equal(50, inventory.insert({ name, count: 50 }));
      assert.is_false(inventory.can_insert({ name: "coal", count: 1 }));
    }

    fell_trees(trees, 8);

    run_real_ticks(() => {
      const [first_stash, second_stash] = full_stashes;
      const area = theft_scene.square_area(BELT_ORIGIN, 64);
      let overflow_coal = 0;
      for (const stash of surface().find_entities_filtered({ area, name: constants.names.stash })) {
        if (stash.unit_number !== first_stash!.unit_number && stash.unit_number !== second_stash!.unit_number) {
          overflow_coal += stash.get_inventory(defines.inventory.chest)!.get_item_count("coal");
        }
      }
      assert.is_true(overflow_coal >= constants.squirrel_belt_grab_amount);
      assert.equal(0, surface().count_entities_filtered({ area, name: "item-on-ground" }));
    });
  });
});
