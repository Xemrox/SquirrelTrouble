// Behavioral tests for scripts/feeders/nut_overlay.ts: filling and emptying keeps the entity and toggles a drawing.

import type { LuaEntity, uint32 } from "factorio:runtime";
import * as scene from "../scene";
import * as constants from "../../scripts/constants";
import * as feeders from "../../scripts/feeders/module";
import * as nut_overlay from "../../scripts/feeders/nut_overlay";

const ORIGIN = { x: 1200.5, y: 1200.5 };

function drawings(): uint32 {
  return rendering.get_all_objects(constants.mod_name).length;
}

describe("feeder nut overlay", () => {
  let before: uint32;

  before_each(() => {
    scene.set_up(ORIGIN);
    before = drawings();
  });

  after_each(scene.tear_down);

  for (const name of [constants.names.feeder, constants.names.steel_feeder]) {
    function filled_feeder(): LuaEntity {
      const feeder = scene.surface().create_entity({ name, position: ORIGIN, force: "player", raise_built: true })!;
      feeder.insert({ name: constants.names.nut, count: 1 });
      feeders.sync_registered();
      return feeder;
    }

    it("keeps the entity and toggles the drawing: " + name, () => {
      const feeder = filled_feeder();
      const unit_number = feeder.unit_number;
      assert.is_true(feeder.valid);
      assert.equal(before + 1, drawings());
      assert.equal(0, feeders.sync_registered());
      feeders.rebuild_tracking();
      feeders.sync_registered();
      assert.equal(before + 1, drawings());

      feeder.get_inventory(defines.inventory.chest)!.clear();
      feeders.sync_registered();

      assert.is_true(feeder.valid);
      assert.equal(name, feeder.name);
      assert.equal(unit_number, feeder.unit_number);
      assert.equal(before, drawings());
    });

    it("draws the nuts in the layer of the feeder: " + name, () => {
      const feeder = filled_feeder();

      assert.equal("object", storage.feeders.get(feeder.unit_number!)!.nuts_drawing!.render_layer);
    });

    it("removes the old drawing when the records of one surface are rebuilt: " + name, () => {
      filled_feeder();

      feeders.rebuild_tracking(scene.surface().index);

      assert.equal(before, drawings());
      feeders.sync_registered();
      assert.equal(before + 1, drawings());
    });

    it("removes the drawing when the feeder is mined: " + name, () => {
      const feeder = filled_feeder();
      assert.equal(before + 1, drawings());

      assert.is_true(game.players[1]!.mine_entity(feeder, true));

      assert.is_false(feeder.valid);
      assert.equal(before, drawings());
      assert.equal(0, table_size(storage.feeders));
    });

    it("removes the drawing when it drops the record of a moved feeder: " + name, () => {
      const feeder = filled_feeder();

      assert.is_true(feeder.teleport({ x: ORIGIN.x + 3, y: ORIGIN.y }));
      feeders.sync_registered();

      assert.equal(before, drawings());
      assert.is_nil(storage.feeders.get(feeder.unit_number!));
    });

    it("draws the nuts of the right feeder when another one takes the place of a moved one: " + name, () => {
      const moved = filled_feeder();
      assert.is_true(moved.teleport({ x: ORIGIN.x + 3, y: ORIGIN.y }));
      const feeder = filled_feeder();
      feeders.sync_registered();

      assert.equal(before + 1, drawings());
      assert.equal(1, table_size(storage.feeders));
      const { target } = storage.feeders.get(feeder.unit_number!)!.nuts_drawing!;
      assert.equal(feeder, "entity" in target ? target.entity : undefined);
      moved.destroy();
      feeder.destroy();
      assert.equal(before, drawings());
    });
  }

  it("names an entity that has no picture of the nuts", () => {
    const chest = scene.surface().create_entity({ name: "wooden-chest", position: ORIGIN, force: "player" })!;
    const record = { surface_index: chest.surface.index, position: ORIGIN, nut_count: 1, stocked: false };

    const [ok, message] = pcall(nut_overlay.sync, record, chest, true);

    assert.is_false(ok);
    assert.is_not_nil(string.find(tostring(message), "No picture of the nuts for wooden-chest", 1, true)[0]);
    assert.equal(before, drawings());
  });
});
