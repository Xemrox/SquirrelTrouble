// Behavioral tests for scripts/retaliation/module.ts. A squirrel dies in the real world with a character as the cause.
// The tests read the queued waves, the launched waves, the map pins, and the alerts.

import type { LuaEntity, MapPosition, uint32 } from "factorio:runtime";
import * as squirrels from "../../scripts/squirrels/module";
import { fill_region_with_forest, spawn_forest, surface, track_entity } from "../scene";
import * as constants from "../../scripts/constants";
import * as regions from "../../scripts/regions/module";
import type { RegionReport } from "../../scripts/regions/module";
import * as retaliation_debug from "../../scripts/retaliation/debug";
import * as retaliation from "../../scripts/retaliation/module";
import type { RetaliationFeedback, RetaliationState } from "../../scripts/storage";
import * as death_scene from "./death_scene";
import {
  expire_feedback_at,
  launched_wave_units,
  move_expiry,
  new_incident,
  ORIGIN,
  player,
  process_waves as process_waves_at,
} from "./death_scene";

function custom_alert_count(): uint32 {
  let count = 0;
  for (const [, alerts_by_type] of pairs(player().get_alerts({ type: defines.alert_type.custom }))) {
    for (const [, alerts] of pairs(alerts_by_type)) count += alerts.length;
  }

  return count;
}

function spawn_squirrel_at(x: number, y: number): uint32 {
  return remote.call(constants.mod_name, "debug_spawn_squirrel", surface().index, x, y)!;
}

function squirrel_entity_at(x: number, y: number): LuaEntity {
  const squirrel_entity = squirrels.entity_for_squirrel_id(spawn_squirrel_at(x, y));
  assert.is_not_nil(squirrel_entity);
  return squirrel_entity!;
}

function build_nest_near({ position }: LuaEntity): LuaEntity {
  return death_scene.build_nest({ x: position.x + 18, y: position.y });
}

function spawn_squirrel_near_nest(): LuaMultiReturn<[squirrel_entity: LuaEntity, position: MapPosition]> {
  spawn_forest(18, ORIGIN);
  const squirrel_entity = squirrel_entity_at(ORIGIN.x + 6, ORIGIN.y);
  const position = squirrel_entity.position;
  build_nest_near(squirrel_entity);

  return $multi(squirrel_entity, position);
}

function recompute_at({ x, y }: MapPosition): RegionReport {
  return remote.call(constants.mod_name, "force_recompute_at_position", surface().index, x, y)!;
}

function get_state(): RetaliationState {
  return remote.call(constants.mod_name, "debug_get_retaliation_state", surface().index, player().index);
}

function get_feedback(): RetaliationFeedback[] {
  return remote.call(constants.mod_name, "debug_get_retaliation_feedback", player().index);
}

describe("retaliation", () => {
  before_each(death_scene.set_up);
  after_each(death_scene.tear_down);

  it("queues a wave from the nearest spawner when a character kills a squirrel", () => {
    spawn_forest(18, ORIGIN);
    const squirrel_entity = squirrel_entity_at(ORIGIN.x + 6, ORIGIN.y);
    const spawner = build_nest_near(squirrel_entity);

    assert.is_true(squirrel_entity.die(player().force, player().character));

    const state = retaliation_debug.state(surface().index, player().index);
    assert.equal(constants.retaliation_death_severity, state.total_severity);
    assert.equal(1, state.recent_incidents.length);
    assert.is_table(state.pending_wave);
    assert.equal("death", state.pending_wave!.trigger);
    assert.same(spawner.position, state.pending_wave!.source_position);
  });

  it("keeps the other death-site pins when an entry expires whose pin the player removed", () => {
    spawn_forest(18, ORIGIN);
    for (const offset of [6, 14]) {
      const squirrel_entity = squirrel_entity_at(ORIGIN.x + offset, ORIGIN.y);
      assert.is_true(squirrel_entity.die(player().force, player().character));
    }

    const entries = storage.squirrel_retaliation_feedback;
    assert.equal(2, entries.length);
    const first = entries[0]!;
    const second = entries[1]!;
    const kept_pin = second.tag!;
    move_expiry(second, first.expires_tick + 1);

    first.tag!.destroy();
    assert.equal(1, expire_feedback_at(first.expires_tick));
    assert.is_true(kept_pin.valid);
  });

  it("keeps the alert of a later death and those of other mods when a revenge-source entry expires", () => {
    player().remove_alert({ type: defines.alert_type.custom });
    const [first_squirrel, position] = spawn_squirrel_near_nest();
    const second_squirrel = squirrel_entity_at(position.x + 6, position.y);

    assert.is_true(first_squirrel.die(player().force, player().character));
    const expires_tick = game.tick + constants.retaliation_feedback_duration;
    // The game removes the alert of the first death long before its entry expires.
    player().remove_alert({ type: defines.alert_type.custom });
    assert.is_true(second_squirrel.die(player().force, player().character));
    const entries = storage.squirrel_retaliation_feedback;
    assert.equal(4, entries.length);
    move_expiry(entries[2]!, expires_tick + 1);
    entries[3]!.expires_tick += 1;
    const chest = track_entity(surface().create_entity({ name: "wooden-chest", position: ORIGIN, force: "player" }))!;
    player().add_custom_alert(chest, { type: "item", name: constants.names.nut }, "An alert of another mod", true);
    assert.equal(2, custom_alert_count());

    assert.equal(2, expire_feedback_at(expires_tick));

    assert.equal(2, custom_alert_count());
  });

  it("keeps the player's own map tags when an expiring relocation pin handle is stale", () => {
    const origin_trees = spawn_forest(18, ORIGIN);
    const origin_coord = regions.position_to_region_coord(ORIGIN);
    fill_region_with_forest(origin_coord.x + 2, origin_coord.y, 5);

    for (const index of $range(0, 3)) {
      const tree = origin_trees[index]!;
      regions.note_tree_loss(surface().index, tree.position, 1, game.tick);
      tree.destroy();
    }

    const squirrel_id = spawn_squirrel_at(ORIGIN.x + 6, ORIGIN.y);
    remote.call(constants.mod_name, "debug_relocate_squirrel", squirrel_id, player().index);
    track_entity(squirrels.entity_for_squirrel_id(squirrel_id));

    const entry = storage.squirrel_retaliation_feedback[0]!;
    assert.equal("relocation-destination-pin", entry.kind);
    remove_field(entry, "tag");

    const player_tag = player().force.add_chart_tag(surface(), { position: entry.position!, text: "my marker" });
    assert.is_not_nil(player_tag);

    const remaining_after_expiry = expire_feedback_at(game.tick + constants.retaliation_feedback_duration);

    assert.equal(0, remaining_after_expiry);
    assert.is_true(player_tag!.valid);
    player_tag!.destroy();
  });

  it("attributes a squirrel death to the player and queues a revenge wave", () => {
    const [squirrel_entity, position] = spawn_squirrel_near_nest();
    const before = recompute_at(position);

    assert.is_true(squirrel_entity.die(player().force, player().character));

    const after = recompute_at(position);
    const incidents = remote.call(constants.mod_name, "debug_get_squirrel_incidents", surface().index);
    const state = get_state();
    const incident = incidents[incidents.length - 1]!;

    assert.equal("death", incident.kind);
    assert.equal(constants.retaliation_death_severity, incident.severity);
    assert.is_not_nil(incident.revenge_source);
    assert.equal(constants.retaliation_death_severity, state.total_severity);
    assert.equal("death", state.pending_wave!.trigger);
    assert.is_true(after.squirrel_death_penalty > before.squirrel_death_penalty);
    assert.is_true(after.squirrel_unrest > before.squirrel_unrest);
    assert.is_true(after.squirrel_trust < before.squirrel_trust);
  });

  it("creates temporary death-site and revenge-source feedback for squirrel deaths", () => {
    const [squirrel_entity] = spawn_squirrel_near_nest();
    assert.is_true(squirrel_entity.die(player().force, player().character));

    const feedback = get_feedback();
    const chart_tags = player().force.find_chart_tags(surface());
    assert.equal(2, feedback.length);
    assert.equal("death-site-pin", feedback[0]!.kind);
    assert.equal("revenge-source-alert", feedback[1]!.kind);
    assert.equal(game.tick + constants.retaliation_feedback_duration, feedback[0]!.expires_tick);
    assert.equal(game.tick + constants.retaliation_feedback_duration, feedback[1]!.expires_tick);
    assert.equal(1, chart_tags.length);
    assert.equal("Squirrel death site", chart_tags[0]!.text);

    const remaining_before_expiry = expire_feedback_at(game.tick + constants.retaliation_feedback_duration - 1);
    assert.equal(2, remaining_before_expiry);

    const remaining_after_expiry = expire_feedback_at(game.tick + constants.retaliation_feedback_duration);

    assert.equal(0, remaining_after_expiry);
    assert.equal(0, get_feedback().length);
    assert.equal(0, player().force.find_chart_tags(surface()).length);
  });

  it("clears death-site pins even when the stored tag handle is stale", () => {
    const [squirrel_entity] = spawn_squirrel_near_nest();
    assert.is_true(squirrel_entity.die(player().force, player().character));

    const entry = storage.squirrel_retaliation_feedback[0]!;
    assert.equal("death-site-pin", entry.kind);
    remove_field(entry, "tag");
    entry.tag_number = undefined;

    const remaining_after_expiry = expire_feedback_at(game.tick + constants.retaliation_feedback_duration);

    assert.equal(0, remaining_after_expiry);
    assert.equal(0, player().force.find_chart_tags(surface()).length);
  });

  it("launches one wave after two kills within the delay, three seconds after the second kill", () => {
    async(600);
    const { retaliation_wave_delay } = constants;
    const between = 100;
    const [first_squirrel, position] = spawn_squirrel_near_nest();
    const first_tick = game.tick;
    assert.is_true(first_squirrel.die(player().force, player().character));

    after_ticks(between, () => {
      assert.is_true(squirrel_entity_at(position.x + 2, position.y).die(player().force, player().character));
      // For the second kill, the delay ends in the tick after this one.
      after_ticks(retaliation_wave_delay - 1, () => {
        const state = get_state();
        assert.equal(2, state.recent_incidents.length);
        assert.is_not_nil(state.pending_wave);
        assert.is_nil(state.last_wave);
        const { incident_id } = state.pending_wave!;

        after_ticks(retaliation_wave_delay, () => {
          const { pending_wave, last_wave } = get_state();
          assert.is_nil(pending_wave);
          assert.equal(incident_id, last_wave!.incident_id);
          assert.equal(first_tick + between + retaliation_wave_delay, last_wave!.launched_tick);
          assert.equal("launched", last_wave!.status);
          done();
        });
      });
    });
  });

  it("launches a bounded revenge wave at the incident hotspot", () => {
    const [squirrel_entity, position] = spawn_squirrel_near_nest();
    assert.is_true(squirrel_entity.die(player().force, player().character));

    const before_delay = process_waves_at(game.tick + constants.retaliation_wave_delay - 1);

    assert.equal(0, before_delay.launched);
    assert.is_not_nil(get_state().pending_wave);

    const launched = process_waves_at(game.tick + constants.retaliation_wave_delay);
    const after_state = get_state();
    const units = launched_wave_units(after_state);

    assert.equal(1, launched.launched);
    assert.is_nil(after_state.pending_wave);
    assert.is_table(after_state.last_wave);
    const wave = after_state.last_wave!;
    assert.equal("death", wave.trigger);
    assert.equal("launched", wave.status);
    assert.is_true(wave.unit_count >= 1);
    assert.is_true(wave.unit_count <= constants.retaliation_wave_max_members);
    assert.equal(wave.unit_count, units.length);

    for (const unit of units) {
      const commandable = unit.commandable!;
      const command = commandable.command!;

      assert.equal(game.forces.enemy, unit.force);
      assert.is_true(commandable.has_command);
      assert.equal(defines.command.attack_area, command.type);
      if (command.type !== defines.command.attack_area) return;
      assert.equal(position.x, command.destination.x);
      assert.equal(position.y, command.destination.y);
      assert.equal(constants.retaliation_wave_attack_radius, command.radius);
    }

    const second_launch = process_waves_at(game.tick + constants.retaliation_wave_delay + 30);

    assert.equal(0, second_launch.launched);
    assert.equal(wave.unit_count, get_state().last_wave!.unit_count);
  });

  it("forgets old waves as well as expired pins in the cleanup", () => {
    const [squirrel_entity] = spawn_squirrel_near_nest();
    assert.is_true(squirrel_entity.die(player().force, player().character));
    retaliation.escalate(new_incident({ player_index: 2, tick: game.tick - constants.retaliation_window - 1 }));
    const old = storage.squirrel_retaliation.get(`${surface().index}:2`)!;
    assert.is_not_nil(old.pending_wave);

    retaliation.forget_expired(game.tick);
    assert.is_nil(old.pending_wave);
    assert.same([], old.recent_incidents);
    assert.is_not_nil(get_state().pending_wave);
    assert.is_true(get_feedback().length > 0);

    retaliation.forget_expired(game.tick + constants.retaliation_feedback_duration);
    assert.same([], get_feedback());
  });
});
