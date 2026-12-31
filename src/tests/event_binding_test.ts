// Behavioral tests for scripts/event_binding.ts: how several packages share the events of the game. A recorder takes the
// place of the game, because a second registration would replace the handlers of the mod.

import type { LuaEntity, uint32 } from "factorio:runtime";
import { bind, handle, handle_entities, type EntityFilter, type Handlers } from "../scripts/event_binding";
import * as player_messages from "./player_messages";
import * as scene from "./scene";

const ORIGIN = { x: 3400, y: 3400 };

type Registered = (this: void, event?: object) => void;

/** What the game got. */
interface Recorded {
  start?: Registered;
  new_version?: Registered;
  /** By interval. */
  nth_tick: LuaMap<uint32, Registered>;
  /** By event or by the name of an input. */
  events: LuaMap<defines.events | string, { run: Registered; filters?: EntityFilter[] | undefined }>;
  /** How often something was registered. */
  count: number;
}

function registered(...packages: Handlers[]): Recorded {
  const recorded: Recorded = { nth_tick: new LuaMap(), events: new LuaMap(), count: 0 };
  const recorder = {
    on_init: (run: Registered) => {
      recorded.start = run;
    },
    on_configuration_changed: (run: Registered) => {
      recorded.new_version = run;
    },
    on_nth_tick: (interval: uint32, run: Registered) => {
      recorded.nth_tick.set(interval, run);
      recorded.count += 1;
    },
    on_event: (event: defines.events | string, run: Registered, filters?: EntityFilter[]) => {
      recorded.events.set(event, { run, filters });
      recorded.count += 1;
    },
  };
  player_messages.with_global("script", recorder, () => {
    bind(packages);
  });
  return recorded;
}

function build(name: string): LuaEntity {
  return scene.track_entity(scene.surface().create_entity({ name, position: ORIGIN, force: "player" }))!;
}

describe("event binding", () => {
  /** What ran, in this order. */
  let calls: string[];

  before_each(() => {
    calls = [];
  });

  const note = (name: string) => () => {
    calls.push(name);
  };

  it("runs the handlers of one event in the order of the packages, and gives each the event", () => {
    const seen: number[] = [];
    const listener = (factor: number): Handlers => ({
      events: [
        handle([defines.events.on_tick], (event) => {
          seen.push(event.tick * factor);
        }),
      ],
    });

    const { events, count } = registered(listener(1), {}, listener(10), listener(100));
    events.get(defines.events.on_tick)!.run({ tick: 7 });

    assert.same([7, 70, 700], seen);
    assert.equal(1, count);
  });

  it("gives a single handler to the game as it is, so that it costs nothing more", () => {
    const handler = note("tick");

    const { events } = registered({ events: [handle([defines.events.on_tick], handler)] });

    assert.equal(handler, events.get(defines.events.on_tick)!.run);
    assert.is_nil(events.get(defines.events.on_tick)!.filters);
  });

  it("registers one handler for each of its events", () => {
    const both = [defines.events.on_surface_deleted, defines.events.on_surface_cleared];

    const { events } = registered(
      { events: [handle<object>(both, note("both"))] },
      { events: [handle([defines.events.on_surface_cleared], note("cleared"))] },
    );

    events.get(defines.events.on_surface_deleted)!.run({});
    assert.same(["both"], calls);
    events.get(defines.events.on_surface_cleared)!.run({});
    assert.same(["both", "both", "cleared"], calls);
  });

  it("runs the handlers of on_init, on_configuration_changed and an interval in the order of the packages", () => {
    const { start, new_version, nth_tick } = registered(
      {
        on_init: note("init 1"),
        on_configuration_changed: note("changed 1"),
        on_nth_tick: { interval: 60, run: note("60 1") },
      },
      { on_nth_tick: { interval: 90, run: note("90") } },
      {
        on_init: note("init 2"),
        on_configuration_changed: note("changed 2"),
        on_nth_tick: { interval: 60, run: note("60 2") },
      },
    );

    start!();
    new_version!({});
    nth_tick.get(60)!({});
    nth_tick.get(90)!({});

    assert.same(["init 1", "init 2", "changed 1", "changed 2", "60 1", "60 2", "90"], calls);
  });

  it("calls the handlers of a custom input by its name", () => {
    const { events } = registered(
      { inputs: { "first-key": note("first"), "second-key": note("second") } },
      { inputs: { "second-key": note("second again") } },
    );

    events.get("first-key")!.run({ input_name: "first-key" });
    assert.same(["first"], calls);
    events.get("second-key")!.run({ input_name: "second-key" });
    assert.same(["first", "second", "second again"], calls);
  });

  describe("with filters", () => {
    const { on_entity_damaged, on_entity_cloned } = defines.events;
    const chests: EntityFilter = { filter: "name", name: "wooden-chest" };
    const steel_chests: EntityFilter = { filter: "name", name: "steel-chest" };
    const belts: EntityFilter = { filter: "type", type: "transport-belt" };

    before_each(() => {
      scene.set_up(ORIGIN);
    });
    after_each(scene.tear_down);

    const on_damaged = (name: string, ...filters: EntityFilter[]): Handlers => ({
      events: [handle_entities([on_entity_damaged], filters, note(name))],
    });

    it("gives the filters of a single handler to the game, and leaves the check to it", () => {
      const handler = note("damaged");
      const { events } = registered({
        events: [handle_entities([on_entity_damaged], [chests, belts], handler)],
      });

      assert.same([chests, belts], events.get(on_entity_damaged)!.filters);
      assert.equal(handler, events.get(on_entity_damaged)!.run);
    });

    it("combines two different filters, and gives each handler only what its own filter allows", () => {
      const { events } = registered(
        on_damaged("chest", steel_chests, chests),
        on_damaged("belt or chest", belts, chests),
      );
      const { run, filters } = events.get(on_entity_damaged)!;

      assert.same([steel_chests, chests, belts, chests], filters);

      run({ entity: build("transport-belt") });
      assert.same(["belt or chest"], calls);
      run({ entity: build("steel-chest") });
      assert.same(["belt or chest", "chest"], calls);
      run({ entity: build("wooden-chest") });
      assert.same(["belt or chest", "chest", "chest", "belt or chest"], calls);
    });

    for (const [order, is_first] of pairs({ first: true, last: false })) {
      it(`gives the event no filter when one handler has none, and checks the other: ${order}`, () => {
        const all: Handlers = { events: [handle([on_entity_damaged], note("all"))] };
        const only_chests = on_damaged("chest", chests);
        const { events } = is_first ? registered(all, only_chests) : registered(only_chests, all);
        const { run, filters } = events.get(on_entity_damaged)!;

        assert.is_nil(filters);

        run({ entity: build("transport-belt") });
        assert.same(["all"], calls);
        run({ entity: build("wooden-chest") });
        assert.same(is_first ? ["all", "all", "chest"] : ["all", "chest", "all"], calls);
      });
    }

    it("checks the clone in the event of a cloned entity", () => {
      const on_cloned = (name: string, filter: EntityFilter): Handlers => ({
        events: [handle_entities([on_entity_cloned], [filter], note(name))],
      });
      const { events } = registered(on_cloned("chest", chests), on_cloned("belt", belts));

      events.get(on_entity_cloned)!.run({ destination: build("transport-belt") });

      assert.same(["belt"], calls);
    });

    it("still calls the second handler when the first one destroys the entity", () => {
      const destroy: Handlers = {
        events: [
          handle_entities([on_entity_damaged], [chests], ({ entity }) => {
            entity.destroy();
          }),
        ],
      };
      const { events } = registered(destroy, on_damaged("by name", chests), on_damaged("by type", belts));

      events.get(on_entity_damaged)!.run({ entity: build("wooden-chest") });

      assert.same(["by name"], calls);
    });

    it("gives an entity that another mod destroyed during the same event only to handlers without a filter", () => {
      const { events } = registered(on_damaged("chest", chests, belts), {
        events: [handle([on_entity_damaged], note("all"))],
      });
      const chest = build("wooden-chest");
      chest.destroy();

      events.get(on_entity_damaged)!.run({ entity: chest });
      events.get(on_entity_damaged)!.run({});

      assert.same(["all", "all"], calls);
    });
  });
});
