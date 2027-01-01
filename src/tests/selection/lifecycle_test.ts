// Behavioral tests for scripts/selection/lifecycle.ts through the real selection: what a player sees appears, changes and
// goes away together with the selected entity.

import type { LuaEntity, LuaPlayer, uint32, uint64 } from "factorio:runtime";
import * as squirrels from "../../scripts/squirrels/module";
import { set_region_values, set_up, surface, tear_down } from "../scene";
import * as constants from "../../scripts/constants";
import * as regions from "../../scripts/regions/module";
import * as lifecycle from "../../scripts/selection/lifecycle";
import * as selection_debug from "../../scripts/selection/debug";
import * as selection from "../../scripts/selection/module";

const ORIGIN = { x: 3400, y: 3000 };
const SURVEY_PANEL = "squirrel_madness_survey_station_panel";

function player(): LuaPlayer {
  return game.players[1]!;
}

function spawn(name: string, x_offset: number): LuaEntity {
  const entity = surface().create_entity({
    name,
    position: { x: ORIGIN.x + x_offset, y: ORIGIN.y },
    force: "player",
  });
  assert.is_not_nil(entity);
  return entity!;
}

function select(entity: LuaEntity | undefined): void {
  if (entity) player().selected = entity;
  else remove_field(player(), "selected");
  assert.equal(entity, player().selected);
  selection_debug.update_for_player(player(), game.tick);
}

function all_drawn(render_ids: uint64[]): boolean {
  for (const render_id of render_ids) {
    const object = rendering.get_object_by_id(render_id);
    if (!(object && object.valid)) return false;
  }
  return render_ids.length > 0;
}

function none_drawn(render_ids: uint64[]): boolean {
  for (const render_id of render_ids) {
    const object = rendering.get_object_by_id(render_id);
    if (object && object.valid) return false;
  }
  return true;
}

describe("selection lifecycle", () => {
  before_each(() => {
    selection.reset();
    set_up(ORIGIN);
  });

  after_each(() => {
    remove_field(player(), "selected");
    selection.reset();
    tear_down();
  });

  it("replaces what the player sees when another kind of entity is selected", () => {
    const station = spawn(constants.names.survey_station, -6);
    const feeder = spawn(constants.names.steel_feeder, 6);

    select(station);
    const station_ids = selection_debug.survey.state(player().index)!.render_ids;
    assert.is_true(all_drawn(station_ids));
    assert.is_not_nil(player().gui.left[SURVEY_PANEL]);

    select(feeder);
    assert.is_true(none_drawn(station_ids));
    assert.is_nil(player().gui.left[SURVEY_PANEL]);
    assert.is_nil(selection_debug.survey.state(player().index));
    assert.is_true(all_drawn(selection_debug.feeder.state(player().index)!.render_ids));
  });

  it("replaces the station panel with the squirrel panel when a squirrel is selected", () => {
    select(spawn(constants.names.survey_station, -6));
    assert.is_not_nil(player().gui.left[SURVEY_PANEL]);

    const squirrel_id: uint32 = remote.call(
      constants.mod_name,
      "debug_spawn_squirrel",
      surface().index,
      ORIGIN.x + 6,
      ORIGIN.y,
    )!;
    const squirrel = squirrels.entity_for_squirrel_id(squirrel_id);
    assert.is_not_nil(squirrel);
    select(squirrel);

    assert.is_nil(player().gui.left[SURVEY_PANEL]);
    assert.is_not_nil(player().gui.left["squirrel_madness_selected_squirrel_panel"]);
  });

  it("shows the values of the new squirrel when the player goes straight from one squirrel to another", () => {
    const technology = game.forces.player!.technologies[constants.technologies.wildlife_relocation]!;
    const was_researched = technology.researched;
    technology.researched = true;

    // Two regions next to each other are the best destinations, so each squirrel gets the region of the other one.
    const west = regions.position_to_region_coord(ORIGIN);
    const east = { x: west.x + 1, y: west.y };
    const selected: unknown[] = [];
    for (const region of [west, east]) {
      set_region_values(region.x, region.y, {
        forest_health: 100,
        squirrel_trust: 100,
        habitat_pressure: 0,
        tree_count: 1000,
      });
    }
    for (const region of [west, east]) {
      const { left_top } = regions.region_area(region.x, region.y);
      const squirrel_id: uint32 = remote.call(
        constants.mod_name,
        "debug_spawn_squirrel",
        surface().index,
        left_top.x + constants.region_tile_span / 2,
        ORIGIN.y,
      )!;
      const squirrel = squirrels.entity_for_squirrel_id(squirrel_id);
      assert.is_not_nil(squirrel);
      select(squirrel);
      const { relocation_region_x: x, relocation_region_y: y } = selection_debug.squirrel.state(player().index)!;
      selected.push({ x, y });
    }
    technology.researched = was_researched;

    assert.same([east, west], selected);
  });

  it("draws all shapes on the ground, below the entities", () => {
    const station = spawn(constants.names.survey_station, -6);
    const feeder = spawn(constants.names.steel_feeder, 6);

    select(station);
    for (const render_id of selection_debug.survey.state(player().index)!.render_ids)
      assert.is_true(rendering.get_object_by_id(render_id)!.draw_on_ground);

    select(feeder);
    for (const render_id of selection_debug.feeder.state(player().index)!.render_ids)
      assert.is_true(rendering.get_object_by_id(render_id)!.draw_on_ground);
  });

  it("removes the shapes, the panel and the stored values of all players", () => {
    select(spawn(constants.names.survey_station, 0));
    const { render_ids } = selection_debug.survey.state(player().index)!;
    // A player who was removed from the game leaves an entry.
    const gone: uint32 = 1000;
    storage.survey_station_overlays.set(gone, { surface_index: surface().index, render_ids: [] });

    selection_debug.survey.clear_all();

    assert.is_true(none_drawn(render_ids));
    assert.is_nil(player().gui.left[SURVEY_PANEL]);
    assert.same({}, storage.survey_station_overlays);
  });

  it("removes everything when the player selects nothing", () => {
    select(spawn(constants.names.steel_feeder, 0));
    const { render_ids } = selection_debug.feeder.state(player().index)!;

    select(undefined);

    assert.is_true(none_drawn(render_ids));
    assert.is_nil(selection_debug.feeder.state(player().index));
  });

  it("does not pile up shapes or panel lines when it refreshes", () => {
    select(spawn(constants.names.survey_station, 0));
    const before = selection_debug.survey.state(player().index)!;
    const lines = player().gui.left[SURVEY_PANEL]!.children[0]!.children.length;

    selection_debug.survey.refresh_all(game.tick);

    const after = selection_debug.survey.state(player().index)!;
    assert.is_true(none_drawn(before.render_ids));
    assert.is_true(all_drawn(after.render_ids));
    assert.equal(before.render_count, after.render_count);
    assert.equal(1, player().gui.left[SURVEY_PANEL]!.children.length);
    assert.equal(lines, player().gui.left[SURVEY_PANEL]!.children[0]!.children.length);
  });

  it("clears the player's view when the selected entity is removed", () => {
    const station = spawn(constants.names.survey_station, 0);
    select(station);
    const { render_ids } = selection_debug.survey.state(player().index)!;

    selection_debug.survey.clear_entity(station);

    assert.is_true(none_drawn(render_ids));
    assert.is_nil(player().gui.left[SURVEY_PANEL]);
  });

  it("keeps the player's view when another entity of the same kind is removed", () => {
    const station = spawn(constants.names.survey_station, 0);
    const other = spawn(constants.names.survey_station, 6);
    select(station);

    selection_debug.survey.clear_entity(other);

    assert.is_true(all_drawn(selection_debug.survey.state(player().index)!.render_ids));
    assert.is_not_nil(player().gui.left[SURVEY_PANEL]);
  });

  it("says whether there was something to clear", () => {
    select(spawn(constants.names.steel_feeder, 0));

    assert.is_true(selection_debug.feeder.clear(player().index));
    assert.is_false(selection_debug.feeder.clear(player().index));
  });

  it("stores what the player sees without the shapes, because their render objects are enough", () => {
    const station = spawn(constants.names.survey_station, 0);
    select(station);

    const record = storage.survey_station_overlays.get(player().index)!;
    const content: Record<string, unknown> = { ...record.content! };
    assert.is_nil(content["shapes"]);
    assert.is_table(content["panel"]);
    assert.equal(station.unit_number, record.unit_number);
    assert.equal(station.surface.index, record.surface_index);
  });

  it("has no state for what a player saw in an old save, and removes it", () => {
    select(spawn(constants.names.steel_feeder, 0));
    const record = storage.feeder_selection_overlays.get(player().index)!;
    remove_field(record, "content");

    assert.is_nil(selection_debug.feeder.state(player().index));
    assert.is_true(selection_debug.feeder.clear(player().index));
    assert.is_true(none_drawn(record.render_ids));
  });

  it("keeps the feeder circles in storage, so that a loaded save can remove them", () => {
    select(spawn(constants.names.steel_feeder, 0));

    const record = storage.feeder_selection_overlays.get(player().index);
    assert.is_table(record);
    assert.is_true(all_drawn(record!.render_ids));
  });

  it("shows no panel for a kind without a name for it, because nothing could remove the panel again", () => {
    const view = lifecycle.new({
      storage_key: "feeder_selection_overlays",
      matches: () => true,
      describe: () => ({ shapes: [], panel: { caption: "test", width: 100, labels: [] }, state: {} }),
    });
    const panel_count = player().gui.left.children.length;

    assert.is_table(view.show(player(), spawn(constants.names.steel_feeder, 0), game.tick));

    assert.equal(panel_count, player().gui.left.children.length);
  });
});
