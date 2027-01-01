// Behavioral tests for scripts/selection/survey.ts: which survey mode applies, the overlay of a survey station, and the
// exact report that an engineer gets near a powered one.

import type {
  LocalisedString,
  LuaEntity,
  LuaForce,
  LuaPlayer,
  LuaTechnology,
  MapPosition,
  ScriptRenderTarget,
  ScriptRenderTargetTable,
} from "factorio:runtime";
import { set_region_values, set_up, spawn_forest, surface, tear_down } from "../scene";
import * as constants from "../../scripts/constants";
import * as regions from "../../scripts/regions/module";
import * as selection_debug from "../../scripts/selection/debug";
import type { SurveyRequest, SurveySelectionState } from "../../scripts/selection/survey";

/** A message or a part of it: the locale key, and then its parameters. */
type Message = [key: string, ...parameters: LocalisedString[]];

/** What `debug_resolve_survey` returns. */
type ResolvedSurvey = Pick<SurveyRequest, "mode" | "anchor_position"> & {
  source?: SurveyRequest["source"] | undefined;
  station_powered: boolean;
};

const POSITION = { x: 3600, y: 3000 };
const SURVEY_PANEL = "squirrel_madness_survey_station_panel";

/** A stand-in for an engineer with the values that the survey reads. */
function engineer(values: {
  valid?: boolean;
  position?: MapPosition;
  force?: LuaForce;
  print: (this: void, message: Message) => void;
}): LuaPlayer {
  const stand_in = { surface: surface(), ...values };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the survey reads only these fields
  return stand_in as unknown as LuaPlayer;
}

/** The captions of the lines on the station panel. */
function panel_captions(player: LuaPlayer): Message[] {
  const captions: Message[] = [];
  for (const { caption } of player.gui.left[SURVEY_PANEL]!.children[0]!.children) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- each line has a locale key
    captions.push(caption as Message);
  }
  return captions;
}

/** The game gives the corner of a drawn rectangle as a table with the position. */
function corner_of(target: ScriptRenderTarget): MapPosition {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see above
  return (target as ScriptRenderTargetTable).position!;
}

/** What the station panel shows for a key, for example "forces". */
function panel_line(station: LuaEntity, key: string): Message | undefined {
  const player = game.players[1]!;
  selection_debug.survey.show(player, station, game.tick);
  let found: Message | undefined;
  for (const caption of panel_captions(player)) {
    if (caption[0] === `gui.squirrel-madness-survey-panel-${key}`) found = caption;
  }
  selection_debug.survey.clear(player.index);
  return found;
}

function keys_of(messages: Message[]): string[] {
  const keys: string[] = [];
  for (const [key] of messages) keys.push(key);
  return keys;
}

/** The locale keys and the text between them, as the player reads them. */
function flatten(text: LocalisedString): string {
  if (!Array.isArray(text)) return tostring(text);
  if (text[0] !== "") return text[0];

  let joined = "";
  for (const index of $range(1, text.length - 1)) joined += flatten(text[index]);
  return joined;
}

/** What each report shows for the band of a value, for example "calm". */
function band(name: string | undefined): Message {
  return [`message.squirrel-madness-band-${name!}`];
}

describe("selection survey report", () => {
  before_each(() => {
    set_up(POSITION);
  });

  after_each(tear_down);

  it("lists squirrel deaths, rough handling and relocations in the exact report", () => {
    regions.note_squirrel_death(surface().index, POSITION, 1, game.tick);
    regions.note_rough_handling(surface().index, POSITION, 1, game.tick);
    regions.note_successful_relocation(surface().index, POSITION, 1, game.tick);

    const printed = new LuaMap<string, Message>();
    const reader = engineer({
      print: (message) => {
        printed.set(message[0], message);
      },
    });
    selection_debug.survey.print_result(reader, { mode: "exact", anchor_position: POSITION });

    const forces = printed.get("message.squirrel-madness-region-forces");
    assert.is_table(forces);
    assert.equal(constants.squirrel_death_penalty_per_event, forces![8]);
    assert.equal(constants.squirrel_rough_handling_penalty_per_event, forces![9]);
    assert.equal(constants.relocation_bonus_per_event, forces![10]);
  });

  it("prints each value of the cluster at its place in the exact report", () => {
    const { x, y } = regions.position_to_region_coord(POSITION);
    const trees = constants.survey_cluster_min_tree_count + 100;
    set_region_values(x, y, {
      tree_count: trees,
      sapling_count: 2,
      nut_tree_count: 3,
      stocked_feeders: 4,
      feeder_count: 5,
      recent_tree_loss: 6,
      pollution: 7,
      canopy_score: 11,
      nut_tree_bonus: 12,
      stocked_feeder_bonus: 13,
      reforestation_bonus: 14,
      empty_feeder_penalty: 15,
      recent_tree_loss_penalty: 16,
      rolling_pollution_penalty: 17,
      squirrel_death_penalty: 18,
      rough_handling_penalty: 19,
      relocation_bonus: 20,
    });

    const messages: Message[] = [];
    const reader = engineer({
      print: (message) => {
        messages.push(message);
      },
    });
    selection_debug.survey.print_result(reader, { mode: "exact", anchor_position: POSITION });

    assert.same(["message.squirrel-madness-region-factors", trees, 2, 3, 4, 5, 6, 7], messages[1]);
    assert.same(["message.squirrel-madness-region-forces", 11, 12, 13, 14, 15, 16, 17, 18, 19, 20], messages[2]);
  });

  it("shows the values of the cluster report on the station panel", () => {
    const player = game.players[1]!;
    function spawn(name: string, x_offset: number): LuaEntity {
      const entity = surface().create_entity({
        name,
        position: { x: POSITION.x + x_offset, y: POSITION.y },
        force: player.force,
      });
      assert.is_not_nil(entity);
      return entity!;
    }

    const station = spawn(constants.names.survey_station, 0);
    spawn("tree-01", 6);
    spawn(constants.names.nut_tree, 9);
    spawn(constants.names.feeder, -6)
      .get_inventory(defines.inventory.chest)!
      .insert({ name: constants.names.nut, count: constants.stocked_feeder_threshold });
    spawn(constants.names.feeder, -9);

    selection_debug.survey.show(player, station, game.tick);

    const cluster = regions.get_forest_cluster_report_at_position(surface(), station.position, game.tick);
    const captions = new LuaMap<string, Message>();
    for (const caption of panel_captions(player)) captions.set(caption[0], caption);

    selection_debug.survey.clear(player.index);

    /** The index of the first parameter is 1. */
    function shown(key: string, index: number): string {
      return tostring(captions.get(`gui.squirrel-madness-survey-panel-${key}`)![index]);
    }

    assert.is_true(cluster.nut_tree_count >= 1);
    assert.is_true(cluster.feeder_count > cluster.stocked_feeders);
    assert.equal(tostring(cluster.forest_health), shown("health", 1));
    assert.equal(tostring(cluster.squirrel_unrest), shown("unrest", 1));
    assert.equal(tostring(cluster.squirrel_trust), shown("trust", 1));
    assert.equal(tostring(cluster.habitat_pressure), shown("pressure", 1));
    assert.equal(tostring(cluster.tree_count), shown("observed", 1));
    assert.equal(tostring(cluster.nut_tree_count), shown("observed", 2));
    assert.equal(tostring(cluster.stocked_feeders), shown("feeders", 1));
    assert.equal(tostring(cluster.feeder_count), shown("feeders", 2));
    assert.is_not_nil(captions.get("gui.squirrel-madness-survey-panel-forces"));
  });
});

describe("selection survey mode and station overlay", () => {
  // The corner of four regions, so that the place covers them completely.
  const CORNER = { x: 56 * constants.region_tile_span, y: 47 * constants.region_tile_span };
  let technology: LuaTechnology;
  let was_researched: boolean;

  before_each(() => {
    set_up(CORNER);
    technology = game.forces.player!.technologies[constants.technologies.forest_surveying]!;
    was_researched = technology.researched;
    technology.researched = true;
  });

  after_each(() => {
    technology.researched = was_researched;
    tear_down();
  });

  function build(x_offset = 0, y_offset = 0, name: string = constants.names.survey_station): LuaEntity {
    const entity = surface().create_entity({
      name,
      position: { x: CORNER.x + x_offset, y: CORNER.y + y_offset },
      force: "player",
    });
    assert.is_not_nil(entity);
    return entity!;
  }

  function resolve_at_corner(selected_entity?: LuaEntity): SurveyRequest {
    return selection_debug.survey.resolve_request(game.forces.player, surface(), CORNER, selected_entity);
  }

  /** An engineer at the corner who presses the survey key. Returns the messages in their order. */
  function survey_at_corner(): Message[] {
    const messages: Message[] = [];
    selection_debug.survey.run_for_player(
      engineer({
        valid: true,
        position: CORNER,
        force: game.forces.player!,
        print: (message) => {
          messages.push(message);
        },
      }),
    );
    return messages;
  }

  /** Sets the drivers of the region west and east of the corner, south of it. The corner lies in the eastern one. */
  function set_drivers(west: string[], east: string[]): void {
    const region = regions.position_to_region_coord(CORNER);
    const trees = constants.survey_cluster_min_tree_count;
    set_region_values(region.x - 1, region.y, { tree_count: trees, drivers: west });
    set_region_values(region.x, region.y, { tree_count: trees, drivers: east });
  }

  function drivers_on_panel(): string {
    const line = panel_line(build(), "forces");
    assert.is_table(line);
    return flatten(line![1]);
  }

  it("uses broad survey mode before any station is available", () => {
    const result: ResolvedSurvey = remote.call(
      constants.mod_name,
      "debug_resolve_survey",
      surface().index,
      CORNER.x,
      CORNER.y,
    )!;

    assert.is_table(result);
    assert.equal("broad", result.mode);
    assert.is_nil(result.source);
    assert.same(CORNER, result.anchor_position);
    assert.is_false(result.station_powered);
  });

  it("requires power before a nearby survey station grants exact values", () => {
    const station = build();

    const before_power: ResolvedSurvey = remote.call(
      constants.mod_name,
      "debug_resolve_survey",
      surface().index,
      CORNER.x + 2,
      CORNER.y + 2,
    )!;
    assert.equal("power-required", before_power.mode);
    assert.equal("nearby", before_power.source);
    assert.same(station.position, before_power.anchor_position);
    assert.is_false(before_power.station_powered);

    station.energy = 60000;

    const after_power: ResolvedSurvey = remote.call(
      constants.mod_name,
      "debug_resolve_survey",
      surface().index,
      CORNER.x + 2,
      CORNER.y + 2,
    )!;
    assert.equal("exact", after_power.mode);
    assert.equal("nearby", after_power.source);
    assert.same(station.position, after_power.anchor_position);
    assert.is_true(after_power.station_powered);
  });

  it("anchors exact survey mode to the selected powered station", () => {
    const station = build();
    station.energy = 60000;

    const result: ResolvedSurvey = remote.call(
      constants.mod_name,
      "debug_resolve_survey",
      surface().index,
      CORNER.x + 24,
      CORNER.y + 16,
      station.position.x,
      station.position.y,
    )!;

    assert.equal("exact", result.mode);
    assert.equal("selected", result.source);
    assert.same(station.position, result.anchor_position);
    assert.is_true(result.station_powered);
  });

  it("shows and clears a station footprint overlay for the selecting player", () => {
    const station = build();
    station.energy = 60000;
    spawn_forest(constants.survey_cluster_min_tree_count, { x: CORNER.x + 4, y: CORNER.y + 4 });

    const player_index = game.players[1]!.index;
    const shown: SurveySelectionState = remote.call(
      constants.mod_name,
      "debug_show_survey_overlay",
      player_index,
      surface().index,
      CORNER.x,
      CORNER.y,
    )!;
    const overlay: SurveySelectionState = remote.call(
      constants.mod_name,
      "debug_get_survey_overlay_state",
      player_index,
    )!;
    const panel: SurveySelectionState = remote.call(constants.mod_name, "debug_get_survey_panel_state", player_index)!;

    assert.is_table(shown);
    assert.is_table(overlay);
    assert.is_table(panel);
    assert.equal(shown.region_count, overlay.region_count);
    assert.equal(constants.survey_station_exact_radius, overlay.exact_radius);
    assert.equal(1, overlay.region_count);
    // one fill plus one outline per surveyed region, plus the station marker
    assert.equal(overlay.region_count * 2 + 1, overlay.render_count);
    assert.is_true(panel.powered);
    assert.equal(1, panel.region_count);
    assert.equal(constants.survey_cluster_min_tree_count, panel.tree_count);

    // the overlay must trace the regions the numbers describe, not a station-centred circle
    let rectangles = 0;

    for (const render_id of overlay.render_ids) {
      const object = rendering.get_object_by_id(render_id);

      assert.is_not_nil(object);

      if (object!.type === "rectangle") {
        rectangles += 1;

        const left_top = corner_of(object!.left_top);
        const right_bottom = corner_of(object!.right_bottom);
        let matched_region = false;

        for (const member of overlay.member_regions) {
          const area = regions.region_area(member.region_x, member.region_y);

          if (
            left_top.x === area.left_top.x &&
            left_top.y === area.left_top.y &&
            right_bottom.x === area.right_bottom.x &&
            right_bottom.y === area.right_bottom.y
          )
            matched_region = true;
        }

        assert.is_true(matched_region);
      } else {
        // the only non-rectangle left is the small station marker, never a survey-radius circle
        assert.equal("circle", object!.type);
        assert.is_true(object!.radius < constants.survey_station_exact_radius);
      }
    }

    assert.equal(overlay.region_count * 2, rectangles);

    assert.is_true(remote.call(constants.mod_name, "debug_clear_survey_overlay", player_index));
    assert.is_nil(remote.call(constants.mod_name, "debug_get_survey_overlay_state", player_index));
  });

  it("names the band of each value in both reports and on the panel", () => {
    // After many deaths, the four values are not all in the same band.
    regions.note_squirrel_death(surface().index, CORNER, 5, game.tick);
    const print = (mode: "exact" | "broad"): Message => {
      const messages: Message[] = [];
      const reader = engineer({ print: (message) => void messages.push(message) });
      selection_debug.survey.print_result(reader, { mode, anchor_position: CORNER });
      return messages[0]!;
    };

    const region = regions.get_region_report_at_position(surface(), CORNER, { fresh: true });
    const rough = [
      band(region.forest_health_band),
      band(region.squirrel_unrest_band),
      band(region.squirrel_trust_band),
      band(region.habitat_pressure_band),
    ];
    assert.not_equal(rough[0]![0], rough[1]![0]);
    assert.same(["message.squirrel-madness-region-broad-report", ...rough], print("broad"));

    const cluster = regions.get_forest_cluster_report_at_position(surface(), CORNER, game.tick);
    const health = band(cluster.forest_health_band);
    const unrest = band(cluster.squirrel_unrest_band);
    const trust = band(cluster.squirrel_trust_band);
    const pressure = band(cluster.habitat_pressure_band);
    assert.same(
      [
        "message.squirrel-madness-cluster-report",
        cluster.forest_health,
        health,
        cluster.squirrel_unrest,
        unrest,
        cluster.squirrel_trust,
        trust,
        cluster.habitat_pressure,
        pressure,
      ],
      print("exact"),
    );

    const station = build();
    assert.same(health, panel_line(station, "health")![2]);
    assert.same(unrest, panel_line(station, "unrest")![2]);
    assert.same(trust, panel_line(station, "trust")![2]);
    assert.same(pressure, panel_line(station, "pressure")![2]);
  });

  it("names each driver of the surveyed regions once on the panel, separated by commas", () => {
    set_drivers(["dense-canopy", "rough-handling"], ["dense-canopy", "empty-feeders"]);

    assert.equal(
      "message.squirrel-madness-driver-dense-canopy" +
        ", message.squirrel-madness-driver-empty-feeders" +
        ", message.squirrel-madness-driver-rough-handling",
      drivers_on_panel(),
    );
  });

  it("says on the panel that no driver stands out", () => {
    set_drivers([], []);

    assert.equal("message.squirrel-madness-no-dominant-forces", drivers_on_panel());
  });

  it("names the drivers of the region in the rough report, separated by commas", () => {
    set_drivers([], ["dense-canopy", "empty-feeders", "rough-handling"]);

    assert.equal(
      "message.squirrel-madness-driver-dense-canopy" +
        ", message.squirrel-madness-driver-empty-feeders" +
        ", message.squirrel-madness-driver-rough-handling",
      flatten(survey_at_corner()[1]![1]),
    );
  });

  it("calculates a changed region again before the rough report", () => {
    set_drivers([], ["dense-canopy"]);
    regions.mark_dirty(surface().index, CORNER);

    // There is no tree.
    assert.equal("message.squirrel-madness-no-dominant-forces", flatten(survey_at_corner()[1]![1]));
  });

  it("shows on the panel whether the station has power", () => {
    const station = build();
    assert.is_nil(panel_line(station, "status-working"));
    assert.is_not_nil(panel_line(station, "status-unpowered"));

    station.energy = 60000;

    assert.is_not_nil(panel_line(station, "status-working"));
    assert.is_nil(panel_line(station, "status-unpowered"));
  });

  it("gives a rough report and names the station as the way to exact values", () => {
    assert.same(
      [
        "message.squirrel-madness-region-broad-report",
        "message.squirrel-madness-region-broad-forces",
        "message.squirrel-madness-survey-exact-hint",
      ],
      keys_of(survey_at_corner()),
    );
  });

  it("gives a rough report and asks for power when the station has none", () => {
    build();

    assert.same(
      [
        "message.squirrel-madness-region-broad-report",
        "message.squirrel-madness-region-broad-forces",
        "message.squirrel-madness-survey-power-required",
      ],
      keys_of(survey_at_corner()),
    );
  });

  it("gives only the exact report when the station has power", () => {
    build().energy = 60000;

    assert.same(
      [
        "message.squirrel-madness-cluster-report",
        "message.squirrel-madness-region-factors",
        "message.squirrel-madness-region-forces",
      ],
      keys_of(survey_at_corner()),
    );
  });

  it("uses the nearest of several stations", () => {
    build(-15, 0);
    const nearest = build(4, 0);
    build(15, 0);

    assert.equal(nearest, resolve_at_corner().station);
  });

  it("ignores stations beyond its range on every side", () => {
    const beyond = constants.survey_station_exact_radius + 4;
    const offsets: [x: number, y: number][] = [
      [-beyond, 0],
      [beyond, 0],
      [0, -beyond],
      [0, beyond],
    ];
    for (const [x, y] of offsets) {
      const station = build(x, y);
      assert.equal("broad", resolve_at_corner().mode);
      station.destroy();
    }
  });

  it("does not take another machine with power for a station", () => {
    // One name before and one after the name of the station in the alphabet.
    const machines: [name: string, x_offset: number][] = [
      ["accumulator", 6],
      ["radar", 12],
    ];
    for (const [name, x_offset] of machines) {
      const machine = build(x_offset, 0, name);
      machine.energy = 1000;
      assert.is_true(machine.energy > 0);

      assert.is_false(selection_debug.survey.is_powered_station(machine));
      assert.equal("broad", resolve_at_corner(machine).mode);
    }
  });

  it("shows no station panel for another selected machine", () => {
    const player = game.players[1]!;
    const machine = build(0, 0, "accumulator");
    player.selected = machine;
    assert.equal(machine, player.selected);

    const current = selection_debug.survey.current(player);
    remove_field(player, "selected");

    assert.is_nil(current);
  });

  it("does not fail without a player", () => {
    selection_debug.survey.run_for_player(undefined);
    selection_debug.survey.run_for_player(
      engineer({
        valid: false,
        position: CORNER,
        force: game.forces.player!,
        print: () => {
          error("a player who left the game gets no report");
        },
      }),
    );
  });
});
