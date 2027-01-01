// Behavioral tests for scripts/selection/module.ts: when the overlays of the selection are refreshed.

import type { LuaEntity, LuaPlayer, uint32 } from "factorio:runtime";
import * as squirrels_debug from "../../scripts/squirrels/debug";
import * as squirrels from "../../scripts/squirrels/module";
import { set_up, surface, tear_down } from "../scene";
import * as constants from "../../scripts/constants";
import { run_due } from "../../scripts/repeating_jobs";
import * as runtime from "../../scripts/runtime";
import * as selection_debug from "../../scripts/selection/debug";
import * as selection from "../../scripts/selection/module";

const ORIGIN = { x: 3400, y: 3000 };

describe("selection refresh", () => {
  let player: LuaPlayer;

  before_each(() => {
    selection.reset();
    set_up(ORIGIN);
    player = game.players[1]!;
  });

  after_each(() => {
    remove_field(player, "selected");
    selection.reset();
    tear_down();
  });

  it("refreshes the overlays only at the interval", () => {
    const interval = constants.survey_overlay_refresh_interval;
    const station = surface().create_entity({
      name: constants.names.survey_station,
      position: ORIGIN,
      force: player.force,
    });
    assert.is_not_nil(station);
    player.selected = station!;
    selection_debug.update_for_player(player, interval);
    station!.energy = 60000;

    function powered_after_refresh(tick: uint32): boolean | undefined {
      run_due(runtime.jobs, tick);
      return selection_debug.survey.state(player.index)!.powered;
    }

    assert.is_false(powered_after_refresh(2 * interval - 1));
    assert.is_false(powered_after_refresh(2 * interval + 1));
    assert.is_true(powered_after_refresh(3 * interval));
  });

  it("forgets everything that a player sees, and the held squirrel, in a reset", () => {
    function spawn(name: string, x_offset: number): LuaEntity {
      const entity = surface().create_entity({
        name,
        position: { x: ORIGIN.x + x_offset, y: ORIGIN.y },
        force: player.force,
      });
      assert.is_not_nil(entity);
      return entity!;
    }
    const squirrel = squirrels.entity_for_squirrel_id(
      squirrels_debug.debug_spawn_squirrel(surface().index, ORIGIN, game.tick),
    )!;
    selection_debug.survey.show(player, spawn(constants.names.survey_station, -8), game.tick);
    selection_debug.feeder.show(player, spawn(constants.names.feeder, 8), game.tick);
    selection_debug.squirrel.show(player, squirrel, game.tick);
    storage.squirrel_selection_locks.set(player.index, {
      surface_index: squirrel.surface.index,
      expires_tick: game.tick,
      next_refresh_tick: game.tick,
    });

    selection.reset();

    for (const view of [selection_debug.survey, selection_debug.feeder, selection_debug.squirrel])
      assert.is_nil(view.state(player.index));
    assert.same([], player.gui.left.children_names);
    assert.is_nil(selection_debug.squirrel.lock_state(player.index));
  });

  it("does not fail without a player", () => {
    selection_debug.update_for_player(undefined, game.tick);
  });
});
