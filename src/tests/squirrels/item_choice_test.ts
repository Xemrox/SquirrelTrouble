// Behavioral tests for scripts/squirrels/item_choice.ts: how desirable an item is,
// and which item a squirrel takes from a belt, chest, or feeder.

import type { LuaEntity, uint32 } from "factorio:runtime";
import * as constants from "../../scripts/constants";
import * as item_choice from "../../scripts/squirrels/item_choice";
import type { SquirrelIntent, SquirrelState, SquirrelTarget } from "../../scripts/storage";
import { set_up, spawn_forest, surface, tear_down, track_entity } from "../scene";

const BELT_ORIGIN = { x: 1360, y: 144 };

describe("squirrels.item_choice", () => {
  before_each(() => {
    set_up(BELT_ORIGIN);
  });
  after_each(tear_down);

  it("lets calm squirrels choose nearby empty belts for passive sitting", () => {
    spawn_forest(18, BELT_ORIGIN);
    const squirrel_id: uint32 = remote.call(
      constants.mod_name,
      "debug_spawn_squirrel",
      surface().index,
      BELT_ORIGIN.x + 6,
      BELT_ORIGIN.y,
    );
    const belt = track_entity(
      surface().create_entity({
        name: "transport-belt",
        position: { x: BELT_ORIGIN.x + 8, y: BELT_ORIGIN.y },
        direction: defines.direction.east,
        force: game.forces.player,
      }),
    );

    assert.is_number(squirrel_id);
    assert.is_not_nil(belt);

    const target: { state: SquirrelState; local_target: SquirrelTarget; local_intent: SquirrelIntent } = remote.call(
      constants.mod_name,
      "debug_get_squirrel_target",
      squirrel_id,
    );

    assert.equal("calm", target.state);
    assert.is_table(target.local_target);
    assert.equal("belt", target.local_target.target_type);
    assert.equal("inspect", target.local_intent);
  });
});

describe("squirrels.item_choice rules", () => {
  const BELT_POSITION = { x: BELT_ORIGIN.x + 0.5, y: BELT_ORIGIN.y + 0.5 };

  before_each(() => {
    set_up(BELT_ORIGIN);
  });
  after_each(tear_down);

  function place(name: string): LuaEntity {
    const entity = track_entity(surface().create_entity({ name, position: BELT_POSITION, force: "player" }));
    assert.is_not_nil(entity);
    return entity!;
  }

  /** The first item goes on the first line, and the second one on the second line. */
  function place_belt(item_names: string[]): LuaEntity {
    const belt = place("transport-belt");
    let line_index = 0;
    for (const item_name of item_names) {
      line_index += 1;
      assert.is_true(belt.get_transport_line(line_index).insert_at(0.5, { name: item_name, count: 1 }));
    }
    return belt;
  }

  it("adds up a bonus for each thing that squirrels like about an item", () => {
    const bonuses: Record<string, number> = {
      "stone-brick": 5 + 5,
      "raw-fish": 5 + 75 + 5,
      [constants.names.nut]: 5 + 75 + 5,
      "automation-science-pack": 5 + 60 + 30 + 10,
      "electronic-circuit": 5 + 45 + 10,
      "speed-module": 5 + 45 + 2.5,
      "steel-plate": 5 + 25 + 5,
      "copper-plate": 5 + 25 + 5,
      "iron-gear-wheel": 5 + 25 + 20 + 5,
      "iron-stick": 5 + 25 + 20 + 5,
      wood: 5 + 20 + 15 + 5,
      coal: 5 + 20 + 15 + 2.5,
    };
    for (const [item_name, expected] of pairs(bonuses)) {
      assert.equal(expected, item_choice.item_desirability(item_name), item_name);
    }
  });

  it("takes the most desirable item from a belt and remembers its line", () => {
    const target = item_choice.choose_item(place_belt(["stone-brick", "automation-science-pack"]), "belt")!;

    assert.equal("automation-science-pack", target.item_name);
    assert.equal(2, target.line_index);
    assert.equal(1, target.count);
  });

  it("takes a much more desirable item instead of the preferred one", () => {
    const belt = place_belt(["automation-science-pack", "stone-brick"]);

    assert.equal("automation-science-pack", item_choice.choose_item(belt, "belt", "stone-brick")!.item_name);
  });

  it("offers an empty belt only to a squirrel that wants to sit", () => {
    const belt = place_belt([]);

    assert.is_nil(item_choice.choose_item(belt, "belt", undefined, false));
    const target = item_choice.choose_item(belt, "belt", undefined, true)!;
    assert.equal(belt, target.entity);
    assert.is_nil(target.item_name);
  });

  it("takes the most desirable item from a chest", () => {
    const chest = place("wooden-chest");
    chest.insert({ name: "stone-brick", count: 9 });
    chest.insert({ name: "automation-science-pack", count: 3 });
    chest.insert({ name: "wood", count: 7 });

    const target = item_choice.choose_item(chest, "chest")!;

    assert.equal("automation-science-pack", target.item_name);
    assert.equal(3, target.count);
  });

  it("treats neither a feeder nor a belt as a chest", () => {
    const feeder = place(constants.names.feeder);
    assert.equal(5, feeder.insert({ name: constants.names.nut, count: 5 }));
    assert.is_nil(item_choice.choose_item(feeder, "chest"));
    feeder.destroy();

    assert.is_nil(item_choice.choose_item(place_belt(["wood"]), "chest"));
  });

  it("offers a feeder only when it holds a nut, of any quality", () => {
    const feeder = place(constants.names.steel_feeder);
    assert.equal(1, feeder.insert({ name: "wood", count: 1 }));
    assert.is_nil(item_choice.choose_item(feeder, "feeder"));

    // The base game has this quality besides "normal", so the test needs no other mod.
    assert.equal(1, feeder.insert({ name: constants.names.nut, count: 1, quality: "quality-unknown" }));
    const target = item_choice.choose_item(feeder, "feeder")!;
    assert.equal(feeder, target.entity);
    assert.equal(constants.names.nut, target.item_name);
  });

  it("does not treat a forest stash as a chest", () => {
    const stash = place(constants.names.stash);
    assert.equal(5, stash.insert({ name: "iron-plate", count: 5 }));

    assert.is_nil(item_choice.choose_item(stash, "chest"));
  });

  it("treats a chest neither as a feeder nor as a belt", () => {
    const chest = place("wooden-chest");
    assert.equal(5, chest.insert({ name: constants.names.nut, count: 5 }));

    assert.is_nil(item_choice.choose_item(chest, "feeder"));
    assert.is_nil(item_choice.choose_item(chest, "belt", undefined, true));
  });

  it("takes the first one of equally desirable items", () => {
    const belt = place_belt(["iron-plate", "copper-plate"]);
    assert.equal("iron-plate", item_choice.choose_item(belt, "belt")!.item_name);
    belt.destroy();

    const chest = place("wooden-chest");
    chest.insert({ name: "iron-plate", count: 5 });
    chest.insert({ name: "copper-plate", count: 5 });
    const [first] = chest.get_inventory(defines.inventory.chest)!.get_contents();
    assert.equal(first!.name, item_choice.choose_item(chest, "chest")!.item_name);
  });

  it("takes an item from a storage chest", () => {
    const chest = place("storage-chest");
    assert.equal(5, chest.insert({ name: "wood", count: 5 }));

    assert.equal("wood", item_choice.choose_item(chest, "chest")!.item_name);
  });

  it("takes no nut from a feeder when it does not want to eat there", () => {
    const feeder = place(constants.names.feeder);
    assert.equal(5, feeder.insert({ name: constants.names.nut, count: 5 }));

    assert.is_nil(item_choice.choose_item(feeder, "stash"));
  });
});
