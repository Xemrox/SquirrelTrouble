// Behavioral tests for scripts/squirrels/position.ts. The distance checks use
// the real player, who is moved and switched to remote view.

import type { LuaEntity, LuaPlayer, LuaSurface, MapPosition } from "factorio:runtime";
import { surface } from "tests.scene";
import * as position_ops from "../../scripts/squirrels/position";

const ENGINEER = { x: -5200, y: -5200 };

/** A stand-in for a squirrel at the origin. */
function squirrel_at_origin(): LuaEntity {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the tested code reads only the position
  return { position: { x: 0, y: 0 } } as LuaEntity;
}

function respects_buffer(x: number): boolean {
  return position_ops.position_respects_player_buffer(surface().index, { x, y: -5200 }, 12);
}

describe("squirrels.position submodule", () => {
  it("copies a position, so that later changes to the original do not reach the copy", () => {
    const original = { x: -5200.5, y: 17.25 };

    const copy = position_ops.clone(original);
    original.x = 0;
    original.y = 0;

    assert.same({ x: -5200.5, y: 17.25 }, copy);
  });

  it("gives positions within the same tenth of a tile the same key", () => {
    assert.equal("12:-35", position_ops.round_key({ x: 1.2, y: -3.5 }));
    assert.equal("12:-35", position_ops.round_key({ x: 1.16, y: -3.54 }));
    assert.equal("12:-35", position_ops.round_key({ x: 1.24, y: -3.46 }));
    assert.equal("13:-34", position_ops.round_key({ x: 1.26, y: -3.44 }));
  });

  it("moves a position by a distance along an angle", () => {
    const east = position_ops.with_offset({ x: 10, y: 20 }, 0, 4);
    assert.near(14, east.x, 0.0001);
    assert.near(20, east.y, 0.0001);

    const south = position_ops.with_offset({ x: 10, y: 20 }, math.pi / 2, 4);
    assert.near(10, south.x, 0.0001);
    assert.near(24, south.y, 0.0001);

    const diagonal = position_ops.with_offset({ x: 10, y: 20 }, math.pi / 6, 4);
    assert.near(13.4641, diagonal.x, 0.0001);
    assert.near(22, diagonal.y, 0.0001);
  });

  it("counts a position as reached within 1.4 tiles", () => {
    const squirrel = squirrel_at_origin();

    assert.is_true(position_ops.reached_position(squirrel, { x: 0, y: 0 }));
    assert.is_true(position_ops.reached_position(squirrel, { x: 1.39, y: 0 }));
    assert.is_false(position_ops.reached_position(squirrel, { x: 0, y: 1.41 }));
  });

  it("counts a position as reached up to and including a given distance", () => {
    const squirrel = squirrel_at_origin();

    assert.is_true(position_ops.reached_position(squirrel, { x: 3, y: 4 }, 5));
    assert.is_false(position_ops.reached_position(squirrel, { x: 3, y: 4.1 }, 5));
    assert.is_false(position_ops.reached_position(squirrel, { x: 1, y: 0 }, 0.5));
  });

  describe("near players", () => {
    let player: LuaPlayer;
    let start_position: MapPosition;
    let start_surface: LuaSurface;
    let other_surface: LuaSurface;

    function view_from(view_surface: LuaSurface, position: MapPosition): void {
      player.set_controller({ type: defines.controllers.remote, surface: view_surface, position });
    }

    before_each(() => {
      player = game.players[1]!;
      start_position = player.physical_position;
      start_surface = player.physical_surface;
      other_surface = game.create_surface(`squirrel-position-test-${game.tick}`);
      player.teleport(ENGINEER, surface());
    });

    after_each(() => {
      player.exit_remote_view();
      player.teleport(start_position, start_surface);
      game.delete_surface(other_surface);
    });

    it("measures the squared distance to the nearer of the engineer and the map view", () => {
      view_from(surface(), { x: -5180, y: -5200 });

      // 3 and 4 tiles from the engineer, then 3 and 4 tiles from the map view
      assert.equal(25, position_ops.nearest_player_distance_squared(surface().index, { x: -5197, y: -5196 }));
      assert.equal(25, position_ops.nearest_player_distance_squared(surface().index, { x: -5183, y: -5196 }));
    });

    it("measures only to places on the same surface", () => {
      assert.is_nil(position_ops.nearest_player_distance_squared(other_surface.index, ENGINEER));

      view_from(other_surface, { x: -5190, y: -5200 });

      assert.equal(100, position_ops.nearest_player_distance_squared(surface().index, { x: -5190, y: -5200 }));
      assert.equal(0, position_ops.nearest_player_distance_squared(other_surface.index, { x: -5190, y: -5200 }));
    });

    it("returns the position of the engineer, not of the map view", () => {
      view_from(other_surface, { x: -5190, y: -5200 });

      assert.same(ENGINEER, position_ops.player_position_for_index(surface().index, player.index));
      assert.is_nil(position_ops.player_position_for_index(other_surface.index, player.index));
    });

    it("returns no position on the surface that the engineer has left", () => {
      player.teleport(ENGINEER, other_surface);

      assert.is_nil(position_ops.player_position_for_index(surface().index, player.index));
      assert.same(ENGINEER, position_ops.player_position_for_index(other_surface.index, player.index));
    });

    it("returns no position without a player", () => {
      assert.is_nil(position_ops.player_position_for_index(surface().index, undefined));
      assert.is_nil(position_ops.player_position_for_index(surface().index, 4711));
    });

    it("accepts a position at the minimum distance from the player and rejects a closer one", () => {
      assert.is_true(respects_buffer(-5180));
      assert.is_true(respects_buffer(-5188));
      assert.is_false(respects_buffer(-5188.5));
      assert.is_false(respects_buffer(-5200));
    });

    it("accepts every position without a minimum distance or without a player on the surface", () => {
      assert.is_true(position_ops.position_respects_player_buffer(surface().index, ENGINEER, undefined));
      assert.is_true(position_ops.position_respects_player_buffer(other_surface.index, ENGINEER, 12));
    });
  });
});
