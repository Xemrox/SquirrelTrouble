// Behavioral tests for scripts/squirrels/chest_theft.ts.

import type { LuaEntity, LuaPlayer, uint32 } from "factorio:runtime";
import * as cooldowns from "../../scripts/squirrels/cooldowns";
import * as field from "tests.squirrels.field";
import * as constants from "../../scripts/constants";
import * as chest_theft from "../../scripts/squirrels/chest_theft";
import * as squirrels from "../../scripts/squirrels/module";
import * as state_ops from "../../scripts/squirrels/state";
import * as target_ops from "../../scripts/squirrels/target";
import type { SquirrelRecord } from "../../scripts/storage";
import * as scene from "../scene";
import * as theft_scene from "./theft_scene";

const { BELT_POSITION, CHEST_ORIGIN, TICK } = theft_scene;
const { assert_went_home_without_theft, fell_trees, place, run_real_ticks, square_area, start_theft } = theft_scene;
const spawn_forest = scene.spawn_forest;
const surface = scene.surface;
const track_entity = scene.track_entity;

function player(): LuaPlayer {
  return game.players[1]!;
}

function spawn_thief(chest: LuaEntity, count: uint32): SquirrelRecord {
  const record = field.spawn_squirrel(field.at(2, 0), field.at(-6, 0));
  record.target = target_ops.serialize_target(chest, "chest", "iron-plate", count);
  return record;
}

function steal(record: SquirrelRecord): void {
  chest_theft.perform_chest_theft(record, record.entity, field.TICK);
}

function assert_went_home(record: SquirrelRecord): void {
  assert.equal("roam", record.mode);
  assert.is_nil(record.carrying);
  assert.same(field.at(-6, 0), record.destination);
}

describe("squirrels.chest_theft", () => {
  before_each(field.set_up);
  after_each(field.tear_down);

  it("takes nothing when another squirrel of the region stole first", () => {
    const [chest, inventory] = field.place_filled("wooden-chest", "iron-plate", 5);
    const record = spawn_thief(chest, 5);
    const activity = state_ops.get_region_activity(record.surface_index, record.region_x, record.region_y);
    activity.last_theft_tick = field.TICK - 1;

    steal(record);

    assert_went_home(record);
    assert.equal(5, inventory.get_item_count("iron-plate"));
    assert.is_falsy(cooldowns.target_is_on_cooldown(chest, field.TICK));
  });

  it("ends when the chest is gone", () => {
    const [chest] = field.place_filled("wooden-chest", "iron-plate", 5);
    const record = spawn_thief(chest, 5);
    chest.destroy();

    steal(record);

    assert_went_home(record);
  });

  it("takes items of only one quality", () => {
    // The base game has this quality besides "normal", so the test needs no other mod.
    const before: Record<string, uint32> = { normal: 5, "quality-unknown": 5 };
    const chest = field.place("wooden-chest");
    const inventory = chest.get_inventory(defines.inventory.chest)!;
    for (const [quality, count] of pairs(before)) {
      assert.equal(count, inventory.insert({ name: "iron-plate", count, quality }));
    }
    const record = spawn_thief(chest, 8);

    steal(record);

    assert.equal(5, record.carrying!.count);
    before[record.carrying!.quality!] = 0;
    for (const [quality, count] of pairs(before)) {
      assert.equal(count, inventory.get_item_count({ name: "iron-plate", quality }));
    }
  });
});

describe("squirrels.chest_theft of one squirrel at a chest", () => {
  let record: SquirrelRecord;

  before_each(() => {
    theft_scene.set_up();
    [, record] = theft_scene.spawn_squirrel();
  });

  after_each(theft_scene.tear_down);

  it("ends when the item left the chest before the squirrel arrived", () => {
    const chest = place("wooden-chest", BELT_POSITION);
    assert.equal(5, chest.insert({ name: "wood", count: 5 }));

    start_theft(record, "approach", target_ops.serialize_target(chest, "chest", "iron-plate", 1));
    squirrels.on_tick(TICK);

    assert_went_home_without_theft(record);
    assert.equal(5, chest.get_item_count("wood"));
    assert.is_falsy(cooldowns.target_is_on_cooldown(chest, TICK));
  });

  it("ends when an old save sent the squirrel to steal from a forest stash", () => {
    const stash = place(constants.names.stash, BELT_POSITION);
    assert.equal(5, stash.insert({ name: "iron-plate", count: 5 }));

    start_theft(record, "approach", target_ops.serialize_target(stash, "chest", "iron-plate", 3));
    squirrels.on_tick(TICK);

    assert_went_home_without_theft(record);
    assert.equal(5, stash.get_item_count("iron-plate"));
    assert.is_falsy(cooldowns.target_is_on_cooldown(stash, TICK));
  });

  it("puts the chest on cooldown and makes the squirrel wait", () => {
    const chest = place("wooden-chest", BELT_POSITION);
    assert.equal(5, chest.insert({ name: "iron-plate", count: 5 }));
    start_theft(record, "approach", target_ops.serialize_target(chest, "chest", "iron-plate", 3));

    squirrels.on_tick(TICK);

    assert.equal(3, record.carrying!.count);
    assert.equal("retreat", record.mode);
    assert.is_true(cooldowns.target_is_on_cooldown(chest, TICK));
    assert.is_false(cooldowns.theft_is_available(record, TICK));
  });
});

function start_container_scenario(
  name: string,
  trees_to_fell: uint32,
  on_finished: (remaining: uint32) => void,
  quality?: string,
  each_tick?: (remaining: uint32) => void,
): void {
  const trees = spawn_forest(18, CHEST_ORIGIN);
  remote.call(constants.mod_name, "debug_spawn_squirrel", surface().index, CHEST_ORIGIN.x, CHEST_ORIGIN.y);
  player().teleport({ x: CHEST_ORIGIN.x - 12, y: CHEST_ORIGIN.y }, surface());
  const container = track_entity(
    surface().create_entity({
      name,
      position: { x: CHEST_ORIGIN.x + 8, y: CHEST_ORIGIN.y - 4 },
      force: game.forces["player"],
    }),
  )!;
  const inventory = container.get_inventory(defines.inventory.chest)!;
  assert.equal(80, inventory.insert({ name: "iron-gear-wheel", count: 80, quality }));
  fell_trees(trees, trees_to_fell);

  run_real_ticks(
    () => {
      on_finished(inventory.get_item_count("iron-gear-wheel"));
    },
    each_tick &&
      (() => {
        each_tick(inventory.get_item_count("iron-gear-wheel"));
      }),
  );
}

tags("slow_other");
describe("squirrels.chest_theft in the game loop", () => {
  before_each(theft_scene.set_up);
  after_each(theft_scene.tear_down);

  it("rate-limits chest theft per squirrel and per region", () => {
    // One chest per squirrel, at the same distance, so that both arrive together.
    const offsets = [
      { x: -8, y: -4 },
      { x: 10, y: 6 },
    ];
    for (const offset of offsets) {
      const chest = track_entity(
        surface().create_entity({
          name: "wooden-chest",
          position: { x: CHEST_ORIGIN.x + offset.x, y: CHEST_ORIGIN.y + offset.y },
          force: game.forces["player"],
        }),
      )!;
      chest.insert({ name: "iron-gear-wheel", count: 80 });
    }
    theft_scene.spawn_pressured_pair(CHEST_ORIGIN);
    theft_scene.expect_rate_limited_thefts();
  });

  it("leaves chests alone while the habitat pressure is low", () => {
    start_container_scenario("wooden-chest", 0, (remaining) => {
      assert.equal(80, remaining);
    });
  });

  it("steals from a chest under high habitat pressure and stashes the loot", () => {
    start_container_scenario("wooden-chest", 8, (remaining) => {
      assert.equal(0, remaining);
      assert.equal(80, theft_scene.stolen_total(CHEST_ORIGIN, "iron-gear-wheel"));
    });
  });

  // The same place and pressure as in the test before, where a squirrel empties a chest.
  it("leaves a forest stash alone under high habitat pressure", () => {
    let fewest = 80;
    start_container_scenario(
      constants.names.stash,
      8,
      () => {
        assert.equal(80, fewest);
      },
      undefined,
      (remaining) => {
        // A squirrel can bring its loot back, so the last tick is not enough.
        fewest = math.min(fewest, remaining);
      },
    );
  });

  it("keeps the quality of loot from a chest until it is in the stash", () => {
    const quality = "quality-unknown";
    start_container_scenario(
      "wooden-chest",
      8,
      () => {
        let stashed = 0;
        for (const stash of surface().find_entities_filtered({
          area: square_area(CHEST_ORIGIN, 64),
          name: constants.names.stash,
        })) {
          stashed += stash.get_inventory(defines.inventory.chest)!.get_item_count({ name: "iron-gear-wheel", quality });
        }
        assert.equal(80, stashed);
      },
      quality,
    );
  });
});
