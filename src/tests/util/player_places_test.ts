// Behavioral tests for scripts/util/player_places.ts. The real player is moved
// and switched to remote view on a second surface.

import type { LuaPlayer, LuaSurface, MapPosition } from "factorio:runtime";
import { surface } from "tests.scene";
import * as player_places from "../../scripts/util/player_places";

const ENGINEER = { x: -5200, y: -5200 };
const VIEW = { x: -5100, y: -5250 };

describe("util.player_places submodule", () => {
  let player: LuaPlayer;
  let start_position: MapPosition;
  let start_surface: LuaSurface;
  let other_surface: LuaSurface;

  before_each(() => {
    player = game.players[1]!;
    start_position = player.physical_position;
    start_surface = player.physical_surface;
    other_surface = game.create_surface(`player-places-test-${game.tick}`);
    player.teleport(ENGINEER, surface());
  });

  after_each(() => {
    player.exit_remote_view();
    player.teleport(start_position, start_surface);
    game.delete_surface(other_surface);
  });

  it("returns only the place of the engineer outside remote view", () => {
    const places = player_places.active();

    assert.equal(1, places.length);
    assert.equal(player.index, places[0]!.key);
    assert.equal(surface().index, places[0]!.surface.index);
    assert.same(ENGINEER, places[0]!.position);
  });

  it("adds the place of the map view in remote view", () => {
    player.set_controller({ type: defines.controllers.remote, surface: other_surface, position: VIEW });

    const places = player_places.active();

    assert.equal(2, places.length);
    assert.equal(player.index, places[0]!.key);
    assert.equal(surface().index, places[0]!.surface.index);
    assert.same(ENGINEER, places[0]!.position);
    assert.equal(`${player.index}:view`, places[1]!.key);
    assert.equal(other_surface.index, places[1]!.surface.index);
    assert.same(VIEW, places[1]!.position);
  });
});
