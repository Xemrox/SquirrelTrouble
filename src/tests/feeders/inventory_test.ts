// Behavioral tests for scripts/feeders/inventory.ts. is_feeder_name,
// is_stocked and shows_nuts are pure threshold helpers; get_inventory /
// get_nut_count read live entity
// inventories, so a real feeder entity is created for the inventory-backed
// assertions. The stock thresholds drive whether a region counts a feeder, so
// their exact boundaries are pinned here.

import type { LuaEntity, LuaInventory, MapPosition } from "factorio:runtime";
import { set_up, surface, tear_down } from "../scene";
import * as constants from "../../scripts/constants";
import * as inventory_ops from "../../scripts/feeders/inventory";

const ORIGIN = { x: 1100, y: 1100 };

function new_feeder(name: string = constants.names.feeder, position: MapPosition = ORIGIN): LuaEntity {
  const entity = surface().create_entity({ name, position, force: "player" });
  assert.is_not_nil(entity);
  return entity!;
}

describe("feeders.inventory submodule", () => {
  before_each(() => {
    set_up(ORIGIN);
  });

  after_each(tear_down);

  it("recognizes the name of every feeder tier and rejects others", () => {
    assert.is_true(inventory_ops.is_feeder_name(constants.names.feeder));
    assert.is_true(inventory_ops.is_feeder_name(constants.names.steel_feeder));
    assert.is_falsy(inventory_ops.is_feeder_name(constants.names.nut_tree));
    assert.is_falsy(inventory_ops.is_feeder_name("nonexistent-entity"));
  });

  it("treats a feeder as stocked only at the stocked threshold", () => {
    const threshold = constants.stocked_feeder_threshold;
    assert.is_falsy(inventory_ops.is_stocked(threshold - 1));
    assert.is_true(inventory_ops.is_stocked(threshold));
    assert.is_true(inventory_ops.is_stocked(threshold + 5));
  });

  it("shows the nuts only at the visual stock threshold", () => {
    const threshold = constants.feeder_visual_stock_threshold;
    assert.is_falsy(inventory_ops.shows_nuts(threshold - 1));
    assert.is_true(inventory_ops.shows_nuts(threshold));
  });

  it("reads the nut count from a live feeder inventory", () => {
    const feeder = new_feeder();
    assert.equal(0, inventory_ops.get_nut_count(feeder));

    const inventory = inventory_ops.get_inventory(feeder)!;
    inventory.insert({ name: constants.names.nut, count: 13 });
    assert.equal(13, inventory_ops.get_nut_count(feeder));
  });

  it("counts a nut of any quality as one nut, but no other item", () => {
    const feeder = new_feeder(constants.names.steel_feeder);
    const inventory = inventory_ops.get_inventory(feeder)!;
    // The base game has this quality besides "normal", so the test needs no other mod.
    assert.equal(4, inventory.insert({ name: constants.names.nut, count: 4, quality: "quality-unknown" }));
    assert.equal(3, inventory.insert({ name: constants.names.nut, count: 3 }));
    assert.equal(7, inventory_ops.get_nut_count(feeder));

    inventory.clear();
    assert.equal(2, inventory.insert({ name: "wood", count: 2 }));
    assert.equal(0, inventory_ops.get_nut_count(feeder));
  });

  it("takes no nut from an entity without a nut or without an inventory", () => {
    const feeder = new_feeder();
    inventory_ops.get_inventory(feeder)!.insert({ name: "wood", count: 2 });
    const pole = new_feeder("small-electric-pole", { x: ORIGIN.x + 4, y: ORIGIN.y });

    assert.is_false(inventory_ops.remove_nut(feeder));
    assert.is_false(inventory_ops.remove_nut(pole));
    assert.equal(2, feeder.get_item_count("wood"));
  });

  describe("with an inventory that is gone", () => {
    const changeable: { get_inventory: (this: void, entity: LuaEntity) => LuaInventory | undefined } = inventory_ops;
    const real_get_inventory = changeable.get_inventory;

    after_each(() => {
      changeable.get_inventory = real_get_inventory;
    });

    it("counts no nuts", () => {
      const feeder = new_feeder();
      const gone = game.create_inventory(1);
      gone.destroy();
      changeable.get_inventory = () => gone;

      assert.equal(0, inventory_ops.get_nut_count(feeder));
    });
  });

  it("gives steel feeders double the nut capacity of the wooden feeder", () => {
    const wooden = new_feeder(constants.names.feeder);
    const steel = new_feeder(constants.names.steel_feeder, { x: ORIGIN.x + 4, y: ORIGIN.y });
    const wooden_inventory = wooden.get_inventory(defines.inventory.chest)!;
    const steel_inventory = steel.get_inventory(defines.inventory.chest)!;

    assert.equal(100, wooden_inventory.insert({ name: constants.names.nut, count: 200 }));
    assert.equal(200, steel_inventory.insert({ name: constants.names.nut, count: 200 }));
  });
});
