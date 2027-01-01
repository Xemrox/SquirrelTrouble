// The retaliation as it is in a save: every key, the form of each value, and lists that start at 1 in Lua. A change that
// turns this test red needs a migration. The test uses only the interface of the package, and reads the storage as data.

import type { uint32 } from "factorio:runtime";
import * as squirrels from "../../scripts/squirrels/module";
import { surface } from "../scene";
import * as constants from "../../scripts/constants";
import * as retaliation_debug from "../../scripts/retaliation/debug";
import * as retaliation from "../../scripts/retaliation/module";
import * as death_scene from "./death_scene";
import {
  build_nest,
  expire_feedback_at,
  from_origin,
  new_incident,
  ORIGIN,
  player,
  process_waves,
} from "./death_scene";

const MESSAGE = "message.squirrel-madness-squirrel-killed-warning";

function key(): string {
  return `${surface().index}:${player().index}`;
}

describe("stored retaliation", () => {
  before_each(death_scene.set_up);
  after_each(death_scene.tear_down);

  it("keeps the keys, shapes and first indexes of a waiting wave", () => {
    const nest = build_nest(from_origin(18, 0));
    const { tick } = game;
    // This one no longer counts. So the others move to the start of their list.
    retaliation.escalate(new_incident({ incident_id: 4, tick: tick - constants.retaliation_window - 1 }));
    retaliation.escalate(new_incident({ incident_id: 5, tick: tick - 1, severity: 2 }));
    retaliation.escalate(new_incident({ incident_id: 6, position: from_origin(1, 2) }));

    const state = {
      surface_index: surface().index,
      player_index: player().index,
      recent_incidents: [
        { incident_id: 5, tick: tick - 1, severity: 2, kind: "death" },
        { incident_id: 6, tick, severity: 3, kind: "death" },
      ],
      total_severity: 5,
      pending_wave: {
        incident_id: 6,
        trigger: "death",
        tick,
        severity: 3,
        retaliation_level: 5,
        target_position: from_origin(1, 2),
        source_position: nest.position,
        // The tasks of the first two waves had the ids before it.
        task_id: 3,
      },
    };
    assert.same({ [key()]: state }, storage.squirrel_retaliation);
  });

  it("keeps the keys, shapes and first indexes of a launched wave", () => {
    const nest = build_nest(from_origin(18, 0));
    const { tick } = game;
    // The level is higher than the severity of the last death, but still enough for only one biter.
    retaliation.escalate(new_incident({ incident_id: 1, severity: 0.5 }));
    retaliation.escalate(new_incident({ incident_id: 2, severity: 0.5 }));
    process_waves(tick + constants.retaliation_wave_delay);

    const units = death_scene.launched_wave_units(storage.squirrel_retaliation.get(key()));
    const state = {
      surface_index: surface().index,
      player_index: player().index,
      recent_incidents: [
        { incident_id: 1, tick, severity: 0.5, kind: "death" },
        { incident_id: 2, tick, severity: 0.5, kind: "death" },
      ],
      total_severity: 1,
      last_wave: {
        incident_id: 2,
        trigger: "death",
        tick,
        launched_tick: tick + constants.retaliation_wave_delay,
        severity: 0.5,
        retaliation_level: 1,
        target_position: ORIGIN,
        source_position: nest.position,
        unit_name: "small-biter",
        unit_count: 1,
        unit_positions: [units[0]!.position],
        status: "launched",
      },
    };
    assert.same({ [key()]: state }, storage.squirrel_retaliation);
  });

  it("keeps the keys and shapes of a wave without a nest, and of a new entry", () => {
    const { tick } = game;
    retaliation.escalate(new_incident());
    process_waves(tick + constants.retaliation_wave_delay);
    retaliation_debug.state(surface().index, 7);

    const state = {
      surface_index: surface().index,
      player_index: player().index,
      recent_incidents: [{ incident_id: 1, tick, severity: 3, kind: "death" }],
      total_severity: 3,
      last_wave: {
        incident_id: 1,
        trigger: "death",
        tick,
        launched_tick: tick + constants.retaliation_wave_delay,
        severity: 3,
        retaliation_level: 3,
        target_position: ORIGIN,
        source_position: ORIGIN,
        unit_count: 0,
        unit_positions: [],
        status: "no-source",
      },
    };
    const other = { surface_index: surface().index, player_index: 7, recent_incidents: [], total_severity: 0 };
    assert.same({ [key()]: state, [`${surface().index}:7`]: other }, storage.squirrel_retaliation);
  });

  it("keeps the keys, shapes and first indexes of the pins and alerts", () => {
    const nest = build_nest(from_origin(18, 0));
    const force = player().force;
    const squirrel_id: uint32 = remote.call(
      constants.mod_name,
      "debug_spawn_squirrel",
      surface().index,
      ORIGIN.x + 6,
      ORIGIN.y,
    )!;
    const squirrel = squirrels.entity_for_squirrel_id(squirrel_id)!;
    const destination_position = from_origin(5, 6);
    const death = new_incident({ incident_id: 3 });
    const relocation = new_incident({ incident_id: 4, kind: "relocation", destination_position });
    const { retaliation_level, revenge_source } = retaliation.escalate(death);
    death.retaliation_level = retaliation_level;
    death.revenge_source = revenge_source;

    // This one expires. So the others move to the start of the list.
    retaliation.notify(surface(), force, player().index, new_incident({ incident_id: 2 }));
    retaliation_debug.storage_feedback()[0]!.expires_tick = game.tick;
    retaliation.notify(surface(), force, player().index, death);
    retaliation.notify_relocation(player(), squirrel_id, relocation);
    retaliation.notify_relocation(player(), undefined, relocation);
    assert.equal(4, expire_feedback_at(game.tick));

    const stored = storage.squirrel_retaliation_feedback;
    const chart_tag = force.find_chart_tags(surface())[0]!;
    const common = { player_index: player().index, expires_tick: game.tick + constants.retaliation_feedback_duration };
    const surface_index = surface().index;
    const expected = [
      {
        ...common,
        kind: "death-site-pin",
        incident_id: 3,
        // The first pin had the id 1 and the first task, and the wave has the second task.
        feedback_id: 2,
        task_id: 3,
        surface_index,
        tag: chart_tag,
        tag_number: chart_tag.tag_number,
        position: ORIGIN,
        text: "Squirrel death site",
      },
      {
        ...common,
        kind: "revenge-source-alert",
        incident_id: 3,
        entity: nest,
        entity_unit_number: nest.unit_number,
        message: [MESSAGE, 3],
      },
      {
        ...common,
        kind: "relocation-destination-pin",
        incident_id: 4,
        feedback_id: 3,
        task_id: 4,
        surface_index,
        tag: stored[2]!.tag,
        position: destination_position,
        entity_unit_number: squirrel.unit_number,
      },
      {
        ...common,
        kind: "relocation-destination-pin",
        incident_id: 4,
        feedback_id: 4,
        task_id: 5,
        surface_index,
        tag: stored[3]!.tag,
        position: destination_position,
      },
    ];
    assert.same(expected, stored);
    assert.equal("LuaPin", stored[2]!.tag!.object_name);
    assert.equal("LuaPin", stored[3]!.tag!.object_name);
    assert.is_nil(stored[4]);
  });
});
