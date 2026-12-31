import type {
  LocalisedString,
  LuaEntity,
  LuaForce,
  LuaPlayer,
  LuaSurface,
  MapPosition,
  uint32,
} from "factorio:runtime";
import * as constants from "../constants";
import { named, tell_builder, type EntityKind } from "../entity_kinds";
import * as regions from "../regions/module";
import type { SurveyState } from "../storage";
import * as nearest from "../util/nearest";
import * as technologies from "../util/technologies";
import * as lifecycle from "./lifecycle";
import type { DescribedSelection, SelectionShape, SelectionState, SelectionView } from "./lifecycle";

type RegionReport = ReturnType<typeof regions.get_region_report_at_position>;
type ClusterReport = ReturnType<typeof regions.get_forest_cluster_report_at_position>;

export interface SurveySelectionState extends SelectionState, SurveyState {}

export interface SurveyRequest {
  mode: "research-required" | "exact" | "power-required" | "broad";
  anchor_position: MapPosition;
  station?: LuaEntity;
  source?: "selected" | "nearby";
}

function localized_driver(driver: string): LocalisedString {
  return [`message.squirrel-madness-driver-${driver}`];
}

function join_localized_labels(labels: LocalisedString[]): LocalisedString {
  let joined: LocalisedString;

  for (const label of labels) joined = joined === undefined ? label : ["", joined, ", ", label];

  return joined ?? ["message.squirrel-madness-no-dominant-forces"];
}

function print_broad_region_report(player: LuaPlayer, region: RegionReport): void {
  const driver_labels: LocalisedString[] = [];

  for (const driver of region.drivers) driver_labels.push(localized_driver(driver));

  player.print([
    "message.squirrel-madness-region-broad-report",
    [`message.squirrel-madness-band-${region.forest_health_band}`],
    [`message.squirrel-madness-band-${region.squirrel_unrest_band}`],
    [`message.squirrel-madness-band-${region.squirrel_trust_band}`],
    [`message.squirrel-madness-band-${region.habitat_pressure_band}`],
  ]);
  player.print(["message.squirrel-madness-region-broad-forces", join_localized_labels(driver_labels)]);
}

function print_cluster_report(player: LuaPlayer, cluster: ClusterReport): void {
  player.print([
    "message.squirrel-madness-cluster-report",
    cluster.forest_health,
    [`message.squirrel-madness-band-${cluster.forest_health_band}`],
    cluster.squirrel_unrest,
    [`message.squirrel-madness-band-${cluster.squirrel_unrest_band}`],
    cluster.squirrel_trust,
    [`message.squirrel-madness-band-${cluster.squirrel_trust_band}`],
    cluster.habitat_pressure,
    [`message.squirrel-madness-band-${cluster.habitat_pressure_band}`],
  ]);
  player.print([
    "message.squirrel-madness-region-factors",
    cluster.tree_count,
    cluster.sapling_count,
    cluster.nut_tree_count,
    cluster.stocked_feeders,
    cluster.feeder_count,
    cluster.recent_tree_loss,
    cluster.rolling_pollution,
  ]);
  player.print([
    "message.squirrel-madness-region-forces",
    cluster.canopy_score,
    cluster.nut_tree_bonus,
    cluster.stocked_feeder_bonus,
    cluster.reforestation_bonus,
    cluster.empty_feeder_penalty,
    cluster.recent_tree_loss_penalty,
    cluster.rolling_pollution_penalty,
    cluster.squirrel_death_penalty,
    cluster.rough_handling_penalty,
    cluster.relocation_bonus,
  ]);
}

function survey_panel_driver_labels(cluster: ClusterReport): LocalisedString {
  const labels: LocalisedString[] = [];

  for (const driver of cluster.drivers) labels.push(localized_driver(driver));

  return join_localized_labels(labels);
}

export function is_powered_station(entity: LuaEntity | undefined): boolean | undefined {
  return entity && entity.valid && entity.name === constants.names.survey_station && entity.energy > 0;
}

function describe_station(_: LuaPlayer, station: LuaEntity, tick: uint32): DescribedSelection {
  const cluster = regions.get_forest_cluster_report_at_position(station.surface, station.position, tick);
  const powered = is_powered_station(station);
  const shapes: SelectionShape[] = [];

  // Draw the regions the report actually aggregates. This used to be a circle of survey_station_exact_radius (24 tiles),
  // which is the range within which a player can trigger a survey, not the area being surveyed: a region is
  // region_tile_span (64) tiles square and the report sums a whole cluster of them. Players could not tell which area the
  // numbers described.
  for (const member of cluster.member_regions) {
    const area = regions.region_area(member.region_x, member.region_y);

    shapes.push({
      method: "draw_rectangle",
      params: {
        color: { r: 0.18, g: 0.42, b: 0.22, a: 0.1 },
        filled: true,
        left_top: area.left_top,
        right_bottom: area.right_bottom,
      },
    });
    shapes.push({
      method: "draw_rectangle",
      params: {
        color: { r: 0.52, g: 0.86, b: 0.68, a: 0.55 },
        width: 2,
        filled: false,
        left_top: area.left_top,
        right_bottom: area.right_bottom,
      },
    });
  }

  shapes.push({
    method: "draw_circle",
    params: {
      color: { r: 0.82, g: 0.94, b: 0.28, a: 0.95 },
      radius: 1.2,
      width: 2,
      filled: false,
      target: station,
    },
  });

  const state: SurveyState = {
    powered,
    region_count: cluster.region_count,
    member_regions: cluster.member_regions,
    exact_radius: constants.survey_station_exact_radius,
    tree_count: cluster.tree_count,
    forest_health: cluster.forest_health,
    squirrel_unrest: cluster.squirrel_unrest,
    squirrel_trust: cluster.squirrel_trust,
    habitat_pressure: cluster.habitat_pressure,
  };

  return {
    shapes,
    panel: {
      caption: ["entity-name.forest-survey-station"],
      width: 280,
      labels: [
        powered
          ? ["gui.squirrel-madness-survey-panel-status-working"]
          : ["gui.squirrel-madness-survey-panel-status-unpowered"],
        ["gui.squirrel-madness-survey-panel-footprint"],
        [
          "gui.squirrel-madness-survey-panel-health",
          cluster.forest_health,
          [`message.squirrel-madness-band-${cluster.forest_health_band}`],
        ],
        [
          "gui.squirrel-madness-survey-panel-unrest",
          cluster.squirrel_unrest,
          [`message.squirrel-madness-band-${cluster.squirrel_unrest_band}`],
        ],
        [
          "gui.squirrel-madness-survey-panel-trust",
          cluster.squirrel_trust,
          [`message.squirrel-madness-band-${cluster.squirrel_trust_band}`],
        ],
        [
          "gui.squirrel-madness-survey-panel-pressure",
          cluster.habitat_pressure,
          [`message.squirrel-madness-band-${cluster.habitat_pressure_band}`],
        ],
        [
          "gui.squirrel-madness-survey-panel-observed",
          cluster.tree_count,
          cluster.nut_tree_count,
          cluster.sapling_count,
        ],
        ["gui.squirrel-madness-survey-panel-feeders", cluster.stocked_feeders, cluster.feeder_count],
        ["gui.squirrel-madness-survey-panel-forces", survey_panel_driver_labels(cluster)],
      ],
    },
    state,
  };
}

interface SurveySelection extends SelectionView {
  show: (this: void, player: LuaPlayer, entity: LuaEntity, tick: uint32) => SurveySelectionState | undefined;
  state: (this: void, player_index: uint32) => SurveySelectionState | undefined;
}

// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- describe_station() returns the values of SurveyState
const view = lifecycle.new({
  storage_key: "survey_station_overlays",
  panel_name: "squirrel_madness_survey_station_panel",
  matches: (entity) => entity.name === constants.names.survey_station,
  describe: describe_station,
}) as SurveySelection;

export const current: (this: void, player: LuaPlayer | undefined) => LuaEntity | undefined = view.current;
export const clear: (this: void, player_index: uint32) => boolean = view.clear;
export const show: (
  this: void,
  player: LuaPlayer,
  entity: LuaEntity,
  tick: uint32,
) => SurveySelectionState | undefined = view.show;
export const refresh_all: (this: void, tick: uint32) => void = view.refresh_all;
export const clear_entity: (this: void, entity: LuaEntity) => void = view.clear_entity;
export const clear_all: (this: void) => void = view.clear_all;
export const state: (this: void, player_index: uint32) => SurveySelectionState | undefined = view.state;

export const kind: EntityKind = {
  matches: named([constants.names.survey_station]),
  built(station, event) {
    regions.mark_dirty(station.surface.index, station.position);
    tell_builder(event, "message.squirrel-madness-survey-station-placed");
  },
  removed(station) {
    clear_entity(station);
    regions.mark_dirty(station.surface.index, station.position);
  },
  cloned: { nothing_because: "Nobody keeps a record of the stations. A survey looks for one near the player." },
  moved: {
    nothing_because: "Nobody keeps a record of the stations. The overlay follows the station that the player selects.",
  },
};

export function find_nearest_station(
  surface: LuaSurface,
  position: MapPosition,
  radius: number,
): LuaEntity | undefined {
  const [station] = nearest.find(surface, position, radius, { name: constants.names.survey_station });
  return station;
}

export function resolve_request(
  force: LuaForce | undefined,
  surface: LuaSurface,
  position: MapPosition,
  selected_entity: LuaEntity | undefined,
): SurveyRequest {
  if (!technologies.force_has_technology(force, constants.technologies.forest_surveying)) {
    return { mode: "research-required", anchor_position: position };
  }

  if (selected_entity && selected_entity.valid && selected_entity.name === constants.names.survey_station) {
    return {
      mode: is_powered_station(selected_entity) ? "exact" : "power-required",
      anchor_position: selected_entity.position,
      station: selected_entity,
      source: "selected",
    };
  }

  const station = find_nearest_station(surface, position, constants.survey_station_exact_radius);
  if (station) {
    return {
      mode: is_powered_station(station) ? "exact" : "power-required",
      anchor_position: station.position,
      station,
      source: "nearby",
    };
  }

  return { mode: "broad", anchor_position: position };
}

export function print_result(player: LuaPlayer, result: SurveyRequest): void {
  if (result.mode === "research-required") {
    player.print(["message.squirrel-madness-forest-surveying-required"]);
    return;
  }

  if (result.mode === "exact") {
    print_cluster_report(
      player,
      regions.get_forest_cluster_report_at_position(player.surface, result.anchor_position, game.tick),
    );
    return;
  }

  const region = regions.get_region_report_at_position(player.surface, result.anchor_position, { fresh: true });
  print_broad_region_report(player, region);

  if (result.mode === "power-required") player.print(["message.squirrel-madness-survey-power-required"]);
  else player.print(["message.squirrel-madness-survey-exact-hint"]);
}

export function run_for_player(player: LuaPlayer | undefined): void {
  if (!(player && player.valid)) return;

  const result = resolve_request(player.force, player.surface, player.position, player.selected);
  print_result(player, result);
}
