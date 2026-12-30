// Behavioral tests for feeders and space platforms. Surface conditions exist only with Space Age, so the normal
// run skips these tests. Run them with: node scripts/test-factorio.js run "space.platforms" --mods space-age

import type { LuaSurface, MapPosition } from "factorio:runtime";
import * as scene from "tests.scene";
import * as constants from "../../scripts/constants";
import * as feeders from "../../scripts/feeders/module";

const ORIGIN = { x: 3800.5, y: -3800.5 };
const describe_with_space_age = script.active_mods["space-age"] !== undefined ? describe : describe.skip;

function can_place(surface: LuaSurface, name: string, position: MapPosition, check: defines.build_check_type): boolean {
  return surface.can_place_entity({ name, position, force: "player", build_check_type: check });
}

describe_with_space_age("feeders on space platforms", () => {
  let platform_surface: LuaSurface;
  let free_position: MapPosition | undefined;

  before_each(() => {
    scene.set_up(ORIGIN);
    const platform = game.forces.player!.create_space_platform({
      name: "feeder-test",
      planet: "nauvis",
      starter_pack: "space-platform-starter-pack",
    });
    assert.is_not_nil(platform);
    platform!.apply_starter_pack();
    platform_surface = platform!.surface;
    for (const tile of platform_surface.find_tiles_filtered({ name: "space-platform-foundation" })) {
      const position = { x: tile.position.x + 0.5, y: tile.position.y + 0.5 };
      if (can_place(platform_surface, "inserter", position, defines.build_check_type.manual)) {
        free_position = position;
        break;
      }
    }
    assert.is_not_nil(free_position);
  });

  after_each(() => {
    game.delete_surface(platform_surface);
    scene.tear_down();
  });

  for (const name of constants.feeder_entity_names) {
    it("cannot be built there, only on a planet: " + name, () => {
      for (const check of [defines.build_check_type.manual, defines.build_check_type.blueprint_ghost]) {
        assert.is_false(can_place(platform_surface, name, free_position!, check));
        assert.is_true(can_place(scene.surface(), name, ORIGIN, check));
      }
    });

    it("has the same surface conditions as a chest of the base game: " + name, () => {
      assert.same(prototypes.entity["wooden-chest"]!.surface_conditions, prototypes.entity[name]!.surface_conditions);
    });
  }

  for (const name of constants.feeder_entity_names) {
    // An old save can have feeders there.
    it("still shows its nuts when it already stands there: " + name, () => {
      const feeder = platform_surface.create_entity({ name, position: free_position!, force: "player" });
      assert.is_not_nil(feeder);
      feeder!.insert({ name: constants.names.nut, count: 4 });
      feeders.register(feeder);

      feeders.sync_registered();

      assert.is_true(storage.feeders.get(feeder!.unit_number!)!.nuts_drawing!.valid);
    });
  }
});
