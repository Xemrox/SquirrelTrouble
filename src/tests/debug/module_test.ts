// Behavioral tests for scripts/debug/module.ts. All of them call the commands of the debug remote: on squirrels in a small
// forest, on places and players that do not exist, and on the lists that a playtest reads. The remote has no player as the
// cause of a squirrel's death.

import type { LuaEntity, LuaPlayer, MapPosition, uint32 } from "factorio:runtime";
import * as constants from "../../scripts/constants";
import * as delayed_tasks from "../../scripts/delayed_tasks";
import * as habitat_debug from "../../scripts/habitat/debug";
import * as regions from "../../scripts/regions/module";
import type { RegionReport } from "../../scripts/regions/module";
import * as selection_debug from "../../scripts/selection/debug";
import * as selection from "../../scripts/selection/module";
import * as squirrels_debug from "../../scripts/squirrels/debug";
import * as squirrels from "../../scripts/squirrels/module";
import type { Incident, SquirrelMode, SquirrelSelectionLock, SquirrelState } from "../../scripts/storage";
import { set_up, spawn_forest, surface, tear_down } from "../scene";

const ORIGIN = { x: 3000, y: 2800 };
// No surface has these indexes: one is below and one is above every real index.
const LOWER_SURFACE_INDEX = 0;
const MISSING_SURFACE_INDEX = 9999;
// Factorio visits keys above 1024 in the order they were added.
const HIGH_ID = 5000;

// The tests replace this, so it needs a type that can change.
const changeable_constants: { debug_squirrel_selection_overlay: boolean } = constants;

/** What `debug_get_squirrel_report` returns, as far as these tests read it. */
type SquirrelReport = {
  squirrels: { squirrel_id: uint32; state: SquirrelState; mode: SquirrelMode; position: MapPosition }[];
};

function player(): LuaPlayer {
  return game.players[1]!;
}

function missing_player_index(): uint32 {
  return game.players.length() + 1;
}

/** Calls a command of the debug remote. The caller names the type of its result. */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- remote.call() works in the same way
const call = <Result>(command: string, ...args: unknown[]) =>
  remote.call<(...values: unknown[]) => Result>(constants.mod_name, command, ...args);

function build(name: string, x_offset: number): LuaEntity {
  const entity = surface().create_entity({
    name,
    position: { x: ORIGIN.x + x_offset, y: ORIGIN.y },
    force: "player",
  });
  assert.is_not_nil(entity);
  return entity!;
}

function spawn_squirrel_in_forest(): LuaMultiReturn<[squirrel_id: uint32, entity: LuaEntity]> {
  spawn_forest(18, ORIGIN);
  const squirrel_id: uint32 = call("debug_spawn_squirrel", surface().index, ORIGIN.x + 6, ORIGIN.y);
  const entity = squirrels.entity_for_squirrel_id(squirrel_id);
  assert.is_not_nil(entity);
  return $multi(squirrel_id, entity!);
}

function fresh_region_report(position: MapPosition): RegionReport {
  return regions.get_region_report_at_position(surface(), position, { fresh: true });
}

function squirrel_state_at(position: MapPosition): SquirrelState {
  return call("debug_squirrel_state_at_position", surface().index, position.x, position.y);
}

function incident_ids(entries: { incident_id: uint32 }[]): uint32[] {
  return entries.map(({ incident_id }) => incident_id);
}

function add_incident(incident_id: uint32, surface_index: uint32): void {
  storage.squirrel_incidents.set(incident_id, {
    incident_id,
    surface_index,
    player_index: 1,
    kind: "rough-handling",
    tick: game.tick,
    region_x: 0,
    region_y: 0,
    position: ORIGIN,
    marker_position: ORIGIN,
    message_key: "",
  });
}

describe("debug remote", () => {
  before_each(() => {
    set_up(ORIGIN);
  });

  after_each(tear_down);

  it("starts grief, but notes no squirrel death and no incident when the debug remote kills a squirrel", () => {
    const [squirrel_id, entity] = spawn_squirrel_in_forest();
    const position = entity.position;
    assert.not_equal("grieving", squirrel_state_at(position));

    assert.is_true(call("debug_kill_squirrel", squirrel_id));

    assert.is_nil(squirrels.entity_for_squirrel_id(squirrel_id));
    assert.equal(0, fresh_region_report(position).recent_squirrel_deaths);
    assert.equal("grieving", squirrel_state_at(position));
    assert.equal(0, call<Incident[]>("debug_get_squirrel_incidents", surface().index).length);
  });

  it("exposes remote/debug inspection for squirrel state and local nuisance actions", () => {
    const [squirrel_id] = spawn_squirrel_in_forest();
    const report: SquirrelReport = call("debug_get_squirrel_report", surface().index);

    assert.is_number(squirrel_id);
    assert.equal(1, report.squirrels.length);
    assert.equal(squirrel_id, report.squirrels[0]!.squirrel_id);
    assert.is_string(report.squirrels[0]!.state);
    assert.is_string(report.squirrels[0]!.mode);
    assert.is_table(report.squirrels[0]!.position);
  });

  it("starts the fear of a squirrel at the tick that the debug command for a step gets", () => {
    const [squirrel_id, entity] = spawn_squirrel_in_forest();
    const tick = game.tick + 600;

    call("debug_handle_player_step", player().index, entity.position.x, entity.position.y, tick);

    assert.equal(tick + constants.squirrel_fear_duration, squirrels_debug.snapshot(squirrel_id)!.fear_until_tick);
  });

  it("ignores a step of a player that does not exist", () => {
    const [squirrel_id, entity] = spawn_squirrel_in_forest();

    call("debug_handle_player_step", missing_player_index(), entity.position.x, entity.position.y);

    assert.not_equal("flee", squirrels_debug.snapshot(squirrel_id)!.mode);
  });

  it("can clear all squirrels on a surface in one debug call", () => {
    spawn_squirrel_in_forest();
    call("debug_force_region_squirrels", surface().index, ORIGIN.x + 10, ORIGIN.y);

    const before: SquirrelReport = call("debug_get_squirrel_report", surface().index);
    const destroyed: uint32 = call("debug_clear_surface_squirrels", surface().index);
    const after: SquirrelReport = call("debug_get_squirrel_report", surface().index);

    assert.is_true(before.squirrels.length >= 2);
    assert.equal(before.squirrels.length, destroyed);
    assert.equal(0, after.squirrels.length);
  });

  it("creates a table that is missing in the storage before a command runs", () => {
    const stored: Partial<Record<"feeders", object>> = storage;
    remove_field(stored, "feeders");

    assert.equal(0, call("debug_sync_feeders", surface().index));

    assert.same({}, storage.feeders);
  });

  it("finds a feeder that the mod does not know yet, and counts that it now shows nuts", () => {
    const feeder = build(constants.names.feeder, 0);
    feeder
      .get_inventory(defines.inventory.chest)!
      .insert({ name: constants.names.nut, count: constants.feeder_visual_stock_threshold });
    storage.feeders = new LuaMap();

    assert.equal(1, call("debug_sync_feeders", surface().index));

    assert.is_true(storage.feeders.has(feeder.unit_number!));
  });

  it("seeds a nut tree also in a small group of trees, when the caller names no count", () => {
    spawn_forest(4, ORIGIN);

    assert.equal(
      1,
      call("seed_nut_trees_in_area", surface().index, ORIGIN.x - 32, ORIGIN.y - 32, ORIGIN.x + 32, ORIGIN.y + 32),
    );
  });

  describe("without the surface, the player or the entity", () => {
    const overlay_enabled = constants.debug_squirrel_selection_overlay;

    before_each(() => {
      // Without this option, the command for the squirrel overlay always returns nothing.
      changeable_constants.debug_squirrel_selection_overlay = true;
    });

    after_each(() => {
      changeable_constants.debug_squirrel_selection_overlay = overlay_enabled;
      selection.reset();
    });

    for (const command of [
      "get_region_at_position",
      "debug_resolve_survey",
      "debug_get_survey_station_state",
      "debug_get_survey_cluster",
      "force_recompute_at_position",
      "get_region_by_coord",
      "debug_find_relocation_destination",
    ]) {
      it(`returns nothing for a surface that does not exist: ${command}`, () => {
        assert.is_nil(call(command, MISSING_SURFACE_INDEX, 0, 0));
      });
    }

    it("seeds and spawns nothing on a surface that does not exist", () => {
      assert.equal(0, call("seed_nut_trees_in_area", MISSING_SURFACE_INDEX, 0, 0, 32, 32));
      assert.equal(0, call("debug_seed_squirrel_chunk", MISSING_SURFACE_INDEX, 0, 0));
      assert.equal(0, call("ensure_starting_grove", MISSING_SURFACE_INDEX));
      assert.equal(0, call("debug_force_region_squirrels", MISSING_SURFACE_INDEX, 0, 0));
    });

    for (const [command, entity_name] of pairs({
      debug_show_survey_overlay: constants.names.survey_station,
      debug_show_squirrel_overlay: constants.names.squirrel,
      debug_show_squirrel_panel: constants.names.squirrel,
      debug_show_feeder_overlay: constants.names.feeder,
    })) {
      it(`shows nothing without a player, a surface or an entity: ${command}`, () => {
        const position = build(entity_name, 0).position;

        assert.is_nil(call(command, missing_player_index(), surface().index, position.x, position.y));
        assert.is_nil(call(command, player().index, MISSING_SURFACE_INDEX, position.x, position.y));
        assert.is_nil(call(command, player().index, surface().index, position.x + 10, position.y));
      });
    }

    for (const command of ["debug_show_squirrel_overlay", "debug_show_squirrel_panel"]) {
      it(`keeps what the player sees when there is no squirrel at the position: ${command}`, () => {
        const [, entity] = spawn_squirrel_in_forest();
        const { x, y } = entity.position;
        assert.is_not_nil(call(command, player().index, surface().index, x, y));

        assert.is_nil(call(command, player().index, surface().index, x + 20, y + 20));

        assert.is_not_nil(call("debug_get_squirrel_panel_state", player().index));
      });
    }

    it("does nothing with a squirrel that does not exist", () => {
      const [squirrel_id, entity] = spawn_squirrel_in_forest();

      assert.is_nil(call("debug_relocate_squirrel", squirrel_id + 1));
      assert.is_false(call("debug_kill_squirrel", squirrel_id + 1));
      assert.is_true(entity.valid);
    });

    it("relocates no squirrel when the caller gives false instead of a player", () => {
      const [squirrel_id] = spawn_squirrel_in_forest();

      assert.is_nil(call("debug_relocate_squirrel", squirrel_id, false));
    });

    it("finds no selection of a player that does not exist", () => {
      assert.is_nil(call("debug_refresh_player_selection", missing_player_index()));
    });
  });

  describe("survey and region commands", () => {
    it("ignores a selected station with only one coordinate", () => {
      const result: { anchor_position: MapPosition; station_powered: boolean } = call(
        "debug_resolve_survey",
        surface().index,
        ORIGIN.x,
        ORIGIN.y,
        ORIGIN.x,
      );

      assert.same(ORIGIN, result.anchor_position);
      assert.is_false(result.station_powered);
    });

    it("ignores a selected station with only the second coordinate", () => {
      const result: { mode: string } = call(
        "debug_resolve_survey",
        surface().index,
        ORIGIN.x,
        ORIGIN.y,
        undefined,
        ORIGIN.y,
      );

      assert.is_string(result.mode);
    });

    it("computes a region that was not computed yet before it returns it by its coordinates", () => {
      spawn_forest(6, ORIGIN);
      const { x, y } = regions.position_to_region_coord(ORIGIN);

      assert.is_true(call<RegionReport>("get_region_by_coord", surface().index, x, y).tree_count > 0);
    });

    it("tells the energy of a survey station, and nothing where no station is", () => {
      const station = build(constants.names.survey_station, 0);
      station.energy = 0;
      assert.same(
        { energy: 0, powered: false },
        call("debug_get_survey_station_state", surface().index, ORIGIN.x, ORIGIN.y),
      );

      station.energy = 1000;
      assert.same(
        { energy: 1000, powered: true },
        call("debug_get_survey_station_state", surface().index, ORIGIN.x, ORIGIN.y),
      );

      assert.is_nil(call("debug_get_survey_station_state", surface().index, ORIGIN.x + 10, ORIGIN.y));
    });

    it("reports the whole forest around a position, and one region by its coordinates", () => {
      // The corner of four regions, so that the place covers them completely.
      const corner = { x: 47 * constants.region_tile_span, y: 44 * constants.region_tile_span };
      set_up(corner);
      // The border between two regions divides these trees: 6 in the west and 12 in the east. No tree stands on the
      // border, because both regions would count it.
      const origin = { x: corner.x - 6, y: corner.y - 14 };
      spawn_forest(18, origin);
      const west = regions.position_to_region_coord(origin);

      const cluster: { member_regions: unknown[]; tree_count: number } = call(
        "debug_get_survey_cluster",
        surface().index,
        origin.x,
        origin.y,
      );

      assert.same(
        [
          { region_x: west.x, region_y: west.y },
          { region_x: west.x + 1, region_y: west.y },
        ],
        cluster.member_regions,
      );
      assert.equal(18, cluster.tree_count);
      assert.equal(6, call<RegionReport>("get_region_by_coord", surface().index, west.x, west.y).tree_count);
      assert.equal(12, call<RegionReport>("get_region_by_coord", surface().index, west.x + 1, west.y).tree_count);
    });

    it("queues the regions around a player who did not move, unless the caller does not force it", () => {
      call("debug_enqueue_active_regions");
      storage.region_refresh_queue = [];
      storage.region_refresh_enqueued = new LuaMap();

      assert.equal(0, call("debug_enqueue_active_regions", false));
      assert.is_true(call<uint32>("debug_enqueue_active_regions") > 0);
    });
  });

  it("recovers a harvested nut tree at once and counts it", () => {
    const nut_tree = build(constants.names.nut_tree, 0);
    const position = nut_tree.position;
    habitat_debug.on_tree_removed(nut_tree, true, undefined, game.tick);
    assert.equal(1, storage.pending_entity_replacements.length);
    nut_tree.destroy();
    delayed_tasks.run_due(game.tick + 1);
    assert.is_nil(surface().find_entity(constants.names.nut_tree, position));

    assert.equal(1, call("force_recover_all_harvested_nut_trees", surface().index));

    assert.is_not_nil(surface().find_entity(constants.names.nut_tree, position));
  });

  it("tells which item a squirrel wants more", () => {
    assert.is_true(
      call<number>("debug_squirrel_item_desirability", constants.names.nut) >
        call<number>("debug_squirrel_item_desirability", "iron-plate"),
    );
    assert.equal(0, call("debug_squirrel_item_desirability", "no-such-item"));
  });

  describe("lists", () => {
    it("lists the incidents of the chosen surface by id, or of all surfaces", () => {
      add_incident(HIGH_ID + 4, surface().index);
      add_incident(HIGH_ID + 2, surface().index);
      add_incident(HIGH_ID + 5, LOWER_SURFACE_INDEX);
      add_incident(HIGH_ID + 3, surface().index);
      add_incident(HIGH_ID + 1, MISSING_SURFACE_INDEX);

      assert.same(
        [HIGH_ID + 2, HIGH_ID + 3, HIGH_ID + 4],
        incident_ids(call("debug_get_squirrel_incidents", surface().index)),
      );
      assert.same(
        [HIGH_ID + 1, HIGH_ID + 2, HIGH_ID + 3, HIGH_ID + 4, HIGH_ID + 5],
        incident_ids(call("debug_get_squirrel_incidents")),
      );
    });

    it("lists the feedback of the chosen player, or of all players", () => {
      for (const index of [1, 2, 3]) {
        storage.squirrel_retaliation_feedback.push({
          kind: "death-site-pin",
          player_index: index,
          incident_id: index,
          expires_tick: game.tick + 100,
        });
      }

      assert.same([2], incident_ids(call("debug_get_retaliation_feedback", 2)));
      assert.same([1, 2, 3], incident_ids(call("debug_get_retaliation_feedback")));
      assert.same([1, 2, 3], incident_ids(call("debug_get_retaliation_feedback", false)));
    });
  });

  describe("selection commands", () => {
    before_each(() => {
      player().teleport({ x: ORIGIN.x, y: ORIGIN.y - 6 }, surface());
    });

    after_each(() => {
      remove_field(player(), "selected");
      selection.reset();
      player().teleport({ x: 0, y: 0 }, surface());
    });

    it("names the selected entity also when it is not a squirrel", () => {
      const chest = build("wooden-chest", 0);
      player().selected = chest;

      assert.same(
        { name: "wooden-chest", unit_number: chest.unit_number, surface_index: surface().index },
        call("debug_refresh_player_selection", player().index),
      );
    });

    it("locks a selected squirrel from the given tick, or from the current tick", () => {
      const [, entity] = spawn_squirrel_in_forest();
      player().selected = entity;
      const later = game.tick + 600;

      const cases: { given?: uint32; expected: uint32 }[] = [
        { expected: game.tick },
        { given: later, expected: later },
      ];
      for (const { given, expected } of cases) {
        selection_debug.squirrel.clear_lock(player().index);
        call("debug_refresh_player_selection", player().index, given);

        const lock: SquirrelSelectionLock = call("debug_get_squirrel_selection_lock", player().index);
        assert.equal(expected, lock.next_refresh_tick);
        assert.equal(expected + constants.squirrel_selection_hold_ticks, lock.expires_tick);
      }
    });

    it("has no squirrel overlay when only the panel is there", () => {
      const [, entity] = spawn_squirrel_in_forest();

      const shown: { render_count: uint32 } = call(
        "debug_show_squirrel_panel",
        player().index,
        surface().index,
        entity.position.x,
        entity.position.y,
      );

      assert.equal(0, shown.render_count);
      assert.is_not_nil(call("debug_get_squirrel_panel_state", player().index));
      assert.is_nil(call("debug_get_squirrel_overlay_state", player().index));
    });

    it("confirms that it refreshed the locked selections", () => {
      assert.is_true(call("debug_refresh_locked_squirrel_selections"));
    });
  });
});
