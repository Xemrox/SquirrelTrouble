// Behavioral tests for scripts/selection/feeder.ts: the feeder overlay that shows a player the protection radius of a
// selected feeder.

import type { LuaPlayer } from "factorio:runtime";
import { set_up, surface, tear_down } from "tests.scene";
import * as constants from "../../scripts/constants";
import * as feeders from "../../scripts/feeders/module";
import type { FeederSelectionState } from "../../scripts/selection/feeder";
import * as selection from "../../scripts/selection/module";

const ORIGIN = { x: 1500, y: 1500 };

function player(): LuaPlayer {
  return game.players[1]!;
}

describe("selection feeder overlay", () => {
  before_each(() => {
    set_up(ORIGIN);
  });

  after_each(() => {
    selection.feeder.clear(player().index);
    tear_down();
  });

  it("draws the overlay with the radius that the protection check uses", () => {
    const feeder = surface().create_entity({
      name: constants.names.steel_feeder,
      position: ORIGIN,
      force: game.forces.player,
    });
    assert.is_not_nil(feeder);
    assert.equal(20, feeder!.get_inventory(defines.inventory.chest)!.insert({ name: constants.names.nut, count: 20 }));

    selection.feeder.show(player(), feeder!, game.tick);
    const overlay = selection.feeder.state(player().index);

    assert.is_table(overlay);
    assert.equal(feeders.protection_radius(feeder!.name), overlay!.radius);
  });

  it("draws both circles with the protection radius, in green only when the feeder is stocked", () => {
    const feeder = surface().create_entity({
      name: constants.names.feeder,
      position: ORIGIN,
      force: game.forces.player,
    })!;

    function check_circles(is_green: boolean): void {
      const { render_ids } = selection.feeder.show(player(), feeder, game.tick)!;
      assert.equal(2, render_ids.length);
      for (const render_id of render_ids) {
        const circle = rendering.get_object_by_id(render_id)!;
        assert.equal(feeders.protection_radius(feeder.name), circle.radius);
        const { r, g } = circle.color;
        assert.is_true(is_green ? g! > r! : r! > g!);
      }
      assert.is_true(rendering.get_object_by_id(render_ids[0]!)!.filled);
      const outline = rendering.get_object_by_id(render_ids[1]!)!;
      assert.is_false(outline.filled);
      assert.equal(2, outline.width);
    }

    check_circles(false);
    feeder
      .get_inventory(defines.inventory.chest)!
      .insert({ name: constants.names.nut, count: constants.stocked_feeder_threshold });
    check_circles(true);
  });

  it("shows and clears the feeder protection-radius overlay for the selecting player", () => {
    const feeder = surface().create_entity({
      name: constants.names.feeder,
      position: ORIGIN,
      force: game.forces.player,
    })!;
    const inventory = feeder.get_inventory(defines.inventory.chest);

    assert.is_not_nil(inventory);
    assert.equal(
      constants.stocked_feeder_threshold,
      inventory!.insert({ name: constants.names.nut, count: constants.stocked_feeder_threshold }),
    );

    const shown: FeederSelectionState | undefined = remote.call(
      constants.mod_name,
      "debug_show_feeder_overlay",
      player().index,
      surface().index,
      feeder.position.x,
      feeder.position.y,
    );
    const overlay: FeederSelectionState | undefined = remote.call(
      constants.mod_name,
      "debug_get_feeder_overlay_state",
      player().index,
    );

    assert.is_table(shown);
    assert.is_true(shown!.stocked);
    assert.is_table(overlay);
    assert.is_true(overlay!.stocked);
    assert.equal(constants.squirrel_feeder_protection_radius, overlay!.radius);
    assert.equal(2, overlay!.render_count);

    assert.is_true(remote.call(constants.mod_name, "debug_clear_feeder_overlay", player().index));
    assert.is_nil(remote.call(constants.mod_name, "debug_get_feeder_overlay_state", player().index));
  });
});
