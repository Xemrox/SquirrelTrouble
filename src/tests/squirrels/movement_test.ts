// Behavioral tests for scripts/squirrels/movement.ts. Sends a real squirrel
// somewhere or stops it, and reads the command back from the game.

import type { Command, LuaEntity, MapPosition } from "factorio:runtime";
import * as field from "tests.squirrels.field";
import * as constants from "../../scripts/constants";
import * as movement from "../../scripts/squirrels/movement";

const START = field.CENTER;
const DESTINATION = field.at(6, -3);
const surface = field.surface;

function new_chest(): LuaEntity {
  const chest = surface().create_entity({ name: "wooden-chest", position: START, force: "neutral" });
  assert.is_not_nil(chest);
  return chest!;
}

function distance(from: MapPosition, to: MapPosition): number {
  return math.sqrt((to.x - from.x) ** 2 + (to.y - from.y) ** 2);
}

describe("squirrels.movement submodule", () => {
  let squirrel: LuaEntity;

  before_each(() => {
    field.set_up();
    squirrel = surface().create_entity({ name: constants.names.squirrel, position: START, force: "neutral" })!;
    assert.is_not_nil(squirrel);
  });

  after_each(field.tear_down);

  /** The fields of the command of the squirrel, whatever its type is. */
  function command(): Partial<Extract<Command, { type: defines.command.go_to_location }>> {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the tests check the type, and other fields are nil
    return squirrel.commandable!.command as never;
  }

  it("sends a squirrel to the destination", () => {
    assert.is_true(movement.move_entity(squirrel, DESTINATION));

    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the game returns a position with names
    const destination = command().destination as MapPosition;
    assert.equal(defines.command.go_to_location, command().type);
    assert.equal(DESTINATION.x, destination.x);
    assert.equal(DESTINATION.y, destination.y);
  });

  it("lets a squirrel walk up to less than one tile from the destination", () => {
    movement.move_entity(squirrel, DESTINATION);

    // Without a radius, the game lets a unit stop 3 tiles away.
    assert.is_true(command().radius! < 1);
  });

  it("sends a squirrel to the edge of a target", () => {
    const chest = new_chest();
    movement.move_entity(squirrel, DESTINATION, chest, 0.5);

    assert.equal(chest, command().destination_entity);
    assert.equal(0.5, command().radius);
  });

  it("lets no enemy distract a walking squirrel", () => {
    movement.move_entity(squirrel, DESTINATION);

    assert.equal(defines.distraction.none, command().distraction);
  });

  it("stops a walking squirrel", () => {
    movement.move_entity(squirrel, DESTINATION);

    movement.stop_entity(squirrel);

    assert.equal(defines.command.stop, command().type);
  });

  it("lets no enemy distract a stopped squirrel", () => {
    movement.stop_entity(squirrel);

    assert.equal(defines.distraction.none, command().distraction);
  });

  it("reports that a missing or removed squirrel does not move", () => {
    squirrel.destroy();

    assert.is_false(movement.move_entity(undefined, DESTINATION));
    assert.is_false(movement.move_entity(squirrel, DESTINATION));
  });

  it("ignores a stop for a missing or removed squirrel", () => {
    squirrel.destroy();

    const [ignores_missing] = pcall(movement.stop_entity, undefined);
    assert.is_true(ignores_missing);
    const [ignores_removed] = pcall(movement.stop_entity, squirrel);
    assert.is_true(ignores_removed);
  });

  it("raises an error that names the entity when it cannot move", () => {
    const [ok, message] = pcall(movement.move_entity, new_chest(), DESTINATION);

    assert.is_false(ok);
    assert.is_not_nil(string.find(tostring(message), "'wooden-chest' to be commandable", 1, true));
  });

  it("raises an error that names the entity when it cannot be stopped", () => {
    const [ok, message] = pcall(movement.stop_entity, new_chest());

    assert.is_false(ok);
    assert.is_not_nil(string.find(tostring(message), "'wooden-chest' to be commandable", 1, true));
  });
});

describe("squirrels.movement in the game", () => {
  before_each(field.set_up);
  after_each(field.tear_down);

  const DIRECTIONS: Record<string, MapPosition> = {
    east: { x: 1, y: 0 },
    west: { x: -1, y: 0 },
    south: { x: 0, y: 1 },
    north: { x: 0, y: -1 },
  };

  // When the grid for the path search is too coarse, a squirrel first walks to a far grid point.
  for (const [name, direction] of pairs(DIRECTIONS)) {
    it(`walks straight to a near destination in the ${name}`, () => {
      async(120);
      const start = field.at(direction.x * 2, direction.y * 2);
      const destination = field.at(direction.x * 5.5, direction.y * 5.5);
      const squirrel = surface().create_entity({
        name: constants.names.squirrel,
        position: start,
        force: "neutral",
      })!;
      assert.is_not_nil(squirrel);
      let nearest = distance(start, destination);
      movement.move_entity(squirrel, destination);

      on_tick(() => {
        const left = distance(squirrel.position, destination);
        assert.is_true(left < nearest + 0.2, "the squirrel walks away from its destination");
        nearest = math.min(nearest, left);
        if (nearest < 1) done();
      });
    });
  }
});
