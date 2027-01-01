// Behavioral tests for scripts/selection/all_views.ts: what a player sees after the selection changed.

import type { LuaEntity, LuaPlayer } from "factorio:runtime";
import * as constants from "../../scripts/constants";
import { update_for_player } from "../../scripts/selection/all_views";
import * as feeder from "../../scripts/selection/feeder";
import * as selection from "../../scripts/selection/module";
import * as survey from "../../scripts/selection/survey";
import { set_up, surface, tear_down } from "../scene";

const ORIGIN = { x: 3400, y: 3000 };

describe("selection.all_views submodule", () => {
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

  function build(name: string, x_offset: number): LuaEntity {
    const entity = surface().create_entity({
      name,
      position: { x: ORIGIN.x + x_offset, y: ORIGIN.y },
      force: player.force,
    });
    assert.is_not_nil(entity);
    return entity!;
  }

  it("shows the view of the selected entity, and removes the view of the one before", () => {
    const station = build(constants.names.survey_station, -8);
    const nut_feeder = build(constants.names.feeder, 8);

    player.selected = station;
    update_for_player(player, game.tick);
    assert.is_not_nil(survey.state(player.index));
    assert.is_nil(feeder.state(player.index));

    player.selected = nut_feeder;
    update_for_player(player, game.tick);
    assert.is_nil(survey.state(player.index));
    assert.is_not_nil(feeder.state(player.index));
  });
});
