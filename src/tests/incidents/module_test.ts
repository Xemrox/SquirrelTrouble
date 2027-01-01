// Behavioral tests for scripts/incidents/module.ts. Squirrels are hurt and killed through real Factorio damage and die
// calls with a character as the cause, so the runtime dispatch reaches the incident entry point. Also the stored form
// of the incidents, because old saves contain it.

import type { LocalisedString, LuaEntity, LuaPlayer, LuaSurface, MapPosition, uint32 } from "factorio:runtime";
import * as squirrels_debug from "../../scripts/squirrels/debug";
import * as squirrels from "../../scripts/squirrels/module";
import { fill_region_with_forest, set_up, spawn_forest, surface, tear_down, track_entity } from "../scene";
import * as constants from "../../scripts/constants";
import * as incidents from "../../scripts/incidents/module";
import * as regions from "../../scripts/regions/module";
import * as relocation from "../../scripts/relocation";
import * as selection_debug from "../../scripts/selection/debug";
import * as selection from "../../scripts/selection/module";
import type { Incident, RelocationCandidate, RetaliationFeedback, RetaliationState } from "../../scripts/storage";
import * as theft_scene from "../squirrels/theft_scene";

/** What `debug_get_squirrel_snapshot` returns, as far as these tests read it. */
interface Snapshot {
  mode: string;
  position: MapPosition;
  feared_player_index?: uint32 | undefined;
  fear_position?: MapPosition | undefined;
  destination?: MapPosition | undefined;
}

type RegionReport = ReturnType<typeof regions.get_region_report_at_position>;

/** Without `this: void`, a replacement gets its arguments shifted by one. */
type FindDestination = (
  this: void,
  surface: LuaSurface,
  origin_position: MapPosition,
  tick?: uint32,
) => LuaMultiReturn<[RelocationCandidate | undefined, RelocationCandidate[]]>;

const ORIGIN = { x: 2600, y: 2400 };

function player(): LuaPlayer {
  return game.players[1]!;
}

function clear_chart_tags(): void {
  for (const tag of player().force.find_chart_tags(surface())) {
    if (tag.valid) tag.destroy();
  }
}

function spawn_at_origin(): LuaMultiReturn<[squirrel_id: uint32, entity: LuaEntity]> {
  const squirrel_id: uint32 = remote.call(
    constants.mod_name,
    "debug_spawn_squirrel",
    surface().index,
    ORIGIN.x + 6,
    ORIGIN.y,
  )!;
  const squirrel_entity = squirrels.entity_for_squirrel_id(squirrel_id);
  assert.is_not_nil(squirrel_entity);
  return $multi(squirrel_id, squirrel_entity!);
}

function spawn_squirrel(): LuaMultiReturn<[squirrel_id: uint32, entity: LuaEntity]> {
  spawn_forest(18, ORIGIN);
  const [squirrel_id, squirrel_entity] = spawn_at_origin();
  assert.equal(constants.names.squirrel, squirrel_entity.name);
  return $multi(squirrel_id, squirrel_entity);
}

/**
 * Spawns a squirrel in a damaged origin forest with a healthy forest two regions east, so a relocation has a destination
 * and raises origin trust.
 */
function spawn_squirrel_for_relocation(): LuaMultiReturn<[squirrel_id: uint32, entity: LuaEntity]> {
  const origin_trees = spawn_forest(18, ORIGIN);
  const origin_coord = regions.position_to_region_coord(ORIGIN);
  fill_region_with_forest(origin_coord.x + 2, origin_coord.y, 5);

  for (const index of $range(0, 3)) {
    regions.note_tree_loss(surface().index, origin_trees[index]!.position, 1, game.tick);
    origin_trees[index]!.destroy();
  }

  return spawn_at_origin();
}

function track_relocated_squirrel(squirrel_id: uint32): void {
  track_entity(squirrels.entity_for_squirrel_id(squirrel_id));
}

/** The engineer hits the squirrel, and the game reports it to the mod. */
function hit(squirrel: LuaEntity): number {
  const { character, force } = player();
  return squirrel.damage(1, force, undefined, character, character);
}

function kill(squirrel: LuaEntity): boolean {
  return squirrel.die(player().force, player().character);
}

function recorded_incidents(): Incident[] {
  return remote.call(constants.mod_name, "debug_get_squirrel_incidents", surface().index);
}

function get_snapshot(squirrel_id: uint32): Snapshot {
  return remote.call(constants.mod_name, "debug_get_squirrel_snapshot", squirrel_id)!;
}

function get_retaliation_state(): RetaliationState {
  return remote.call(constants.mod_name, "debug_get_retaliation_state", surface().index, player().index);
}

function get_feedback(): RetaliationFeedback[] {
  return remote.call(constants.mod_name, "debug_get_retaliation_feedback", player().index);
}

function recompute_at(position: MapPosition): RegionReport {
  return remote.call(constants.mod_name, "force_recompute_at_position", surface().index, position.x, position.y)!;
}

function fresh_region_report(position: MapPosition): RegionReport {
  return regions.get_region_report_at_position(surface(), position, { fresh: true });
}

function research_relocation(researched: boolean): void {
  player().force.technologies[constants.technologies.wildlife_relocation]!.researched = researched;
}

/** A calm squirrel sits down on a belt by itself. Then the engineer hits it twice. */
function hit_twice_from_belt(wait: uint32, expected: uint32): void {
  async(1200);
  player().teleport({ x: ORIGIN.x, y: ORIGIN.y - 12 }, surface());
  spawn_forest(18, ORIGIN);
  theft_scene.create_belt_line({ x: ORIGIN.x + 4, y: ORIGIN.y + 14 }, 8, "iron-plate", 0);
  const place = { x: ORIGIN.x + 6, y: ORIGIN.y + 12 };
  const squirrel_id = squirrels_debug.debug_spawn_squirrel(surface().index, place, game.tick)!;
  let first_hit: uint32 | undefined;

  on_tick(() => {
    const entity = squirrels.entity_for_squirrel_id(squirrel_id)!;
    if (first_hit === undefined) {
      if (entity.name !== constants.names.squirrel_sitting) return true;

      assert.is_true(hit(entity) > 0);
      first_hit = game.tick;
      assert.equal(1, recorded_incidents().length);
      // The squirrel flees, so it has another entity now.
      assert.is_false(entity.valid);
      assert.equal(constants.names.squirrel, squirrels.entity_for_squirrel_id(squirrel_id)!.name);
      return true;
    }
    if (game.tick < first_hit + wait) return true;

    assert.is_true(hit(entity) > 0);
    assert.equal(expected, recorded_incidents().length);
    assert.equal(expected, fresh_region_report(place).recent_rough_handling);
    done();
    return false;
  });
}

/** Such a squirrel comes from another mod or a command. */
function create_squirrel_without_record(): LuaEntity {
  const entity = surface().create_entity({ name: constants.names.squirrel, position: ORIGIN, force: "neutral" })!;
  assert.is_nil(squirrels.squirrel_id_for_entity(entity));
  return entity;
}

function build_nest(position: MapPosition): LuaEntity {
  const nest = track_entity(surface().create_entity({ name: "biter-spawner", position, force: "enemy" }));
  assert.is_not_nil(nest);
  return nest!;
}

function listed_ids(surface_index?: uint32): uint32[] {
  return incidents.list(surface_index).map(({ incident_id }) => incident_id);
}

describe("incidents", () => {
  let relocation_researched: boolean;

  before_each(() => {
    relocation_researched = player().force.technologies[constants.technologies.wildlife_relocation]!.researched;
    set_up(ORIGIN);
    player().teleport({ x: 0, y: 0 }, surface());
  });

  after_each(() => {
    remove_field(player(), "selected");
    clear_chart_tags();
    tear_down();
    player().teleport({ x: 0, y: 0 }, surface());
    research_relocation(relocation_researched);
  });

  it("records one rough-handling incident and one region note when a character damages a squirrel", () => {
    const [, squirrel_entity] = spawn_squirrel();
    const { position } = squirrel_entity;

    assert.is_true(hit(squirrel_entity) > 0);

    const all = recorded_incidents();
    assert.equal(1, all.length);
    assert.equal("rough-handling", all[0]!.kind);
    assert.equal(player().index, all[0]!.player_index);
    assert.equal(1, fresh_region_report(position).recent_rough_handling);
  });

  it("records no second rough-handling incident for a second hit inside the cooldown window", () => {
    const [squirrel_id, squirrel_entity] = spawn_squirrel();
    const { position } = squirrel_entity;

    assert.is_true(hit(squirrel_entity) > 0);
    const hurt_entity = squirrels.entity_for_squirrel_id(squirrel_id)!;
    assert.equal(squirrel_entity.unit_number, hurt_entity.unit_number);
    assert.is_true(hit(hurt_entity) > 0);

    assert.equal(1, recorded_incidents().length);
    assert.equal(1, fresh_region_report(position).recent_rough_handling);
  });

  it("records no second rough-handling incident for a squirrel that sat on a belt at the first hit", () => {
    hit_twice_from_belt(60, 1);
  });

  it("records a second rough-handling incident after the cooldown for a squirrel that sat on a belt", () => {
    hit_twice_from_belt(constants.squirrel_damage_attribution_cooldown, 2);
  });

  it("gives a squirrel without a record its own cooldown, also when its unit number is the id of another", () => {
    const without_record = create_squirrel_without_record();
    const other_without_record = create_squirrel_without_record();
    storage.next_squirrel_id = without_record.unit_number!;
    const [squirrel_id, squirrel_entity] = spawn_squirrel();
    assert.equal(without_record.unit_number, squirrel_id);
    assert.is_nil(squirrels.squirrel_id_for_entity(without_record));

    for (const [index, entity] of ipairs([without_record, other_without_record, squirrel_entity])) {
      assert.is_true(hit(entity) > 0);
      assert.equal(index, recorded_incidents().length);
      assert.is_true(hit(entity) > 0);
      assert.equal(index, recorded_incidents().length);
    }
  });

  it("keeps an own cooldown for each player", () => {
    const [, squirrel_entity] = spawn_squirrel();
    const original = player();
    const read_player = {
      __index(this: object, key: keyof LuaPlayer): unknown {
        return original[key];
      },
    };
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- it reads all other fields from the real player
    const other_player = setmetatable({ index: original.index + 1 }, read_player) as unknown as LuaPlayer;
    const is_reported = (by: LuaPlayer): boolean =>
      incidents.report_rough_handling(squirrel_entity, by, game.tick) !== undefined;

    assert.is_true(is_reported(original));
    assert.is_true(is_reported(other_player));
    assert.is_false(is_reported(original));
    assert.is_false(is_reported(other_player));
  });

  it("forgets the rough handling of a squirrel when the cooldown window is over", () => {
    const [, squirrel_entity] = spawn_squirrel();
    const { tick } = game;
    assert.is_table(incidents.report_rough_handling(squirrel_entity, player(), tick));

    incidents.forget_expired_rough_handling(tick + constants.squirrel_damage_attribution_cooldown - 1);
    assert.equal(1, table_size(storage.squirrel_damage_attribution));

    incidents.forget_expired_rough_handling(tick + constants.squirrel_damage_attribution_cooldown);
    assert.equal(0, table_size(storage.squirrel_damage_attribution));
  });

  it("records one kill incident when a character kills a squirrel", () => {
    const [, squirrel_entity] = spawn_squirrel();
    const { position } = squirrel_entity;

    assert.is_true(kill(squirrel_entity));

    const all = recorded_incidents();
    assert.equal(1, all.length);
    assert.equal("death", all[0]!.kind);
    assert.equal(player().index, all[0]!.player_index);
    assert.equal(1, fresh_region_report(position).recent_squirrel_deaths);
  });

  it("forgets a kill after the retaliation window and leaves the retaliation as it is", () => {
    const [, squirrel_entity] = spawn_squirrel();
    assert.is_true(kill(squirrel_entity));
    const { tick } = recorded_incidents()[0]!;

    incidents.forget_expired_incidents(tick + constants.retaliation_window);
    assert.equal(1, recorded_incidents().length);

    incidents.forget_expired_incidents(tick + constants.retaliation_window + 1);
    assert.equal(0, recorded_incidents().length);
    const state = get_retaliation_state();
    assert.equal(1, state.recent_incidents.length);
    assert.equal(constants.retaliation_death_severity, state.total_severity);
  });

  it("returns the incident from the entry point and makes the hurt squirrel flee", () => {
    const [squirrel_id, squirrel_entity] = spawn_squirrel();

    const incident = incidents.report_rough_handling(squirrel_entity, player(), game.tick);

    assert.is_table(incident);
    assert.equal("rough-handling", incident!.kind);
    assert.equal(player().index, incident!.player_index);
    assert.equal(surface().index, incident!.surface_index);
    assert.same([incident], recorded_incidents());
    assert.equal("flee", squirrels_debug.snapshot(squirrel_id)!.mode);
    assert.is_nil(incidents.report_rough_handling(squirrels.entity_for_squirrel_id(squirrel_id), player(), game.tick));
  });

  it("raises origin trust and returns a relocation incident when the relocation handler moves the selected squirrel", () => {
    research_relocation(true);
    const [squirrel_id, squirrel_entity] = spawn_squirrel_for_relocation();
    const before = fresh_region_report(ORIGIN);
    player().selected = squirrel_entity;
    assert.equal(squirrel_entity, player().selected);

    const incident = incidents.relocate_selected_squirrel(player(), game.tick);
    track_relocated_squirrel(squirrel_id);

    assert.is_table(incident);
    assert.equal("relocation", incident!.kind);
    assert.equal(player().index, incident!.player_index);
    assert.same([incident], recorded_incidents());
    assert.is_true(fresh_region_report(ORIGIN).squirrel_trust > before.squirrel_trust);
  });

  it("relocates the squirrel and returns a relocation incident from the entry point", () => {
    const [squirrel_id] = spawn_squirrel_for_relocation();
    const origin_coord = regions.position_to_region_coord(ORIGIN);
    const before = fresh_region_report(ORIGIN);
    const destination = remote.call(
      constants.mod_name,
      "debug_find_relocation_destination",
      surface().index,
      ORIGIN.x,
      ORIGIN.y,
    );

    const incident = incidents.relocate(squirrel_id, player(), game.tick)!;
    track_relocated_squirrel(squirrel_id);
    const after = fresh_region_report(ORIGIN);
    const feedback = get_feedback();

    assert.is_table(incident);
    assert.equal("relocation", incident.kind);
    assert.equal(origin_coord.x, incident.region_x);
    assert.equal(origin_coord.y, incident.region_y);
    assert.is_not_nil(destination);
    assert.is_table(destination!.best);
    assert.equal(destination!.best!.region_x, incident.destination_region_x);
    assert.equal(destination!.best!.region_y, incident.destination_region_y);
    assert.same([incident], recorded_incidents());
    const relocated = squirrels_debug.snapshot(squirrel_id);
    assert.is_not_nil(squirrels.entity_for_squirrel_id(squirrel_id));
    assert.is_not_nil(relocated);
    assert.equal(incident.destination_region_x, relocated!.region_x);
    assert.equal(incident.destination_region_y, relocated!.region_y);
    assert.equal(1, feedback.length);
    assert.equal("relocation-destination-pin", feedback[0]!.kind);
    assert.equal(game.tick + constants.retaliation_feedback_duration, feedback[0]!.expires_tick);
    assert.is_true(after.relocation_bonus > before.relocation_bonus);
    assert.is_true(after.squirrel_trust > before.squirrel_trust);
    assert.is_true(after.squirrel_unrest < before.squirrel_unrest);
  });

  it("notes no squirrel death and no incident when a biter or a script kills a squirrel", () => {
    const biter = track_entity(
      surface().create_entity({ name: "small-biter", position: { x: ORIGIN.x - 10, y: ORIGIN.y }, force: "enemy" }),
    );
    assert.is_not_nil(biter);
    const [, killed_by_biter] = spawn_squirrel();
    const { position } = killed_by_biter;
    assert.is_true(killed_by_biter.die("enemy", biter));
    const [, killed_by_script] = spawn_at_origin();
    assert.is_true(killed_by_script.die(player().force));

    assert.equal(0, recorded_incidents().length);
    assert.equal(0, fresh_region_report(position).recent_squirrel_deaths);
  });

  it("reports no rough handling of an entity that is not a squirrel", () => {
    const chest = track_entity(
      surface().create_entity({ name: "wooden-chest", position: ORIGIN, force: player().force }),
    );

    assert.is_nil(incidents.report_rough_handling(chest, player(), game.tick));

    assert.equal(0, recorded_incidents().length);
    assert.equal(0, fresh_region_report(ORIGIN).recent_rough_handling);
  });

  it("returns nil and moves nothing when a relocation lacks the squirrel or the player", () => {
    const [squirrel_id] = spawn_squirrel_for_relocation();
    const before = squirrels_debug.snapshot(squirrel_id)!;

    assert.is_nil(incidents.relocate(undefined, player(), game.tick));
    assert.is_nil(incidents.relocate(squirrel_id + 1, player(), game.tick));
    assert.is_nil(incidents.relocate(squirrel_id, undefined, game.tick));

    assert.equal(0, recorded_incidents().length);
    const after = squirrels_debug.snapshot(squirrel_id)!;
    assert.equal(before.region_x, after.region_x);
    assert.equal(before.region_y, after.region_y);
  });

  it("gives a kill the mourning message and rough handling the harm warning", () => {
    const [, hurt] = spawn_squirrel();
    assert.is_true(hit(hurt) > 0);
    const [, killed] = spawn_squirrel();
    assert.is_true(kill(killed));

    const keys = new LuaMap<string, string>();
    for (const incident of recorded_incidents()) keys.set(incident.kind, incident.message_key);

    assert.equal("message.squirrel-madness-squirrel-harmed-warning", keys.get("rough-handling"));
    assert.equal("message.squirrel-madness-squirrel-killed-warning", keys.get("death"));
  });

  it("charts the destination of a relocation", () => {
    const [squirrel_id] = spawn_squirrel_for_relocation();
    const { force } = player();
    force.clear_chart(surface());

    const incident = incidents.relocate(squirrel_id, player(), game.tick);
    track_relocated_squirrel(squirrel_id);

    assert.is_table(incident);
    const { x, y } = incident!.destination_position!;
    assert.is_true(force.is_chunk_charted(surface(), { x: math.floor(x / 32), y: math.floor(y / 32) }));
  });

  it("lets a squirrel flee from a step of the engineer without an incident or a loss of trust", () => {
    async(120);
    const [squirrel_id, squirrel_entity] = spawn_squirrel();
    const { position } = squirrel_entity;
    const start_position = player().physical_position;
    const before = fresh_region_report(position);
    player().selected = squirrel_entity;
    selection.update_for_player(player(), game.tick);
    assert.equal(squirrel_entity, player().selected);
    assert.is_not_nil(selection_debug.squirrel.lock_state(player().index));
    player().teleport(position);

    after_ticks(3, () => {
      const snapshot = squirrels_debug.snapshot(squirrel_id);
      const after = fresh_region_report(position);
      const { selected } = player();
      const lock = selection_debug.squirrel.lock_state(player().index);
      player().teleport(start_position);

      assert.is_not_nil(snapshot);
      assert.equal("flee", snapshot!.mode);
      assert.equal(player().index, snapshot!.feared_player_index);
      assert.is_nil(selected);
      assert.is_nil(lock);
      assert.same({}, recorded_incidents());
      assert.equal(0, after.recent_rough_handling);
      assert.equal(0, after.rough_handling_penalty);
      assert.equal(before.squirrel_trust, after.squirrel_trust);
      assert.equal(before.squirrel_unrest, after.squirrel_unrest);
      done();
    });
  });

  it("lets no squirrel flee when only the map view moves over it", () => {
    async(120);
    const [squirrel_id, squirrel_entity] = spawn_squirrel();
    const map_player = player();
    const engineer = map_player.character!;
    const engineer_position = map_player.physical_position;

    function view_from(position: MapPosition): void {
      map_player.set_controller({ type: defines.controllers.remote, surface: surface(), position });
    }

    view_from({ x: squirrel_entity.position.x + 10, y: squirrel_entity.position.y });

    after_ticks(2, () => {
      view_from(squirrel_entity.position);

      after_ticks(3, () => {
        const view_position = map_player.position;
        const { physical_position } = map_player;
        const snapshot = squirrels_debug.snapshot(squirrel_id);
        map_player.set_controller({ type: defines.controllers.character, character: engineer });

        assert.not_same(engineer_position, view_position);
        assert.same(engineer_position, physical_position);
        assert.is_not_nil(snapshot);
        assert.not_equal("flee", snapshot!.mode);
        assert.is_nil(snapshot!.feared_player_index);
        assert.same({}, recorded_incidents());
        done();
      });
    });
  });

  it("lets a hurt squirrel flee from the engineer, not from the map view", () => {
    async(120);
    const [squirrel_id, squirrel_entity] = spawn_squirrel();
    const map_player = player();
    const engineer = map_player.character!;
    const engineer_position = map_player.physical_position;
    squirrel_entity.damage(1, map_player.force, "physical", engineer);
    map_player.set_controller({
      type: defines.controllers.remote,
      surface: surface(),
      position: { x: squirrel_entity.position.x + 10, y: squirrel_entity.position.y },
    });

    after_ticks(constants.squirrel_flee_repath_interval * 2, () => {
      const snapshot = get_snapshot(squirrel_id);
      map_player.set_controller({ type: defines.controllers.character, character: engineer });

      assert.same(engineer_position, snapshot.fear_position);
      done();
    });
  });

  it("keeps squirrels damageable by the player force", () => {
    const [squirrel_id, squirrel_entity] = spawn_squirrel();
    const squirrel_force = game.forces[constants.squirrel_force_name];

    assert.is_not_nil(squirrel_force);
    assert.is_false(player().force.get_cease_fire(squirrel_force!));
    assert.is_false(player().force.get_friend(squirrel_force!));

    const before_health = squirrel_entity.health!;
    const dealt = hit(squirrel_entity);
    const after_snapshot = get_snapshot(squirrel_id);
    const active_entity = squirrels.entity_for_squirrel_id(squirrel_id);

    assert.is_true(dealt > 0);
    assert.is_table(after_snapshot);
    assert.is_not_nil(active_entity);
    assert.is_true(active_entity!.health! < before_health);
  });

  it("attributes player rough handling without launching retaliation", () => {
    const [squirrel_id, squirrel_entity] = spawn_squirrel();
    const { position } = squirrel_entity;
    const before = recompute_at(position);
    const before_snapshot = get_snapshot(squirrel_id);

    assert.is_true(hit(squirrel_entity) > 0);

    const after = recompute_at(position);
    const after_snapshot = get_snapshot(squirrel_id);
    const all = recorded_incidents();
    const state = get_retaliation_state();
    const feedback = get_feedback();
    const launched: { launched: uint32 } = remote.call(
      constants.mod_name,
      "debug_process_retaliation_waves",
      game.tick + constants.retaliation_wave_delay,
    );
    const incident = all[all.length - 1]!;

    assert.equal("rough-handling", incident.kind);
    assert.equal(constants.retaliation_step_severity, incident.severity);
    assert.is_nil(incident.revenge_source);
    assert.equal(0, state.total_severity);
    assert.is_nil(state.pending_wave);
    assert.equal(0, feedback.length);
    assert.equal(0, launched.launched);
    assert.equal("flee", after_snapshot.mode);
    assert.equal(player().index, after_snapshot.feared_player_index);
    assert.is_not_nil(after_snapshot.destination);
    assert.is_true(after_snapshot.destination!.x > before_snapshot.position.x);
    assert.is_true(after.rough_handling_penalty > before.rough_handling_penalty);
    assert.is_true(after.squirrel_trust < before.squirrel_trust);
  });

  it("stores the incidents by ids that count from 1, and the rough handling by squirrel and player", () => {
    const nest = build_nest({ x: ORIGIN.x + 40, y: ORIGIN.y });
    const [squirrel_id, squirrel] = spawn_squirrel_for_relocation();
    const { tick } = game;
    const place = squirrel.position;
    const region = regions.position_to_region_coord(place);
    const common = {
      surface_index: surface().index,
      player_index: player().index,
      tick,
      region_x: region.x,
      region_y: region.y,
      position: { x: place.x, y: place.y },
    };

    incidents.report_death(surface(), place, player(), tick);
    incidents.report_rough_handling(squirrel, player(), tick);
    const [best] = relocation.find_destination(surface(), place, tick);
    incidents.relocate(squirrel_id, player(), tick);
    track_relocated_squirrel(squirrel_id);

    // With LuaTable, the numbers here are the keys in the save.
    const stored = new LuaTable<string, unknown>();
    for (const [name, value] of pairs(storage)) stored.set(name, value);
    assert.same(
      {
        1: {
          ...common,
          incident_id: 1,
          kind: "death",
          marker_position: nest.position,
          message_key: "message.squirrel-madness-squirrel-killed-warning",
          severity: 3,
          retaliation_level: 3,
          revenge_source: { name: "biter-spawner", position: nest.position },
        },
        2: {
          ...common,
          incident_id: 2,
          kind: "rough-handling",
          marker_position: common.position,
          message_key: "message.squirrel-madness-squirrel-harmed-warning",
          severity: 1,
        },
        3: {
          ...common,
          incident_id: 3,
          kind: "relocation",
          marker_position: common.position,
          message_key: "message.squirrel-madness-relocation-success",
          destination_region_x: best!.region_x,
          destination_region_y: best!.region_y,
          destination_position: squirrels_debug.snapshot(squirrel_id)!.home_position,
          destination_forest_health: best!.forest_health,
          destination_squirrel_trust: best!.squirrel_trust,
          destination_habitat_pressure: best!.habitat_pressure,
          destination_tree_mass: best!.tree_mass,
          destination_score: best!.score,
        },
      },
      stored.get("squirrel_incidents"),
    );
    assert.equal(4, stored.get("next_squirrel_incident_id"));
    assert.same({ [`squirrel:${squirrel_id}:${player().index}`]: tick }, stored.get("squirrel_damage_attribution"));
  });

  it("marks the place of a kill when no nest is near", () => {
    const position = { x: ORIGIN.x + 6, y: ORIGIN.y };

    const incident = incidents.report_death(surface(), position, player(), game.tick);

    assert.is_nil(incident.revenge_source);
    assert.same(position, incident.marker_position);
  });

  it("records no incident for a player that is gone", () => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the module reads only this field of such a player
    const gone = { valid: false } as LuaPlayer;
    const [squirrel_id] = spawn_squirrel_for_relocation();

    assert.is_nil(incidents.relocate(squirrel_id, gone, game.tick));

    assert.equal(0, recorded_incidents().length);
  });

  it("reports rough handling again when the cooldown window is over, and for each squirrel on its own", () => {
    const [squirrel_id, squirrel] = spawn_squirrel();
    const [, other] = spawn_squirrel();
    const { tick } = game;
    const cooldown = constants.squirrel_damage_attribution_cooldown;
    const is_reported = (at_tick: uint32): boolean =>
      incidents.report_rough_handling(squirrels.entity_for_squirrel_id(squirrel_id), player(), at_tick) !== undefined;

    assert.is_not_nil(incidents.report_rough_handling(squirrel, player(), tick));
    assert.is_not_nil(incidents.report_rough_handling(other, player(), tick));

    assert.is_false(is_reported(tick + cooldown - 1));
    assert.is_true(is_reported(tick + cooldown));
    assert.is_false(is_reported(tick + cooldown + 1));
  });

  it("lists the incidents of one surface or of all, the oldest first", () => {
    const { index } = surface();
    // Above 1024, the game goes through the ids in the order in which they were stored.
    for (const [incident_id, surface_index] of [
      [5003, index],
      [5001, index],
      [5002, index + 1],
      [5004, index],
    ] as const) {
      storage.squirrel_incidents.set(incident_id, {
        incident_id,
        surface_index,
        player_index: player().index,
        kind: "death",
        tick: 1,
        region_x: 0,
        region_y: 0,
        position: ORIGIN,
        marker_position: ORIGIN,
        message_key: "",
      });
    }

    assert.same([5001, 5003, 5004], listed_ids(index));
    assert.same([5002], listed_ids(index + 1));
    assert.same([5001, 5002, 5003, 5004], listed_ids());
  });

  describe("tells the player", () => {
    let printed: LocalisedString[];
    let listener: LuaPlayer;

    before_each(() => {
      printed = [];
      const original = player();
      const stand_in: { print: (this: void, message: LocalisedString) => void } = {
        print: (message) => {
          printed.push(message);
        },
      };
      const read_player = {
        __index(this: object, key: keyof LuaPlayer): unknown {
          return original[key];
        },
      };
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- it reads all other fields from the real player
      listener = setmetatable(stand_in, read_player) as unknown as LuaPlayer;
    });

    // Two tests replace one of these functions.
    const changeable_relocation: { find_destination: FindDestination } = relocation;
    const { find_destination } = changeable_relocation;
    const changeable_squirrels: { relocate_squirrel: typeof squirrels.relocate_squirrel } = squirrels;
    const { relocate_squirrel } = changeable_squirrels;

    after_each(() => {
      changeable_relocation.find_destination = find_destination;
      changeable_squirrels.relocate_squirrel = relocate_squirrel;
    });

    it("the destination of a relocation, and its outlook", () => {
      const [squirrel_id, squirrel] = spawn_squirrel_for_relocation();
      const [best, candidates] = relocation.find_destination(surface(), squirrel.position, game.tick);

      incidents.relocate(squirrel_id, listener, game.tick);
      track_relocated_squirrel(squirrel_id);

      assert.same(
        [
          ["message.squirrel-madness-relocation-success", best!.region_x, best!.region_y],
          [
            "message.squirrel-madness-relocation-success-detail",
            best!.forest_health,
            best!.squirrel_trust,
            best!.habitat_pressure,
            best!.tree_mass,
            candidates.length,
          ],
        ],
        printed,
      );
    });

    it("that no region takes the squirrel", () => {
      const [squirrel_id] = spawn_squirrel_for_relocation();
      changeable_relocation.find_destination = () => $multi(undefined, []);

      const incident = incidents.relocate(squirrel_id, listener, game.tick);

      assert.is_nil(incident);
      assert.same([["message.squirrel-madness-relocation-no-destination"]], printed);
      assert.equal(0, recorded_incidents().length);
    });

    it("that a squirrel finds no place in its new region", () => {
      const [squirrel_id] = spawn_squirrel_for_relocation();
      changeable_squirrels.relocate_squirrel = () => undefined;

      const incident = incidents.relocate(squirrel_id, listener, game.tick);

      assert.is_nil(incident);
      assert.same([["message.squirrel-madness-relocation-no-destination"]], printed);
      assert.equal(0, recorded_incidents().length);
    });

    it("what a relocation of the selected squirrel lacks", () => {
      const [squirrel_id, squirrel] = spawn_squirrel_for_relocation();
      const region_before = squirrels_debug.snapshot(squirrel_id)!.region_x;
      player().selected = squirrel;

      research_relocation(false);
      assert.is_nil(incidents.relocate_selected_squirrel(listener, game.tick));
      research_relocation(true);
      remove_field(player(), "selected");
      assert.is_nil(incidents.relocate_selected_squirrel(listener, game.tick));

      assert.same(
        [["message.squirrel-madness-relocation-required"], ["message.squirrel-madness-relocation-no-selection"]],
        printed,
      );
      assert.equal(region_before, squirrels_debug.snapshot(squirrel_id)!.region_x);
    });
  });
});
