// Behavioral tests for scripts/squirrels/view.ts. A squirrel is spawned in a small forest and read
// through the squirrel snapshot and the selection overlay state. The squirrels package exports both
// functions as they are.

import type { LuaEntity, uint32 } from "factorio:runtime";
import * as constants from "../../scripts/constants";
import * as regions from "../../scripts/regions/module";
import * as carrying from "../../scripts/squirrels/carrying";
import * as squirrels_debug from "../../scripts/squirrels/debug";
import * as squirrels from "../../scripts/squirrels/module";
import * as state_ops from "../../scripts/squirrels/state";
import * as view from "../../scripts/squirrels/view";
import type { SquirrelState } from "../../scripts/storage";
import { set_up, spawn_forest, surface, tear_down } from "../scene";

const ORIGIN = { x: 2800, y: 2600 };

const VALID_STATES: Record<SquirrelState, true> = {
  calm: true,
  curious: true,
  mischievous: true,
  agitated: true,
  grieving: true,
};

function spawn_squirrel_in_forest(): LuaMultiReturn<[squirrel_id: uint32, entity: LuaEntity]> {
  spawn_forest(18, ORIGIN);

  const squirrel_id: uint32 = remote.call(
    constants.mod_name,
    "debug_spawn_squirrel",
    surface().index,
    ORIGIN.x + 6,
    ORIGIN.y,
  )!;
  const entity = squirrels.entity_for_squirrel_id(squirrel_id);
  assert.is_not_nil(entity);
  return $multi(squirrel_id, entity!);
}

describe("squirrels.view", () => {
  before_each(() => {
    set_up(ORIGIN);
  });
  after_each(tear_down);

  it("reads a spawned squirrel through the public snapshot", () => {
    const [squirrel_id, entity] = spawn_squirrel_in_forest();
    const coord = regions.position_to_region_coord(entity.position);

    assert.equal(view.snapshot, squirrels_debug.snapshot);
    const snapshot = view.snapshot(squirrel_id)!;

    assert.is_not_nil(snapshot);
    assert.equal(squirrel_id, snapshot.squirrel_id);
    assert.equal(surface().index, snapshot.surface_index);
    assert.equal(coord.x, snapshot.region_x);
    assert.equal(coord.y, snapshot.region_y);
    assert.equal(constants.names.squirrel, snapshot.entity_name);
    assert.same({ x: entity.position.x, y: entity.position.y }, snapshot.position);
    assert.is_not_nil(snapshot.home_position);
    assert.is_false(snapshot.belt_riding);
    assert.is_nil(snapshot.carrying);
  });

  it("reads a spawned squirrel through the public selection overlay state", () => {
    const [squirrel_id, entity] = spawn_squirrel_in_forest();
    const snapshot = view.snapshot(squirrel_id)!;

    assert.equal(view.selection_overlay_state, squirrels.selection_overlay_state);
    const overlay = view.selection_overlay_state(entity, game.tick)!;

    assert.is_not_nil(overlay);
    assert.equal(squirrel_id, overlay.squirrel_id);
    assert.is_true(VALID_STATES[overlay.state]);
    assert.equal(overlay.local_radius, overlay.radius);
    assert.is_true(overlay.radius > 0);
    assert.is_true(overlay.belt_interest_radius >= overlay.radius);
    assert.equal(snapshot.region_x, overlay.region_x);
    assert.equal(snapshot.region_y, overlay.region_y);
    assert.equal(snapshot.mode, overlay.mode);
    assert.same(snapshot.home_position, overlay.home_position);
  });

  it("shows in the snapshot whether the loot is drawn", () => {
    const [squirrel_id, entity] = spawn_squirrel_in_forest();
    const before = view.snapshot(squirrel_id)!;
    assert.is_false(before.render_sprite);
    assert.is_false(before.render_count);

    carrying.set_carrying(storage.squirrels.get(squirrel_id)!, entity, constants.names.nut, 3);

    const after = view.snapshot(squirrel_id)!;
    assert.is_true(after.render_sprite);
    assert.is_true(after.render_count);
    assert.same({ name: constants.names.nut, count: 3 }, after.carrying);
  });

  it("gives copies of the positions in the snapshot", () => {
    const [squirrel_id] = spawn_squirrel_in_forest();
    const record = storage.squirrels.get(squirrel_id)!;
    record.destination = { x: 1, y: 2 };
    record.fear_position = { x: 3, y: 4 };

    const snapshot = view.snapshot(squirrel_id)!;

    assert.same({ x: 1, y: 2 }, snapshot.destination);
    assert.same({ x: 3, y: 4 }, snapshot.fear_position);
    assert.is_false(rawequal(record.destination, snapshot.destination));
    assert.is_false(rawequal(record.fear_position, snapshot.fear_position));
  });

  it("reads the overlay state of the given tick, or else of now", () => {
    const [squirrel_id, entity] = spawn_squirrel_in_forest();
    const record = storage.squirrels.get(squirrel_id)!;
    const activity = state_ops.get_region_activity(record.surface_index, record.region_x, record.region_y);
    activity.grief_until_tick = game.tick + 1;

    assert.equal("grieving", view.selection_overlay_state(entity)!.state);
    assert.is_false(view.selection_overlay_state(entity, game.tick + 1)!.state === "grieving");
  });

  it("returns no snapshot for a squirrel that is gone but still has a record", () => {
    const [squirrel_id, entity] = spawn_squirrel_in_forest();
    entity.destroy();
    assert.is_not_nil(storage.squirrels.get(squirrel_id));

    assert.is_nil(view.snapshot(squirrel_id));
  });

  it("returns no overlay state and no snapshot for things that are not squirrels", () => {
    const tree = surface().create_entity({ name: "tree-01", position: ORIGIN });

    assert.is_nil(view.selection_overlay_state(tree, game.tick));
    assert.is_nil(view.snapshot(-1));
  });
});
