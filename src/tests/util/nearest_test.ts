// Behavioral tests for scripts/util/nearest.ts.

import type { LuaEntity } from "factorio:runtime";
import * as scene from "tests.scene";
import * as nearest from "../../scripts/util/nearest";

const ORIGIN = { x: 2800, y: 2800 };

function place(name: string, dx: number, dy: number): LuaEntity {
  const entity = scene.track_entity(
    scene.surface().create_entity({
      name,
      position: { x: ORIGIN.x + dx, y: ORIGIN.y + dy },
      force: game.forces.player,
    }),
  );
  assert.is_not_nil(entity);
  return entity!;
}

describe("util.nearest submodule", () => {
  before_each(() => {
    scene.set_up(ORIGIN);
  });

  after_each(scene.tear_down);

  it("finds the nearest entity that matches the filter, and its squared distance", () => {
    place("wooden-chest", 5.5, 0.5);
    const near = place("wooden-chest", -3.5, 0.5);
    place("wooden-chest", 0.5, 6.5);
    place("iron-chest", 1.5, 0.5);

    const [found, distance_squared] = nearest.find(scene.surface(), ORIGIN, 10, { name: "wooden-chest" });

    assert.equal(near, found);
    assert.equal(3.5 ** 2 + 0.5 ** 2, distance_squared);
  });

  it("searches a square, so an entity in its corner is further away than the radius", () => {
    const corner = place("wooden-chest", 3.5, 3.5);

    const [found, distance_squared] = nearest.find(scene.surface(), ORIGIN, 4, { name: "wooden-chest" });

    assert.equal(corner, found);
    assert.is_true(distance_squared! > 4 * 4);
  });

  it("finds nothing outside of the square", () => {
    place("wooden-chest", 8.5, 0.5);

    const [found] = nearest.find(scene.surface(), ORIGIN, 4, { name: "wooden-chest" });

    assert.is_nil(found);
  });
});
