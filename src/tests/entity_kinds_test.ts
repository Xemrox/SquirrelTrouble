// Behavioral tests for scripts/entity_kinds.ts: how the description of a kind reaches the events of the game. The runtime
// tests raise the real events for the kinds of the mod.

import type { EventId, LuaEntity } from "factorio:runtime";
import {
  handlers_of,
  named,
  of_type,
  tell_builder,
  type EntityBuiltEvent,
  type EntityKind,
} from "../scripts/entity_kinds";
import * as player_messages from "./player_messages";
import * as scene from "./scene";

const ORIGIN = { x: 3400, y: 3400 };
const { events } = defines;

const EVENTS: Record<"built" | "removed" | "cloned" | "moved", EventId<object>[]> = {
  built: [
    events.on_built_entity,
    events.on_robot_built_entity,
    events.script_raised_built,
    events.script_raised_revive,
  ],
  removed: [
    events.on_player_mined_entity,
    events.on_robot_mined_entity,
    events.on_entity_died,
    events.script_raised_destroy,
  ],
  cloned: [events.on_entity_cloned],
  moved: [events.script_raised_teleported],
};

const NOTHING = { nothing_because: "a test" };

function chest(): LuaEntity {
  return scene.track_entity(scene.surface().create_entity({ name: "wooden-chest", position: ORIGIN }))!;
}

function messages_for(event: EntityBuiltEvent): string[] {
  return player_messages.during(() => {
    tell_builder(event, "message.a-test");
  });
}

describe("entity kinds", () => {
  before_each(() => {
    scene.set_up(ORIGIN);
  });
  after_each(scene.tear_down);

  it("matches by name or by type", () => {
    assert.same(
      [
        { filter: "name", name: "a" },
        { filter: "name", name: "b" },
      ],
      named(["a", "b"]),
    );
    assert.same([{ filter: "type", type: "tree" }], of_type(["tree"]));
  });

  it("wants only the events that have a reaction, and only for its own entities", () => {
    const matches = named(["wooden-chest"]);
    const kind: EntityKind = { matches, built: NOTHING, removed: NOTHING, cloned: NOTHING, moved: NOTHING };
    assert.same([], handlers_of(kind));

    for (const [answer, ids] of pairs(EVENTS)) {
      const handlers = handlers_of({ ...kind, [answer]: () => {} });

      assert.equal(1, handlers.length, answer);
      assert.same(ids, handlers[0]!.events);
      assert.equal(matches, handlers[0]!.filters);
    }
  });

  it("gives the reaction the entity and the event, and for a clone the clone", () => {
    const seen: [answer: string, entity: LuaEntity, event: object][] = [];
    const note = (answer: string) => (entity: LuaEntity, event: object) => {
      seen.push([answer, entity, event]);
    };
    const [built, removed, cloned, moved] = handlers_of({
      matches: named(["wooden-chest"]),
      built: note("built"),
      removed: note("removed"),
      cloned: note("cloned"),
      moved: note("moved"),
    });
    const entity = chest();
    const event = { entity };
    const clone_event = { source: "the source", destination: entity };

    built!.run(event);
    removed!.run(event);
    cloned!.run(clone_event);
    moved!.run(event);

    assert.same(
      ["built", "removed", "cloned", "moved"],
      seen.map(([answer]) => answer),
    );
    for (const [answer, seen_entity, seen_event] of seen) {
      assert.equal(entity, seen_entity);
      assert.equal(answer === "cloned" ? clone_event : event, seen_event);
    }
  });

  it("does not react to an entity that another mod destroyed during the same event", () => {
    let calls = 0;
    const [built] = handlers_of({
      matches: named(["wooden-chest"]),
      built: () => {
        calls += 1;
      },
      removed: NOTHING,
      cloned: NOTHING,
      moved: NOTHING,
    });
    const entity = chest();
    built!.run({ entity });
    assert.equal(1, calls);

    entity.destroy();
    built!.run({ entity });
    built!.run({});

    assert.equal(1, calls);
  });

  it("tells only a player who built the entity", () => {
    const player_index = game.players[1]!.index;
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a player whom the game does not know any more
    const gone_index = 9999 as typeof player_index;
    const entity = chest();

    assert.same(["message.a-test"], messages_for({ entity, player_index }));
    assert.same([], messages_for({ entity, player_index: gone_index }));
    assert.same([], messages_for({ entity }));
  });
});
