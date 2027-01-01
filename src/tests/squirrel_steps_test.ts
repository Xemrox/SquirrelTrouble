// Behavioral tests for scripts/squirrel_steps.ts: which squirrel flees when the engineer steps near it.
// runtime_test.ts checks that a step of the engineer gets here.

import type { LuaPlayer, uint32 } from "factorio:runtime";
import * as squirrels_debug from "../scripts/squirrels/debug";
import * as squirrels from "../scripts/squirrels/module";
import { set_up, surface, tear_down } from "./scene";
import { squirrel_step_trigger_radius } from "../scripts/constants";
import * as squirrel_steps from "../scripts/squirrel_steps";

type Position = { x: number; y: number };

const ORIGIN = { x: 5200, y: -5200 };

function player(): LuaPlayer {
  return game.players[1]!;
}

function at(dx: number, dy: number): Position {
  return { x: ORIGIN.x + dx, y: ORIGIN.y + dy };
}

function spawn_squirrel(position: Position): uint32 {
  const squirrel_id = squirrels_debug.debug_spawn_squirrel(surface().index, position);
  const entity = squirrels.entity_for_squirrel_id(squirrel_id);
  assert.same(position, entity!.position);
  return squirrel_id!;
}

function step_to(position: Position, tick: uint32 = game.tick): void {
  squirrel_steps.step(player(), surface(), position, tick);
}

function flees(squirrel_id: uint32): boolean {
  const snapshot = squirrels_debug.snapshot(squirrel_id);
  assert.is_not_nil(snapshot);
  return snapshot!.mode === "flee" && snapshot!.feared_player_index === player().index;
}

describe("squirrel_steps", () => {
  before_each(() => {
    set_up(ORIGIN);
  });

  after_each(() => {
    squirrels_debug.debug_clear_surface(surface().index);
    tear_down();
  });

  for (const [name, offset] of pairs({
    east: { x: 0.5, y: 0 },
    west: { x: -0.5, y: 0 },
    south: { x: 0, y: 0.5 },
    north: { x: 0, y: -0.5 },
  })) {
    it(`lets a squirrel flee from a step beside it to the ${name}`, () => {
      const squirrel_id = spawn_squirrel(at(10 + offset.x, offset.y));

      step_to(at(10, 0));

      assert.is_true(flees(squirrel_id));
      assert.same({}, storage.squirrel_incidents);
    });
  }

  it("lets a squirrel flee from a step in the opposite quarter of the map", () => {
    const position = { x: -ORIGIN.x, y: -ORIGIN.y };
    set_up(position);
    const squirrel_id = spawn_squirrel(position);

    step_to(position);

    assert.is_true(flees(squirrel_id));
    assert.same({}, storage.squirrel_incidents);
  });

  it("lets a squirrel flee from a step diagonally beside it, within the step radius", () => {
    const squirrel_id = spawn_squirrel(at(10.4375, 0.4375));

    step_to(at(10, 0));

    assert.is_true(flees(squirrel_id));
  });

  it("lets a squirrel flee from a step exactly as far away as the step radius", () => {
    // Only at x = 0, the distance is exactly the radius.
    const position = { x: 0, y: 40 };
    set_up(position);
    const squirrel_id = spawn_squirrel(position);

    step_to({ x: squirrel_step_trigger_radius, y: position.y });

    assert.is_true(flees(squirrel_id));
  });

  it("lets no squirrel flee when it is outside of the step radius", () => {
    const south_east = spawn_squirrel(at(10.5, 0.5));
    const north_west = spawn_squirrel(at(9.5, -0.5));

    step_to(at(10, 0));

    assert.is_false(flees(south_east));
    assert.is_false(flees(north_west));
    assert.same({}, storage.squirrel_incidents);
  });

  it("lets only the nearest of three squirrels flee from a step", () => {
    const east = spawn_squirrel(at(10.5, 0));
    const nearest = spawn_squirrel(at(10, 0.25));
    const west = spawn_squirrel(at(9.5, 0));

    step_to(at(10, 0));

    assert.is_false(flees(east));
    assert.is_true(flees(nearest));
    assert.is_false(flees(west));
  });

  it("lets a squirrel react again only when the time after the last step is over", () => {
    const squirrel_id = spawn_squirrel(at(10, 0));
    const first_tick = game.tick;
    const record = storage.squirrels.get(squirrel_id)!;
    step_to(at(10, 0), first_tick);
    const first_fear_end = record.fear_until_tick!;

    step_to(at(10, 0), first_tick + 179);
    assert.equal(first_fear_end, record.fear_until_tick);

    step_to(at(10, 0), first_tick + 180);
    assert.equal(first_fear_end + 180, record.fear_until_tick);
  });

  it("lets a squirrel react to a step long after the last one", () => {
    const squirrel_id = spawn_squirrel(at(10, 0));
    const first_tick = game.tick;
    const record = storage.squirrels.get(squirrel_id)!;
    step_to(at(10, 0), first_tick);
    const first_fear_end = record.fear_until_tick!;

    step_to(at(10, 0), first_tick + 900);
    assert.equal(first_fear_end + 900, record.fear_until_tick);
  });
});
