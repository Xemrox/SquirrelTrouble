// Behavioral tests for scripts/feeders/records.ts: how the record of one feeder follows its nuts.
// The group has the name of the one in module_test.ts, so that the names of the tests stay the same.

import type { LuaEntity } from "factorio:runtime";
import * as scene from "../scene";
import * as constants from "../../scripts/constants";
import * as feeders from "../../scripts/feeders/module";
import * as records from "../../scripts/feeders/records";
import * as regions from "../../scripts/regions/module";

const ORIGIN = { x: 1200, y: 1200 };
const NUT = constants.names.nut;

function new_feeder(): LuaEntity {
  const entity = scene.surface().create_entity({ name: constants.names.feeder, position: ORIGIN, force: "player" });
  assert.is_not_nil(entity);
  return entity!;
}

describe("feeders.module tracking", () => {
  before_each(() => {
    scene.set_up(ORIGIN);
  });

  after_each(scene.tear_down);

  it("sync_entity marks the region dirty when an empty feeder is refilled", () => {
    const feeder = new_feeder();
    feeders.register(feeder);
    const region = regions.mark_dirty(scene.surface().index, ORIGIN);
    region.dirty = false;
    feeder.get_inventory(defines.inventory.chest)!.insert({ name: NUT, count: constants.stocked_feeder_threshold });

    const [, , stocked_changed] = records.sync_entity(feeder);

    assert.is_true(stocked_changed);
    assert.is_true(region.dirty);
  });

  it("sync_entity leaves the region alone while an empty feeder stays below the stock threshold", () => {
    const feeder = new_feeder();
    feeders.register(feeder);
    const region = regions.mark_dirty(scene.surface().index, ORIGIN);
    region.dirty = false;
    feeder.insert({ name: NUT, count: constants.stocked_feeder_threshold - 1 });

    const [entity, changed_visual, changed_stocked] = records.sync_entity(feeder);

    assert.equal(feeder, entity);
    assert.is_true(changed_visual);
    assert.is_false(changed_stocked);
    assert.is_false(region.dirty);
  });

  it("sync_entity adds the record of a feeder that has none", () => {
    const feeder = new_feeder();
    feeder.insert({ name: NUT, count: constants.stocked_feeder_threshold });

    const [, changed_visual, changed_stocked] = records.sync_entity(feeder);

    assert.is_true(changed_visual);
    assert.is_false(changed_stocked);
    assert.is_true(storage.feeders.get(feeder.unit_number!)!.stocked);
  });
});
