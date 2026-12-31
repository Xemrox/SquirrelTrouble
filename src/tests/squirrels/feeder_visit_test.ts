// Behavioral tests for scripts/squirrels/feeder_visit.ts.

import type { LuaEntity, LuaInventory, LuaPlayer, uint32 } from "factorio:runtime";
import * as excursion from "../../scripts/squirrels/excursion";
import * as variant_ops from "../../scripts/squirrels/variant";
import * as field from "./field";
import * as constants from "../../scripts/constants";
import * as belt_ops from "../../scripts/squirrels/belt";
import * as feeder_visit from "../../scripts/squirrels/feeder_visit";
import * as squirrels from "../../scripts/squirrels/module";
import * as movement_ops from "../../scripts/squirrels/movement";
import * as target_ops from "../../scripts/squirrels/target";
import type { SquirrelSnapshot } from "../../scripts/squirrels/view";
import type { SquirrelInAnyMode, SquirrelRecord } from "../../scripts/storage";
import * as scene from "../scene";
import * as theft_scene from "./theft_scene";

const TICK = field.TICK;
const at = field.at;
const surface = field.surface;

const { BELT_ORIGIN, CHEST_ORIGIN } = theft_scene;
const spawn_forest = scene.spawn_forest;
const track_entity = scene.track_entity;

function player(): LuaPlayer {
  return game.players[1]!;
}

function place_feeder(nut_count: uint32): LuaMultiReturn<[feeder: LuaEntity, inventory: LuaInventory]> {
  return field.place_filled(constants.names.feeder, constants.names.nut, nut_count, at(4, 0));
}

/** The action is due, and the visit ends with the next tick. The squirrel moves, so each step must stop it. */
function spawn_visitor(feeder: LuaEntity, nibbles: uint32): SquirrelRecord {
  const record = field.spawn_squirrel(at(2, 0), at(-6, 0));
  const changeable: SquirrelInAnyMode = record;
  changeable.mode = "blocking";
  changeable.intent = "feed";
  changeable.target = target_ops.serialize_target(feeder, "feeder", constants.names.nut, 1);
  changeable.feeder_nibbles_remaining = nibbles;
  changeable.action_due_tick = TICK;
  changeable.blocking_until_tick = TICK + 1;
  movement_ops.move_entity(record.entity, at(3, 0));
  return record;
}

function perform_step(record: SquirrelRecord): void {
  feeder_visit.perform_feeder_visit(record, record.entity, TICK);
}

function assert_went_home(record: SquirrelRecord): void {
  assert.equal("roam", record.mode);
  assert.is_nil(record.target);
  assert.is_nil(record.feeder_nibbles_remaining);
  assert.same(at(-6, 0), record.destination);
}

describe("squirrels.feeder_visit", () => {
  before_each(field.set_up);
  after_each(field.tear_down);

  it("starts with the end of what the squirrel did before", () => {
    const [feeder] = place_feeder(10);
    const belt = field.place("transport-belt", at(0, 0));
    const record = field.spawn_squirrel(at(0, 0), at(-6, 0));
    record.destination = at(1, 1);
    record.arrival_distance = 0.1;
    excursion.set_excursion_focus(record, target_ops.serialize_target(belt, "belt", "iron-plate", 1), "steal");
    belt_ops.begin_belt_ride(record, record.entity, belt, belt_ops.free_place(belt, 1));
    variant_ops.ensure_entity_variant(record, constants.names.squirrel_sitting, belt.direction);

    feeder_visit.start_feeder_visit(record, record.entity, feeder, TICK);

    assert.equal("blocking", record.mode);
    assert.equal("feed", record.intent);
    assert.equal("feeder", record.target!.target_type);
    assert.equal(feeder, record.target!.entity);
    assert.equal(TICK, record.action_due_tick);
    assert.equal(TICK + constants.squirrel_feeder_visit_duration, record.blocking_until_tick);
    assert.equal(TICK + constants.squirrel_decision_interval, record.next_decision_tick);
    assert.equal(constants.names.squirrel, record.entity.name);
    assert.equal(defines.command.stop, record.entity.commandable!.command!.type);
    assert.is_nil(record.destination);
    assert.is_nil(record.arrival_distance);
    assert.is_nil(record.belt_ride);
    assert.same({}, storage.squirrel_active_belt_riders);
    assert.is_nil(record.excursion_target);
    assert.is_nil(record.excursion_intent);
  });

  it("lets the squirrel eat more nuts when the habitat pressure is high", () => {
    const [feeder] = place_feeder(10);
    const cases = [
      { pressure: 0, nuts: 1 },
      { pressure: 34, nuts: 1 },
      { pressure: 35, nuts: 2 },
      { pressure: 70, nuts: 3 },
    ];

    for (const { pressure, nuts } of cases) {
      field.set_habitat_pressure(pressure);
      const record = field.spawn_squirrel(at(2, 0), at(-6, 0));
      feeder_visit.start_feeder_visit(record, record.entity, feeder, TICK);
      assert.equal(nuts, record.feeder_nibbles_remaining);
    }
  });

  it("goes on until the squirrel has eaten its last nut", () => {
    field.set_habitat_pressure(0);
    const [feeder, inventory] = place_feeder(10);
    const record = spawn_visitor(feeder, 2);

    perform_step(record);

    assert.equal(9, inventory.get_item_count(constants.names.nut));
    assert.equal("blocking", record.mode);
    assert.equal("feed", record.intent);
    assert.equal(1, record.feeder_nibbles_remaining);
    assert.equal(TICK + constants.squirrel_feeder_nibble_interval, record.action_due_tick);
    assert.equal(defines.command.stop, record.entity.commandable!.command!.type);
    // The region counts the nuts in its feeders again.
    let dirty_regions = 0;
    for (const [, region] of storage.regions.get(surface().index)!) if (region.dirty === true) dirty_regions += 1;
    assert.equal(1, dirty_regions);

    perform_step(record);

    assert.equal(8, inventory.get_item_count(constants.names.nut));
    assert_went_home(record);
  });

  it("lets the squirrel eat nuts of every quality, one at a time", () => {
    const [feeder, inventory] = field.place_filled(constants.names.steel_feeder, constants.names.nut, 1, at(4, 0));
    // The base game has this quality besides "normal", so the test needs no other mod.
    assert.equal(2, inventory.insert({ name: constants.names.nut, count: 2, quality: "quality-unknown" }));
    const record = spawn_visitor(feeder, 5);

    for (const eaten of $range(1, 3)) {
      perform_step(record);
      assert.equal(3 - eaten, inventory.get_item_count());
      assert.equal(5 - eaten, record.feeder_nibbles_remaining);
    }
    perform_step(record);

    assert_went_home(record);
  });

  // One name sorts before the name of the nut, the other one after it.
  for (const other_item of ["coal", "wood"]) {
    it(`lets the squirrel eat only the nuts when the feeder also holds ${other_item}`, () => {
      const [feeder, inventory] = field.place_filled(constants.names.steel_feeder, other_item, 3, at(4, 0));
      assert.equal(2, inventory.insert({ name: constants.names.nut, count: 2, quality: "quality-unknown" }));

      perform_step(spawn_visitor(feeder, 2));

      assert.equal(3, inventory.get_item_count(other_item));
      assert.equal(4, inventory.get_item_count());
    });
  }

  it("ends without eating when the time is over", () => {
    const [feeder, inventory] = place_feeder(10);
    const record = spawn_visitor(feeder, 2);
    record.blocking_until_tick = TICK;

    perform_step(record);

    assert.equal(10, inventory.get_item_count(constants.names.nut));
    assert_went_home(record);
  });

  it("ends without eating when the squirrel has no nut left to eat", () => {
    const [feeder, inventory] = place_feeder(10);
    const record = spawn_visitor(feeder, 0);

    perform_step(record);

    assert.equal(10, inventory.get_item_count(constants.names.nut));
    assert_went_home(record);
  });

  it("ends when the feeder is empty", () => {
    const [feeder, inventory] = place_feeder(10);
    const record = spawn_visitor(feeder, 2);
    inventory.clear();

    perform_step(record);

    assert_went_home(record);
  });

  it("ends when the feeder is gone", () => {
    const [feeder] = place_feeder(10);
    const record = spawn_visitor(feeder, 2);
    feeder.destroy();

    perform_step(record);

    assert_went_home(record);
  });
});

describe("squirrels.feeder_visit in the game loop", () => {
  before_each(theft_scene.set_up);
  after_each(theft_scene.tear_down);

  for (const feeder_name of [constants.names.feeder, constants.names.steel_feeder]) {
    it(`lets squirrels visit a stocked ${feeder_name}, eat nuts, and then leave`, () => {
      spawn_forest(18, BELT_ORIGIN);
      const squirrel_id: uint32 = remote.call(
        constants.mod_name,
        "debug_spawn_squirrel",
        surface().index,
        BELT_ORIGIN.x + 6,
        BELT_ORIGIN.y,
      )!;
      const feeder = track_entity(
        surface().create_entity({
          name: feeder_name,
          position: { x: BELT_ORIGIN.x + 9, y: BELT_ORIGIN.y + 1 },
          force: game.forces["player"],
        }),
      )!;

      const inventory = feeder.get_inventory(defines.inventory.chest)!;
      assert.is_not_nil(inventory);
      assert.equal(
        constants.stocked_feeder_threshold,
        inventory.insert({ name: constants.names.nut, count: constants.stocked_feeder_threshold }),
      );

      player().teleport({ x: BELT_ORIGIN.x - 10, y: BELT_ORIGIN.y }, surface());
      // All ticks pass in one call, so the squirrel cannot walk there.
      const squirrel = storage.squirrels.get(squirrel_id)!.entity;
      assert.is_true(squirrel.teleport({ x: feeder.position.x - 1, y: feeder.position.y }));

      remote.call(
        constants.mod_name,
        "debug_advance_squirrel_runtime",
        constants.squirrel_idle_pause_max + constants.squirrel_move_timeout + constants.squirrel_feeder_visit_duration,
      );

      const snapshot: SquirrelSnapshot | undefined = remote.call(
        constants.mod_name,
        "debug_get_squirrel_snapshot",
        squirrel_id,
      );

      assert.is_not_nil(snapshot);
      assert.is_true(inventory.get_item_count(constants.names.nut) < constants.stocked_feeder_threshold);
      assert.is_false(snapshot!.mode === "blocking" && snapshot!.intent === "feed");
    });
  }

  it("lets a pressured squirrel eat at a feeder without carrying anything away", () => {
    const trees = spawn_forest(18, CHEST_ORIGIN);
    remote.call(constants.mod_name, "debug_spawn_squirrel", surface().index, CHEST_ORIGIN.x, CHEST_ORIGIN.y);
    player().teleport({ x: CHEST_ORIGIN.x - 12, y: CHEST_ORIGIN.y }, surface());
    const feeder = track_entity(
      surface().create_entity({
        name: constants.names.feeder,
        position: { x: CHEST_ORIGIN.x + 8, y: CHEST_ORIGIN.y - 4 },
        force: game.forces["player"],
      }),
    )!;
    const inventory = feeder.get_inventory(defines.inventory.chest)!;
    assert.equal(60, inventory.insert({ name: constants.names.nut, count: 60 }));
    theft_scene.fell_trees(trees, 8);
    let carried_anything = false;

    theft_scene.run_real_ticks(
      () => {
        // Squirrels came to the feeder and ate there, but carried nothing away.
        assert.is_true(inventory.get_item_count(constants.names.nut) < 60);
        assert.is_false(carried_anything);
      },
      () => {
        for (const [squirrel_id] of storage.squirrels) {
          const squirrel = squirrels.snapshot(squirrel_id);
          carried_anything = carried_anything || (squirrel !== undefined && squirrel.carrying !== undefined);
        }
      },
    );
  });
});
