// Behavioral tests for scripts/selection/squirrel.ts: the panel that shows a player the selected squirrel. The panel
// renders through the public squirrel views, so its values must match the squirrel snapshot and the selection overlay
// state. Other tests cover the overlays, which are a debug option, and how long the selection holds.

import type {
  LocalisedString,
  LuaEntity,
  LuaInventory,
  LuaPlayer,
  LuaSurface,
  MapPosition,
  uint32,
} from "factorio:runtime";
import * as squirrels_debug from "../../scripts/squirrels/debug";
import * as squirrels from "../../scripts/squirrels/module";
import {
  create_second_surface,
  fill_region_with_forest,
  set_region_values,
  set_up,
  spawn_forest,
  surface,
  tear_down,
  track_entity,
} from "../scene";
import * as theft_scene from "../squirrels/theft_scene";
import * as constants from "../../scripts/constants";
import * as incidents from "../../scripts/incidents/module";
import * as regions from "../../scripts/regions/module";
import * as relocation from "../../scripts/relocation";
import * as selection_debug from "../../scripts/selection/debug";
import * as selection from "../../scripts/selection/module";
import type { SquirrelSelectionState } from "../../scripts/selection/squirrel";
import type { RelocationCandidate, SquirrelSelectionLock } from "../../scripts/storage";

/** The caption of a line on the panel: the locale key, and then its parameters. */
type Caption = [key: string, ...parameters: LocalisedString[]];

/** What `debug_refresh_player_selection` returns. */
type Refreshed =
  | { name: string; unit_number?: uint32 | undefined; surface_index: uint32; via_lock?: boolean }
  | undefined;

/** What `debug_get_squirrel_snapshot` returns, as far as these tests read it. */
type Snapshot = { position: Position } | undefined;

type Position = { x: number; y: number };

const ORIGIN = { x: 3200, y: 3000 };
const PANEL_NAME = "squirrel_madness_selected_squirrel_panel";

// The tests replace these, so they need a type that can change.
const changeable_constants: { debug_squirrel_selection_overlay: boolean } = constants;
const changeable_relocation: {
  find_destination: (
    this: void,
    surface_to_search: LuaSurface,
    origin_position: MapPosition,
    tick?: uint32,
  ) => LuaMultiReturn<[RelocationCandidate | undefined, RelocationCandidate[]]>;
} = relocation;

function player(): LuaPlayer {
  return game.players[1]!;
}

function refresh_selection(tick: uint32): Refreshed {
  return remote.call(constants.mod_name, "debug_refresh_player_selection", player().index, tick);
}

function show(kind: "overlay" | "panel", { position }: { position: Position }): SquirrelSelectionState | undefined {
  return remote.call(
    constants.mod_name,
    `debug_show_squirrel_${kind}`,
    player().index,
    surface().index,
    position.x,
    position.y,
  );
}

function get_shown(kind: "overlay" | "panel"): SquirrelSelectionState | undefined {
  return remote.call(constants.mod_name, `debug_get_squirrel_${kind}_state`, player().index);
}

function get_snapshot(squirrel_id: uint32): Snapshot {
  return remote.call(constants.mod_name, "debug_get_squirrel_snapshot", squirrel_id);
}

function spawn_squirrel_at(x: number, y: number): uint32 {
  return remote.call(constants.mod_name, "debug_spawn_squirrel", surface().index, x, y)!;
}

function spawn_squirrel_in_forest(): LuaMultiReturn<[squirrel_id: uint32, entity: LuaEntity]> {
  spawn_forest(18, ORIGIN);
  const squirrel_id = spawn_squirrel_at(ORIGIN.x + 6, ORIGIN.y);
  const entity = squirrels.entity_for_squirrel_id(squirrel_id);
  assert.is_not_nil(entity);
  return $multi(squirrel_id, entity!);
}

/** The captions of the lines on the squirrel panel. */
function panel_captions(): Caption[] {
  const captions: Caption[] = [];
  for (const { caption } of player().gui.left[PANEL_NAME]!.children[0]!.children) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- each line has a locale key
    captions.push(caption as Caption);
  }
  return captions;
}

/** Pressure rises while the squirrel stays selected. */
function raise_pressure(squirrel_id: uint32): void {
  const home = squirrels_debug.snapshot(squirrel_id)!.home_position;
  regions.note_tree_loss(surface().index, home, 8, game.tick);
}

/** What each line on the panel shows, for example "relocation-none". */
function panel_lines(): string[] {
  const keys: string[] = [];
  for (const [caption_key] of panel_captions()) {
    const [key] = string.gsub(caption_key, "^gui%.squirrel%-madness%-squirrel%-panel%-", "");
    keys.push(key);
  }
  return keys;
}

describe("selection squirrel panel and overlays", () => {
  let relocation_researched: boolean;

  before_each(() => {
    const technology = player().force.technologies[constants.technologies.wildlife_relocation]!;
    relocation_researched = technology.researched;
    technology.researched = false;
    selection_debug.squirrel.reset();
    set_up(ORIGIN);
  });

  after_each(() => {
    remove_field(player(), "selected");
    selection_debug.squirrel.reset();
    player().teleport({ x: 0, y: 0 }, surface());
    tear_down();
    player().force.technologies[constants.technologies.wildlife_relocation]!.researched = relocation_researched;
  });

  it("renders the selected squirrel's panel with the values of the public squirrel views", () => {
    const [squirrel_id, entity] = spawn_squirrel_in_forest();
    player().selected = entity;
    assert.equal(entity, player().selected);

    selection_debug.update_for_player(player(), game.tick);

    const snapshot = squirrels_debug.snapshot(squirrel_id);
    const overlay = squirrels.selection_overlay_state(entity, game.tick);
    assert.is_not_nil(snapshot);
    assert.is_not_nil(overlay);

    const panel = selection_debug.squirrel.state(player().index);
    assert.is_table(panel);
    assert.equal(entity.unit_number, panel!.unit_number);
    assert.equal(snapshot!.surface_index, panel!.surface_index);
    assert.equal(snapshot!.region_x, panel!.region_x);
    assert.equal(snapshot!.region_y, panel!.region_y);
    assert.equal(overlay!.region_x, panel!.region_x);
    assert.equal(overlay!.region_y, panel!.region_y);
    assert.equal(overlay!.state, panel!.state);
    assert.equal(overlay!.habitat_pressure, panel!.habitat_pressure);
    assert.is_true(panel!.relocation_locked);

    assert.is_not_nil(player().gui.left[PANEL_NAME]);
    const captions = panel_captions();
    const state_caption = captions[0];
    const home_caption = captions[1];
    assert.equal("gui.squirrel-madness-squirrel-panel-state", state_caption![0]);
    assert.same([`gui.squirrel-madness-squirrel-state-${overlay!.state}`], state_caption![1]);
    assert.equal("gui.squirrel-madness-squirrel-panel-home", home_caption![0]);
    assert.equal(tostring(snapshot!.region_x), tostring(home_caption![1]));
    assert.equal(tostring(snapshot!.region_y), tostring(home_caption![2]));
  });

  it("updates the panel while the squirrel stays selected", () => {
    const [squirrel_id, entity] = spawn_squirrel_in_forest();
    // Squirrels without a player near them are removed.
    player().teleport({ x: ORIGIN.x + 6, y: ORIGIN.y - 6 }, surface());
    player().selected = entity;
    selection_debug.update_for_player(player(), game.tick);
    const before = selection_debug.squirrel.state(player().index)!.habitat_pressure;

    raise_pressure(squirrel_id);

    async(constants.survey_overlay_refresh_interval * 3);
    after_ticks(constants.survey_overlay_refresh_interval + 1, () => {
      const panel = selection_debug.squirrel.state(player().index);
      assert.is_table(panel);
      assert.is_true(panel!.habitat_pressure > before);

      assert.equal(tostring(panel!.habitat_pressure), tostring(panel_captions()[2]![1]));
      done();
    });
  });

  it("calculates a changed region again before it shows the pressure", () => {
    const [squirrel_id, entity] = spawn_squirrel_in_forest();
    const before = selection_debug.squirrel.show(player(), entity, game.tick)!.habitat_pressure;

    raise_pressure(squirrel_id);

    assert.is_true(selection_debug.squirrel.show(player(), entity, game.tick)!.habitat_pressure > before);
  });

  it("searches a relocation destination only for a new selection", () => {
    player().force.technologies[constants.technologies.wildlife_relocation]!.researched = true;
    const [, entity] = spawn_squirrel_in_forest();
    let searches = 0;
    const { find_destination } = changeable_relocation;
    changeable_relocation.find_destination = (surface_to_search, origin_position, tick) => {
      searches += 1;
      return find_destination(surface_to_search, origin_position, tick);
    };

    player().selected = entity;
    selection_debug.squirrel.show(player(), entity, game.tick);
    selection_debug.squirrel.refresh_all(game.tick);
    selection_debug.squirrel.refresh_all(game.tick);
    const while_selected = searches;
    selection_debug.squirrel.clear(player().index);
    selection_debug.squirrel.show(player(), entity, game.tick);
    changeable_relocation.find_destination = find_destination;

    assert.equal(1, while_selected);
    assert.equal(2, searches);
  });

  it("tells the player whether a relocation is possible and why not", () => {
    const [, entity] = spawn_squirrel_in_forest();
    const { find_destination } = changeable_relocation;

    function shows(key: string): Caption | undefined {
      selection_debug.squirrel.clear(player().index);
      selection_debug.squirrel.show(player(), entity, game.tick);
      for (const caption of panel_captions()) {
        if (caption[0] === `gui.squirrel-madness-squirrel-panel-relocation-${key}`) return caption;
      }
      return undefined;
    }

    const locked = shows("locked");
    const locked_lines = panel_lines();
    const locked_panel = selection_debug.squirrel.state(player().index);

    player().force.technologies[constants.technologies.wildlife_relocation]!.researched = true;
    changeable_relocation.find_destination = () => $multi(undefined, []);
    const none = shows("none");
    const none_lines = panel_lines();

    const destination: RelocationCandidate = {
      region_x: 4,
      region_y: 7,
      forest_health: 80,
      squirrel_trust: 70,
      habitat_pressure: 10,
      tree_mass: 40,
      score: 0,
    };
    changeable_relocation.find_destination = () => $multi(destination, [destination]);
    const ready = shows("ready");
    const outlook = shows("destination");
    const ready_lines = panel_lines();
    changeable_relocation.find_destination = find_destination;

    assert.is_not_nil(locked);
    assert.is_table(locked_panel);
    assert.is_true(locked_panel!.relocation_locked);
    assert.is_false(locked_panel!.relocation_available);
    assert.equal(0, locked_panel!.relocation_candidate_count);
    assert.is_not_nil(none);
    assert.is_not_nil(ready);
    assert.equal("4", tostring(ready![1]));
    assert.equal("7", tostring(ready![2]));
    assert.is_not_nil(outlook);
    assert.equal("80", tostring(outlook![1]));
    assert.same(["state", "home", "pressure", "relocation-locked"], locked_lines);
    assert.same(["state", "home", "pressure", "relocation-none"], none_lines);
    assert.same(
      ["state", "home", "pressure", "relocation-ready", "relocation-destination", "relocation-candidates"],
      ready_lines,
    );
  });

  it("shows each value of the destination at its place, and how many destinations there are", () => {
    const [, entity] = spawn_squirrel_in_forest();
    player().force.technologies[constants.technologies.wildlife_relocation]!.researched = true;
    const best = {
      region_x: 4,
      region_y: 7,
      forest_health: 80,
      squirrel_trust: 70,
      habitat_pressure: 10,
      tree_mass: 40,
    };
    const { find_destination } = changeable_relocation;
    changeable_relocation.find_destination = () => {
      const candidates: RelocationCandidate[] = [
        { ...best, score: 3 },
        { ...best, region_x: 5, score: 2 },
        { ...best, region_x: 6, score: 1 },
      ];
      return $multi(candidates[0], candidates);
    };
    selection_debug.squirrel.show(player(), entity, game.tick);
    changeable_relocation.find_destination = find_destination;

    const shown: string[] = [];
    for (const [key, ...values] of panel_captions()) {
      if (key.includes("relocation")) shown.push(values.map((value) => tostring(value)).join(" "));
    }
    assert.same(["4 7", "80 70 10 40", "3"], shown);
  });

  it("tells a locked relocation and a missing destination apart in the state", () => {
    const [, entity] = spawn_squirrel_in_forest();
    player().force.technologies[constants.technologies.wildlife_relocation]!.researched = true;
    const { find_destination } = changeable_relocation;
    changeable_relocation.find_destination = () => $multi(undefined, []);
    const state = selection_debug.squirrel.show(player(), entity, game.tick)!;
    changeable_relocation.find_destination = find_destination;

    assert.is_false(state.relocation_locked);
    assert.is_false(state.relocation_available);
    assert.equal(0, state.relocation_candidate_count);
  });

  it("has the name of the squirrel as its title, and room for the long lines", () => {
    const [, entity] = spawn_squirrel_in_forest();
    selection_debug.squirrel.show(player(), entity, game.tick);

    const frame = player().gui.left[PANEL_NAME]!;
    assert.same(["entity-name.squirrel"], frame.caption);
    assert.equal(300, frame.style.minimal_width);
  });

  it("names the band of the habitat pressure next to its value", () => {
    const [squirrel_id, entity] = spawn_squirrel_in_forest();
    const { region_x, region_y } = squirrels_debug.snapshot(squirrel_id)!;
    set_region_values(region_x, region_y, {
      habitat_pressure: 77,
      habitat_pressure_band: "critical",
      forest_health_band: "low",
      squirrel_trust_band: "low",
      squirrel_unrest_band: "low",
    });

    const state = selection_debug.squirrel.show(player(), entity, game.tick)!;

    const caption = panel_captions()[2]!;
    assert.equal("gui.squirrel-madness-squirrel-panel-pressure", caption[0]);
    assert.equal("77", tostring(caption[1]));
    assert.same(["message.squirrel-madness-band-critical"], caption[2]);
    assert.equal("critical", state.habitat_pressure_band);
  });

  it("draws the reach for targets as a disc, and the reach for belts as a ring around it", () => {
    const [, entity] = spawn_squirrel_in_forest();
    changeable_constants.debug_squirrel_selection_overlay = true;
    const state = selection_debug.squirrel.show(player(), entity, game.tick)!;
    changeable_constants.debug_squirrel_selection_overlay = false;

    const circles: { filled: boolean; radius: number }[] = [];
    for (const render_id of state.render_ids) {
      const { filled, radius } = rendering.get_object_by_id(render_id)!;
      circles.push({ filled, radius });
    }
    assert.equal(2, rendering.get_object_by_id(state.render_ids[1]!)!.width);
    assert.same(
      [
        { filled: true, radius: state.local_radius },
        { filled: false, radius: state.belt_interest_radius },
      ],
      circles,
    );
  });

  it("draws nothing on the ground for a selected squirrel", () => {
    const [, entity] = spawn_squirrel_in_forest();
    assert.is_false(constants.debug_squirrel_selection_overlay);

    player().selected = entity;
    selection_debug.update_for_player(player(), game.tick);

    assert.equal(0, selection_debug.squirrel.state(player().index)!.render_count);
  });

  it("shows no panel for a squirrel that the mod does not track", () => {
    const untracked = surface().create_entity({ name: constants.names.squirrel, position: ORIGIN });
    assert.is_not_nil(untracked);

    player().selected = untracked!;
    selection_debug.update_for_player(player(), game.tick);

    assert.equal(untracked, player().selected);
    assert.is_nil(selection_debug.squirrel.state(player().index));
    assert.is_nil(player().gui.left[PANEL_NAME]);
  });

  it("shows and clears squirrel local and belt-interest overlays for the selecting player", () => {
    const [squirrel_id] = spawn_squirrel_in_forest();
    const snapshot = get_snapshot(squirrel_id);
    const original = constants.debug_squirrel_selection_overlay;

    assert.is_number(squirrel_id);
    assert.is_table(snapshot);

    changeable_constants.debug_squirrel_selection_overlay = true;

    const shown = show("overlay", snapshot!);
    const overlay = get_shown("overlay");

    assert.is_table(shown);
    assert.is_table(overlay);
    assert.equal(shown!.local_radius, overlay!.local_radius);
    assert.equal(shown!.belt_interest_radius, overlay!.belt_interest_radius);
    assert.is_true(overlay!.belt_interest_radius! > overlay!.local_radius!);
    assert.equal(shown!.state, overlay!.state);
    assert.equal(2, overlay!.render_count);

    assert.is_true(remote.call(constants.mod_name, "debug_clear_squirrel_overlay", player().index));
    assert.is_nil(get_shown("overlay"));

    changeable_constants.debug_squirrel_selection_overlay = original;
  });

  it("suppresses squirrel selection overlays when the debug flag is disabled", () => {
    const [squirrel_id] = spawn_squirrel_in_forest();
    const snapshot = get_snapshot(squirrel_id);
    const original = constants.debug_squirrel_selection_overlay;

    assert.is_number(squirrel_id);
    assert.is_table(snapshot);

    changeable_constants.debug_squirrel_selection_overlay = false;

    const shown = show("overlay", snapshot!);
    const overlay = get_shown("overlay");

    changeable_constants.debug_squirrel_selection_overlay = original;

    assert.is_nil(shown);
    assert.is_nil(overlay);
  });

  it("keeps a clicked squirrel selected when the cursor moves across nearby entities", () => {
    spawn_forest(18, ORIGIN);
    const belts = theft_scene.create_belt_line({ x: ORIGIN.x + 10, y: ORIGIN.y + 6 }, 4, "iron-plate", 0);

    const squirrel_id = spawn_squirrel_at(ORIGIN.x + 6, ORIGIN.y + 6);
    const snapshot = get_snapshot(squirrel_id);
    const squirrel = surface().find_entities_filtered({
      position: snapshot!.position,
      name: constants.names.squirrel,
      limit: 1,
    })[0];

    assert.is_table(snapshot);
    assert.is_not_nil(squirrel);

    player().update_selected_entity(squirrel!.position);
    assert.is_not_nil(refresh_selection(game.tick));

    remove_field(player(), "selected");

    const sat: { entity_name: string } | undefined = remote.call(
      constants.mod_name,
      "debug_force_belt_sit",
      surface().index,
      squirrel_id,
      belts[0]!.position.x,
      belts[0]!.position.y,
    );

    const restored = refresh_selection(game.tick + 1);

    assert.is_table(sat);
    assert.equal(constants.names.squirrel_sitting, sat!.entity_name);
    assert.is_table(restored);
    assert.equal(constants.names.squirrel_sitting, restored!.name);
    const { selected } = player();
    if (selected) assert.equal(constants.names.squirrel_sitting, selected.name);
    else assert.is_true(restored!.via_lock);

    const chest = surface().create_entity({
      name: "wooden-chest",
      position: { x: ORIGIN.x + 14, y: ORIGIN.y + 8 },
      force: "player",
    });

    assert.is_not_nil(chest);

    player().update_selected_entity(chest!.position);
    const hovered = refresh_selection(game.tick + 2);

    assert.is_table(hovered);
    assert.equal(constants.names.squirrel_sitting, hovered!.name);

    player().update_selected_entity(chest!.position);
    const reaffirmed = refresh_selection(game.tick + 3);

    assert.is_table(reaffirmed);
    assert.equal(constants.names.squirrel_sitting, reaffirmed!.name);
  });

  it("clears squirrel selection lock after rough handling so fleeing squirrels lose the player marker", () => {
    const [, squirrel_entity] = spawn_squirrel_in_forest();

    player().update_selected_entity(squirrel_entity.position);
    const selected = refresh_selection(game.tick);

    assert.is_not_nil(selected);
    assert.equal(squirrel_entity.unit_number, selected!.unit_number);
    const { character } = player();
    assert.is_true(squirrel_entity.damage(1, player().force, undefined, character, character) > 0);
    assert.is_nil(player().selected);
    assert.is_nil(refresh_selection(game.tick));
  });

  it("shows relocation preview details on the selected squirrel panel", () => {
    const origin_trees = spawn_forest(18, ORIGIN);
    const origin_coord = regions.position_to_region_coord(ORIGIN);
    fill_region_with_forest(origin_coord.x + 2, origin_coord.y, 5);
    game.forces.player!.technologies[constants.technologies.wildlife_relocation]!.researched = true;

    for (const index of $range(0, 3)) {
      regions.note_tree_loss(surface().index, origin_trees[index]!.position, 1, game.tick);
      origin_trees[index]!.destroy();
    }

    const squirrel_id = spawn_squirrel_at(ORIGIN.x + 6, ORIGIN.y);
    const snapshot = get_snapshot(squirrel_id);
    const destination = remote.call(
      constants.mod_name,
      "debug_find_relocation_destination",
      surface().index,
      ORIGIN.x,
      ORIGIN.y,
    )!;

    const rendered = show("panel", snapshot!);
    show("overlay", snapshot!);
    const panel = get_shown("panel");

    assert.is_table(rendered);
    assert.is_table(panel);
    assert.is_true(panel!.relocation_available);
    assert.is_false(panel!.relocation_locked);
    assert.equal(destination.best!.region_x, panel!.relocation_region_x);
    assert.equal(destination.best!.region_y, panel!.relocation_region_y);
    assert.equal(destination.best!.forest_health, panel!.relocation_forest_health);
    assert.equal(destination.best!.squirrel_trust, panel!.relocation_squirrel_trust);
    assert.equal(destination.best!.habitat_pressure, panel!.relocation_habitat_pressure);
    assert.equal(destination.best!.tree_mass, panel!.relocation_tree_mass);
    assert.equal(destination.candidates.length, panel!.relocation_candidate_count);
  });

  it("clears squirrel selection locks after player deselects and does not keep extending lock expiry", () => {
    const [, squirrel] = spawn_squirrel_in_forest();
    const dummy = surface().create_entity({
      name: constants.names.feeder,
      position: { x: ORIGIN.x + 20, y: ORIGIN.y },
      force: "player",
    });

    assert.is_not_nil(dummy);

    function get_lock(): SquirrelSelectionLock | undefined {
      return remote.call(constants.mod_name, "debug_get_squirrel_selection_lock", player().index);
    }

    player().selected = squirrel;
    refresh_selection(game.tick);
    const initial_lock = get_lock();

    assert.is_table(initial_lock);
    assert.equal(squirrel.unit_number, initial_lock!.squirrel_unit_number);

    player().selected = dummy!;
    remote.call(constants.mod_name, "debug_refresh_locked_squirrel_selections", game.tick + 1);
    const lock_after_tick_refresh = get_lock();

    assert.is_table(lock_after_tick_refresh);
    assert.equal(initial_lock!.expires_tick, lock_after_tick_refresh!.expires_tick);

    remove_field(player(), "selected");
    refresh_selection(game.tick + 2);
    for (const offset of $range(3, 25))
      remote.call(constants.mod_name, "debug_refresh_locked_squirrel_selections", game.tick + offset);

    assert.is_nil(get_lock());
  });
});

describe("selection squirrel panel after the squirrel got into another region", () => {
  const REFRESHED = constants.survey_overlay_refresh_interval + 1;
  const { find_destination } = relocation;
  let relocation_researched: boolean;
  let player_position: MapPosition;
  let squirrel_id: uint32;
  let squirrel: LuaEntity;
  let trees: LuaEntity[];

  before_each(() => {
    const technology = player().force.technologies[constants.technologies.wildlife_relocation]!;
    relocation_researched = technology.researched;
    technology.researched = true;
    player_position = player().physical_position;
    selection_debug.squirrel.reset();
    set_up(ORIGIN);
    trees = spawn_forest(18, ORIGIN);
    const coord = regions.position_to_region_coord(ORIGIN);
    // From here, the first forest is the best destination. From the first one, it is the second one.
    fill_region_with_forest(coord.x + 2, coord.y, 5);
    fill_region_with_forest(coord.x + 4, coord.y, 5);
    player().teleport({ x: ORIGIN.x + 6, y: ORIGIN.y - 5 }, surface());
    squirrel_id = squirrels_debug.debug_spawn_squirrel(
      surface().index,
      { x: ORIGIN.x + 6, y: ORIGIN.y + 1 },
      game.tick,
    )!;
    squirrel = track_entity(squirrels.entity_for_squirrel_id(squirrel_id)!);
  });

  after_each(() => {
    changeable_relocation.find_destination = find_destination;
    remove_field(player(), "selected");
    selection_debug.squirrel.reset();
    tear_down();
    player().teleport(player_position, surface());
    player().force.technologies[constants.technologies.wildlife_relocation]!.researched = relocation_researched;
  });

  /** The panel must show what a search from the present place of the squirrel finds. */
  function assert_panel_is_fresh(): void {
    const panel = selection_debug.squirrel.state(player().index);
    assert.is_not_nil(panel);
    const [best, candidates] = find_destination(surface(), squirrel.position, game.tick);
    assert.is_not_nil(best);
    assert.equal(best!.region_x, panel!.relocation_region_x);
    assert.equal(best!.region_y, panel!.relocation_region_y);
    assert.equal(candidates.length, panel!.relocation_candidate_count);
  }

  it("shows the new destination when the squirrel stays selected after a relocation", () => {
    async(200);
    // The game does the same when the cursor moves onto an entity.
    player().update_selected_entity(squirrel.position);
    after_ticks(2, () => {
      assert_panel_is_fresh();
      assert.is_not_nil(incidents.relocate_selected_squirrel(player(), game.tick));
      assert.equal(squirrel, squirrels.entity_for_squirrel_id(squirrel_id));

      // The squirrel is gone from under the cursor, which now points at a tree. The hold goes back to the squirrel.
      player().update_selected_entity(trees[1]!.position);
      after_ticks(REFRESHED, () => {
        assert.equal(squirrel, player().selected);
        assert_panel_is_fresh();
        done();
      });
    });
  });

  it("shows the new destination when the squirrel changes its region without a relocation", () => {
    async(200);
    player().update_selected_entity(squirrel.position);
    after_ticks(2, () => {
      const { x, y } = squirrel.position;
      assert.is_true(squirrel.teleport({ x: x + constants.region_tile_span * 2, y }));
      after_ticks(REFRESHED, () => {
        assert.equal(squirrel, player().selected);
        assert_panel_is_fresh();
        done();
      });
    });
  });

  it("closes the panel when the cursor points at nothing after a relocation", () => {
    async(200);
    player().update_selected_entity(squirrel.position);
    after_ticks(2, () => {
      assert.is_not_nil(selection_debug.squirrel.state(player().index));
      assert.is_not_nil(incidents.relocate_selected_squirrel(player(), game.tick));
      player().clear_selected_entity();
      after_ticks(REFRESHED, () => {
        assert.is_nil(player().selected);
        assert.is_nil(selection_debug.squirrel.state(player().index));
        done();
      });
    });
  });

  describe("counts the searches, and", () => {
    let searches: uint32;

    before_each(() => {
      searches = 0;
      changeable_relocation.find_destination = () => {
        searches += 1;
        return $multi(undefined, []);
      };
      selection_debug.squirrel.show(player(), squirrel, game.tick);
      assert.equal(1, searches);
    });

    function searches_after_move(dx: number, dy: number): uint32 {
      const { x, y } = squirrel.position;
      const before = searches;
      assert.is_true(squirrel.teleport({ x: x + dx, y: y + dy }));
      // The second time, the squirrel is still in the same region.
      selection_debug.squirrel.show(player(), squirrel, game.tick);
      selection_debug.squirrel.show(player(), squirrel, game.tick);
      return searches - before;
    }

    it("searches once for each new region, and not for a move within the region", () => {
      const span = constants.region_tile_span;

      assert.equal(0, searches_after_move(1, 1));
      assert.equal(1, searches_after_move(span, 0));
      assert.equal(1, searches_after_move(0, span));
      assert.equal(1, searches_after_move(-span, -span));
    });

    it("searches again for a panel of an old save, which does not know the region of the search", () => {
      const { found } = storage.squirrel_selection_overlays.get(player().index)!.content!;
      remove_field(found!, "origin");

      selection_debug.squirrel.show(player(), squirrel, game.tick);
      assert.equal(2, searches);
      selection_debug.squirrel.show(player(), squirrel, game.tick);
      assert.equal(2, searches);
    });
  });
});

function inventory(): LuaInventory {
  return player().get_main_inventory()!;
}

function spawn(name: string, dx: number): LuaEntity {
  const entity = surface().create_entity({ name, position: { x: ORIGIN.x + dx, y: ORIGIN.y }, force: "player" });
  assert.is_not_nil(entity);
  return entity!;
}

// While the player has opened an armor item, player.opened is a LuaEquipmentGrid, which has no name and no unit_number. The
// tests with a chest show that an opened entity still works.
describe("selection squirrel with an open window", () => {
  let player_position: MapPosition;
  let squirrel: LuaEntity;

  before_each(() => {
    selection_debug.squirrel.reset();
    set_up(ORIGIN);
    inventory().clear();
    player_position = player().physical_position;
    // Near enough to open the chest.
    player().teleport({ x: ORIGIN.x + 3, y: ORIGIN.y }, surface());
    const squirrel_id = squirrels_debug.debug_spawn_squirrel(surface().index, ORIGIN, game.tick);
    const entity = squirrels.entity_for_squirrel_id(squirrel_id);
    assert.is_not_nil(entity);
    squirrel = entity!;
  });

  after_each(() => {
    // First, because a changed selection reads what is open.
    player().opened = undefined;
    selection_debug.squirrel.reset();
    remove_field(player(), "selected");
    inventory().clear();
    player().teleport(player_position, surface());
    tear_down();
  });

  const windows: { name: string; object_name: string; open: (this: void) => void }[] = [
    {
      name: "an armor item",
      object_name: "LuaEquipmentGrid",
      open() {
        inventory().insert({ name: "modular-armor" });
        const [armor] = inventory().find_item_stack("modular-armor");
        player().opened = armor;
      },
    },
    {
      name: "a chest",
      object_name: "LuaEntity",
      open() {
        player().opened = spawn("wooden-chest", 6);
      },
    },
  ];

  for (const window of windows) {
    function assert_open(): void {
      const { opened } = player();
      assert.is_not_nil(opened);
      assert.equal(window.object_name, opened!.object_name);
    }

    function lock_squirrel(): SquirrelSelectionLock {
      player().selected = squirrel;
      selection_debug.update_for_player(player(), game.tick);
      const lock = selection_debug.squirrel.lock_state(player().index);
      assert.is_not_nil(lock);
      return lock!;
    }

    it(`keeps the lock on the squirrel for a moment while the player has opened ${window.name}`, () => {
      const lock = lock_squirrel();
      remove_field(player(), "selected");
      window.open();
      assert_open();

      selection.refresh_locked_squirrel_selections(game.tick + 1);

      assert.equal(lock, selection_debug.squirrel.lock_state(player().index));
      assert_open();
    });

    it(`goes back to the squirrel from another entity while the player has opened ${window.name}`, () => {
      const lock = lock_squirrel();
      const furnace = spawn("stone-furnace", -6);
      // Without the lock, the selection event of the furnace does not go back to the squirrel.
      selection_debug.squirrel.clear_lock(player().index);
      player().selected = furnace;
      storage.squirrel_selection_locks.set(player().index, lock);
      window.open();
      assert_open();
      assert.equal(furnace, player().selected);

      assert.equal(squirrel, selection_debug.squirrel.refresh(player(), game.tick + 1));
      assert_open();
    });

    it(`reports rough handling while the player has opened ${window.name}`, () => {
      window.open();
      assert_open();

      const incident = incidents.report_rough_handling(squirrel, player(), game.tick);

      assert.is_not_nil(incident);
      assert.equal("rough-handling", incident!.kind);
      assert_open();
    });
  }
});

function spawn_chest(dx: number): LuaEntity {
  const entity = surface().create_entity({
    name: "wooden-chest",
    position: { x: ORIGIN.x + dx, y: ORIGIN.y + 4 },
    force: "player",
  });
  assert.is_not_nil(entity);
  return entity!;
}

function current_lock(): SquirrelSelectionLock {
  const current = selection_debug.squirrel.lock_state(player().index);
  assert.is_not_nil(current);
  return current!;
}

function refresh(tick: uint32): LuaEntity | undefined {
  return selection_debug.squirrel.refresh(player(), tick);
}

function click(entity: LuaEntity, tick: uint32): void {
  player().selected = entity;
  assert.equal(entity, refresh(tick));
}

/**
 * Moves the cursor, but the mod does not react to it yet. Otherwise, the selection event goes back to the squirrel at
 * once.
 */
function move_cursor_to(entity: LuaEntity | undefined): void {
  const held = selection_debug.squirrel.lock_state(player().index);
  selection_debug.squirrel.clear_lock(player().index);
  if (entity) player().selected = entity;
  else remove_field(player(), "selected");
  if (held) storage.squirrel_selection_locks.set(player().index, held);
  else selection_debug.squirrel.clear_lock(player().index);
  assert.equal(entity, player().selected);
}

// The mod holds the selection of a squirrel for a while after the cursor left it.
describe("selection squirrel hold", () => {
  const HOLD = constants.squirrel_selection_hold_ticks;
  let player_position: MapPosition;
  let squirrel: LuaEntity;
  let start: uint32;
  let other_surface: LuaSurface | undefined;

  function spawn_squirrel(dx: number): LuaEntity {
    const squirrel_id = squirrels_debug.debug_spawn_squirrel(surface().index, { x: ORIGIN.x + dx, y: ORIGIN.y }, start);
    const entity = squirrels.entity_for_squirrel_id(squirrel_id);
    assert.is_not_nil(entity);
    return entity!;
  }

  before_each(() => {
    selection_debug.squirrel.reset();
    set_up(ORIGIN);
    start = game.tick;
    player_position = player().physical_position;
    player().teleport({ x: ORIGIN.x + 3, y: ORIGIN.y }, surface());
    squirrel = spawn_squirrel(0);
  });

  after_each(() => {
    player().opened = undefined;
    selection_debug.squirrel.reset();
    remove_field(player(), "selected");
    player().teleport(player_position, surface());
    if (other_surface) {
      game.delete_surface(other_surface);
      other_surface = undefined;
    }
    tear_down();
  });

  it("goes back to the squirrel until the hold time is over", () => {
    const chest = spawn_chest(6);
    click(squirrel, start);

    move_cursor_to(chest);
    assert.equal(squirrel, refresh(start + HOLD));
    assert.equal(squirrel, player().selected);

    move_cursor_to(chest);
    assert.is_nil(refresh(start + HOLD + 1));
    assert.equal(chest, player().selected);
    assert.is_nil(selection_debug.squirrel.lock_state(player().index));
  });

  it("starts the hold time again only when the player selects the squirrel", () => {
    click(squirrel, start);
    const first_end = current_lock().expires_tick;
    move_cursor_to(spawn_chest(6));

    // The mod goes back to the squirrel. The selection event of that can come in the next tick.
    assert.equal(squirrel, refresh(start + 100));
    assert.equal(squirrel, refresh(start + 100));
    assert.equal(first_end, current_lock().expires_tick);
    assert.equal(squirrel, refresh(start + 101));
    assert.equal(first_end, current_lock().expires_tick);

    assert.equal(squirrel, refresh(start + 102));
    assert.is_true(current_lock().expires_tick > first_end);
  });

  it("follows the squirrel when it sits down on a belt", () => {
    const belts = theft_scene.create_belt_line({ x: ORIGIN.x + 10, y: ORIGIN.y + 6 }, 4, "iron-plate", 0);
    const squirrel_id = squirrels.squirrel_id_for_entity(squirrel)!;
    click(squirrel, start);
    move_cursor_to(spawn_chest(6));
    assert.equal(squirrel, refresh(start + 1));

    squirrels_debug.debug_force_belt_sit(surface().index, squirrel_id, belts[0]!.position, start + 1);
    const sitting = squirrels.entity_for_squirrel_id(squirrel_id)!;
    assert.equal(constants.names.squirrel_sitting, sitting.name);
    move_cursor_to(sitting);
    assert.equal(sitting, refresh(start + 2));

    assert.equal(sitting.unit_number, current_lock().squirrel_unit_number);
  });

  it("goes back to the squirrel at most every ten ticks", () => {
    const chest = spawn_chest(6);
    click(squirrel, start);

    move_cursor_to(chest);
    selection.refresh_locked_squirrel_selections(start + 1);
    assert.equal(squirrel, player().selected);

    // A new click does not bring the next time forward.
    click(squirrel, start + 5);
    move_cursor_to(chest);
    selection.refresh_locked_squirrel_selections(start + 10);
    assert.equal(chest, player().selected);

    selection.refresh_locked_squirrel_selections(start + 11);
    assert.equal(squirrel, player().selected);
  });

  it("goes back at once with a lock from an old save, which has no next time", () => {
    click(squirrel, start);
    remove_field(current_lock(), "next_refresh_tick");
    move_cursor_to(spawn_chest(6));

    selection.refresh_locked_squirrel_selections(start + 1);

    assert.equal(squirrel, player().selected);
  });

  it("goes back at once when the squirrel was still selected in the tick before", () => {
    click(squirrel, start);
    selection.refresh_locked_squirrel_selections(start + 1);

    move_cursor_to(spawn_chest(6));
    selection.refresh_locked_squirrel_selections(start + 2);

    assert.equal(squirrel, player().selected);
  });

  it("holds the squirrel that the player selected last", () => {
    const other = spawn_squirrel(8);

    for (const [first, second] of [
      [squirrel, other],
      [other, squirrel],
    ] as const) {
      selection_debug.squirrel.reset();
      click(first, start);
      move_cursor_to(second);
      selection.refresh_locked_squirrel_selections(start + 1);

      assert.equal(second, player().selected);
      assert.equal(second.unit_number, current_lock().squirrel_unit_number);
    }
  });

  it("lasts for 20 ticks after the player looks away", () => {
    click(squirrel, start);
    move_cursor_to(undefined);

    assert.is_nil(refresh(start + 1));
    assert.is_nil(refresh(start + 20));
    assert.is_not_nil(selection_debug.squirrel.lock_state(player().index));

    assert.is_nil(refresh(start + 21));
    assert.is_nil(selection_debug.squirrel.lock_state(player().index));
  });

  it("lasts for the whole 20 ticks again after the player came back to the squirrel", () => {
    click(squirrel, start);
    move_cursor_to(spawn_chest(6));
    assert.equal(squirrel, refresh(start + 1));

    move_cursor_to(undefined);
    assert.is_nil(refresh(start + 1));
    move_cursor_to(squirrel);
    assert.equal(squirrel, refresh(start + 2));

    move_cursor_to(undefined);
    assert.is_nil(refresh(start + 21));
    assert.is_not_nil(selection_debug.squirrel.lock_state(player().index));
  });

  it("lasts for the whole 20 ticks again after the player pointed at a chest", () => {
    // From another surface, the mod cannot go back to the squirrel, which would start the 20 ticks again too.
    const other = create_second_surface(ORIGIN);
    const chest = other.create_entity({ name: "wooden-chest", position: ORIGIN, force: "player" });
    assert.is_not_nil(chest);
    click(squirrel, start);
    player().teleport({ x: ORIGIN.x + 3, y: ORIGIN.y }, other);

    move_cursor_to(undefined);
    assert.is_nil(refresh(start + 1));
    move_cursor_to(chest);
    assert.is_nil(refresh(start + 2));
    move_cursor_to(undefined);
    assert.is_nil(refresh(start + 21));
    assert.is_not_nil(selection_debug.squirrel.lock_state(player().index));

    assert.is_nil(refresh(start + 41));
    assert.is_nil(selection_debug.squirrel.lock_state(player().index));
  });

  it("leaves another selected entity and its window alone when it lets go of the squirrel", () => {
    const chest = spawn_chest(6);
    move_cursor_to(chest);
    player().opened = chest;
    selection_debug.squirrel.show(player(), squirrel, start);

    selection.clear_squirrel_of_player(player());

    assert.equal(chest, player().selected);
    assert.equal(chest, player().opened);
    assert.is_nil(selection_debug.squirrel.state(player().index));
    assert.is_nil(player().gui.left[PANEL_NAME]);
  });

  it("ends when the player points at the entity that they opened", () => {
    const chest = spawn_chest(6);
    click(squirrel, start);
    move_cursor_to(chest);
    player().opened = chest;

    assert.is_nil(refresh(start + 1));

    assert.equal(chest, player().selected);
    assert.is_nil(selection_debug.squirrel.lock_state(player().index));
  });

  it("goes on when the player points at another entity than the one that they opened", () => {
    const opened = spawn_chest(6);
    const newer = spawn_chest(8);
    click(squirrel, start);
    move_cursor_to(newer);
    player().opened = opened;

    assert.equal(squirrel, refresh(start + 1));
    assert.equal(squirrel, player().selected);
  });

  it("ends when the squirrel is gone", () => {
    const chest = spawn_chest(6);
    click(squirrel, start);
    move_cursor_to(chest);
    squirrel.destroy();

    assert.is_nil(refresh(start + 1));

    assert.equal(chest, player().selected);
    assert.is_nil(selection_debug.squirrel.lock_state(player().index));
  });

  it("does not take anything on another surface for the squirrel", () => {
    const other = game.create_surface(`squirrel-selection-test-${game.tick}`);
    other_surface = other;

    function spawn_there(name: string, dx: number): LuaEntity {
      const entity = other.create_entity({ name, position: { x: ORIGIN.x + dx, y: ORIGIN.y }, force: "player" });
      assert.is_not_nil(entity);
      return entity!;
    }

    other.request_to_generate_chunks(ORIGIN, 1);
    other.force_generate_chunk_requests();
    // One squirrel is older than the selected one, and one is newer.
    const older = spawn_there(constants.names.squirrel, 20);
    const held = spawn_squirrel(12);
    const newer = spawn_there(constants.names.squirrel, -20);
    const chest = spawn_there("wooden-chest", 6);
    const pointed = spawn_there("wooden-chest", -6);

    const found: Record<string, LuaEntity | false> = {};
    for (const [name, entity] of pairs({ older, newer, chest })) {
      player().teleport({ x: ORIGIN.x + 3, y: ORIGIN.y }, surface());
      click(held, start);
      held.teleport(entity.position);
      player().teleport({ x: ORIGIN.x + 3, y: ORIGIN.y }, other);
      move_cursor_to(pointed);
      found[name] = refresh(start + 1) ?? false;
    }

    assert.same({ older: false, newer: false, chest: false }, found);
  });

  it("ignores a player that is gone", () => {
    const gone: uint32 = 99;
    storage.squirrel_selection_locks.set(gone, {
      surface_index: surface().index,
      expires_tick: start + HOLD,
      next_refresh_tick: start,
    });

    selection.clear_squirrel_of_player(undefined);
    assert.is_nil(selection_debug.squirrel.refresh(undefined, start));
    selection.refresh_locked_squirrel_selections(start + 1);

    assert.equal(start, storage.squirrel_selection_locks.get(gone)!.next_refresh_tick);
  });
});
