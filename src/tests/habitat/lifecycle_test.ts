// Behavioral tests for scripts/habitat/lifecycle.ts: how saplings mature, and how
// nut trees are picked, recover, and are felled, with the effect on the region.
// Also the edges: harvest_nut_tree scheduling, resolve_pending_replacements
// with mixed due/not-due entries and its empty-list fast path, surface-scoped
// maturation, and the per-surface filtering of all commands. And the stored form
// of the entries, because old saves contain it.

import type { LuaEntity, LuaInventory, LuaPlayer, LuaSurface, MapPosition, uint32 } from "factorio:runtime";
import * as scene from "tests.scene";
import * as constants from "../../scripts/constants";
import * as lifecycle from "../../scripts/habitat/lifecycle";
import * as habitat from "../../scripts/habitat/module";
import * as world from "../../scripts/habitat/world";
import * as regions from "../../scripts/regions/module";
import type { TrackedTree } from "../../scripts/storage";

/** The fields of a region report that these tests read. */
interface Report {
  tree_count: number;
  sapling_count: number;
  nut_tree_count: number;
  harvested_nut_tree_count: number;
  nut_tree_bonus: number;
  recent_tree_loss: number;
  recent_tree_loss_penalty: number;
  forest_health: number;
  squirrel_trust: number;
}

/** Without `this: void`, a replacement gets its arguments shifted by one. */
type CreateEntity = (
  this: void,
  surface: LuaSurface,
  name: string,
  position: MapPosition,
  raise_built: boolean,
) => LuaEntity | undefined;

const surface = scene.surface;

// Origin placed well clear of the other tests.
const ORIGIN = { x: 1400, y: 1400 };

function player(): LuaPlayer {
  return game.players[1]!;
}

function main_inventory(): LuaInventory {
  return player().get_main_inventory()!;
}

function at(dx: number): MapPosition {
  return { x: ORIGIN.x + dx, y: ORIGIN.y };
}

function new_entity(name: string, position: MapPosition = ORIGIN, on_surface = surface()): LuaEntity {
  const entity = on_surface.create_entity({ name, position, force: "neutral" });
  assert.is_not_nil(entity);
  return entity!;
}

function find(name: string, position: MapPosition): LuaEntity | undefined {
  return surface().find_entities_filtered({ position, name, limit: 1 })[0];
}

function count_entities(name: string, on_surface = surface()): uint32 {
  return on_surface.count_entities_filtered({ position: ORIGIN, radius: 20, name });
}

function first_entry(entries: LuaMap<uint32, TrackedTree>): TrackedTree | undefined {
  for (const [, entry] of entries) return entry;
  return undefined;
}

function recompute_at(position: MapPosition): Report {
  return remote.call(constants.mod_name, "force_recompute_at_position", surface().index, position.x, position.y);
}

function force_mature_with_command(): uint32 {
  return remote.call(constants.mod_name, "force_mature_all_saplings", surface().index);
}

/** Raises the event of a built sapling, so that the mod registers it. */
function plant_sapling(): LuaEntity {
  const sapling = surface().create_entity({
    name: constants.names.nut_sapling,
    position: ORIGIN,
    force: "neutral",
    raise_built: true,
  });
  assert.is_not_nil(sapling);
  return sapling!;
}

function move(tree: LuaEntity, position: MapPosition): void {
  assert.is_true(tree.teleport(position, undefined, true));
}

function amount_from(entity_name: string, item_name: string): uint32 {
  for (const product of prototypes.entity[entity_name]!.mineable_properties.products ?? []) {
    if (product.type === "item" && product.name === item_name) return product.amount ?? product.amount_max!;
  }

  return 0;
}

/** The two kinds of trees that become nut trees. */
const KINDS = [
  {
    name: constants.names.nut_sapling,
    entries: "saplings",
    register: lifecycle.register_sapling,
    growth_time: constants.nut_sapling_growth_time,
  },
  {
    name: constants.names.nut_tree_harvested,
    entries: "harvested_nut_trees",
    register: lifecycle.register_harvested_nut_tree,
    growth_time: constants.nut_tree_harvest_regrowth_time,
  },
] as const;

describe("habitat.lifecycle submodule", () => {
  before_each(() => {
    scene.set_up(ORIGIN);
  });

  after_each(scene.tear_down);

  it("resolve_pending_replacements is a no-op when nothing is pending", () => {
    assert.equal(0, lifecycle.resolve_pending_replacements(game.tick + 10, surface().index));
  });

  it("schedules a harvested-tree replacement and reports success without removing the tree", () => {
    const nut_tree = new_entity(constants.names.nut_tree);

    const ok = lifecycle.harvest_nut_tree(nut_tree, 500);

    assert.is_true(ok);
    assert.equal(1, storage.pending_entity_replacements.length);
    const scheduled = storage.pending_entity_replacements[0]!;
    assert.equal(constants.names.nut_tree_harvested, scheduled.name);
    assert.equal(501, scheduled.due_tick);
    // NOTE: harvest_nut_tree does not destroy the original entity. In runtime it
    // is driven from the mining event, which removes the tree; called directly the
    // original nut tree remains standing. Documented edge, asserted as-is.
    assert.is_true(nut_tree.valid);
  });

  it("harvest_nut_tree rejects non-nut-tree entities", () => {
    const sapling = new_entity(constants.names.nut_sapling);
    assert.is_false(lifecycle.harvest_nut_tree(sapling, 500));
    assert.equal(0, storage.pending_entity_replacements.length);
  });

  it("only resolves replacements whose due tick has arrived", () => {
    storage.pending_entity_replacements = [
      { surface_index: surface().index, position: at(0), name: constants.names.nut_tree, due_tick: 100 },
      { surface_index: surface().index, position: at(8), name: constants.names.nut_tree, due_tick: 10000 },
    ];

    const created = lifecycle.resolve_pending_replacements(200, surface().index);

    assert.equal(1, created);
    // the not-yet-due replacement is retained for later
    assert.equal(1, storage.pending_entity_replacements.length);
    assert.equal(10000, storage.pending_entity_replacements[0]!.due_tick);

    assert.is_not_nil(find(constants.names.nut_tree, at(0)));
  });

  it("re-registers a harvested nut tree when its scheduled replacement resolves", () => {
    storage.pending_entity_replacements = [
      { surface_index: surface().index, position: at(0), name: constants.names.nut_tree_harvested, due_tick: 100 },
    ];

    const created = lifecycle.resolve_pending_replacements(200, surface().index);

    assert.equal(1, created);
    // resolving a harvested-tree replacement re-enters the regrowth tracker
    assert.equal(1, table_size(storage.harvested_nut_trees));

    assert.is_not_nil(find(constants.names.nut_tree_harvested, at(0)));
  });

  it("stores trees by ids that count from 1 for each kind, and replacements as a list from 1", () => {
    const { index } = surface();
    for (const dx of [0, 4]) {
      lifecycle.register_sapling(new_entity(constants.names.nut_sapling, at(dx)), 100);
      lifecycle.register_harvested_nut_tree(new_entity(constants.names.nut_tree_harvested, at(dx + 8)), 200);
      lifecycle.harvest_nut_tree(new_entity(constants.names.nut_tree, at(dx + 16)), 300);
    }

    // With LuaTable, the numbers here are the keys in the save.
    const stored = new LuaTable<string, unknown>();
    for (const [name, value] of pairs(storage)) stored.set(name, value);
    const sapling_tick = 100 + constants.nut_sapling_growth_time;
    const harvested_tick = 200 + constants.nut_tree_harvest_regrowth_time;
    assert.same(
      {
        1: { surface_index: index, position: at(0), mature_tick: sapling_tick },
        2: { surface_index: index, position: at(4), mature_tick: sapling_tick },
      },
      stored.get("saplings"),
    );
    assert.same(
      {
        1: { surface_index: index, position: at(8), mature_tick: harvested_tick },
        2: { surface_index: index, position: at(12), mature_tick: harvested_tick },
      },
      stored.get("harvested_nut_trees"),
    );
    assert.same(
      {
        1: { surface_index: index, position: at(16), name: "nut-tree-harvested", due_tick: 301 },
        2: { surface_index: index, position: at(20), name: "nut-tree-harvested", due_tick: 301 },
      },
      stored.get("pending_entity_replacements"),
    );
    assert.equal(3, stored.get("next_sapling_id"));
    assert.equal(3, stored.get("next_harvested_nut_tree_id"));
  });

  it("registers a sapling with the configured maturation delay", () => {
    const sapling = new_entity(constants.names.nut_sapling);
    const record = lifecycle.register_sapling(sapling, 1000);

    assert.is_not_nil(record);
    assert.equal(1000 + constants.nut_sapling_growth_time, record!.mature_tick);
    assert.equal(1, table_size(storage.saplings));
  });

  it("tells the region about a new sapling and a removed one", () => {
    const region = regions.mark_dirty(surface().index, ORIGIN);
    const sapling = new_entity(constants.names.nut_sapling);

    region.dirty = false;
    lifecycle.register_sapling(sapling, 1000);
    assert.is_true(region.dirty);

    region.dirty = false;
    lifecycle.unregister_sapling(surface().index, ORIGIN);
    assert.is_true(region.dirty);
  });

  it("only matures saplings that are due", () => {
    const sapling = new_entity(constants.names.nut_sapling);
    lifecycle.register_sapling(sapling, 1000);

    // before the maturation tick: nothing matures
    assert.equal(0, lifecycle.mature_ready_saplings(1000, surface().index));
    assert.equal(1, table_size(storage.saplings));

    // forcing the maturation tick to now matures it into a nut tree
    assert.equal(1, lifecycle.force_mature_all_saplings(2000, surface().index));
    assert.equal(0, table_size(storage.saplings));

    assert.is_not_nil(find(constants.names.nut_tree, ORIGIN));
  });

  it("force_mature_all_saplings ignores saplings on other surfaces", () => {
    const sapling = new_entity(constants.names.nut_sapling);
    lifecycle.register_sapling(sapling, 1000);

    // a non-matching surface index leaves the sapling untouched
    const other_surface = surface().index + 99;
    assert.equal(0, lifecycle.force_mature_all_saplings(99999, other_surface));
    assert.equal(1, table_size(storage.saplings));
  });

  it("grows each sapling once, also when its time is already over", () => {
    const started = game.tick;
    const late_start = started + constants.nut_sapling_growth_time;
    lifecycle.register_sapling(new_entity(constants.names.nut_sapling), started);
    lifecycle.register_sapling(new_entity(constants.names.nut_sapling, at(8)), late_start);

    const first_check = late_start + 1;
    assert.equal(1, lifecycle.mature_ready_saplings(first_check));
    assert.equal(1, count_entities(constants.names.nut_tree));
    assert.equal(1, count_entities(constants.names.nut_sapling));
    assert.equal(0, lifecycle.mature_ready_saplings(first_check));

    assert.equal(1, lifecycle.mature_ready_saplings(first_check + constants.nut_sapling_growth_time));
    assert.equal(2, count_entities(constants.names.nut_tree));
    assert.equal(0, count_entities(constants.names.nut_sapling));
  });

  it("lets a picked nut tree recover after the regrowth time, not before", () => {
    const picked_tick = game.tick + 100;
    lifecycle.register_harvested_nut_tree(new_entity(constants.names.nut_tree_harvested), picked_tick);

    const due_tick = picked_tick + constants.nut_tree_harvest_regrowth_time;
    assert.equal(0, lifecycle.recover_ready_harvested_nut_trees(due_tick - 1));
    assert.equal(1, lifecycle.recover_ready_harvested_nut_trees(due_tick));
    assert.equal(1, count_entities(constants.names.nut_tree));
  });

  it("keeps the saplings of a loaded save when new ones are planted", () => {
    lifecycle.register_sapling(new_entity(constants.names.nut_sapling), game.tick);
    // In a save that was played for a while, the numbers of the earlier saplings are used up.
    const loaded = first_entry(storage.saplings)!;
    storage.saplings = new LuaMap();
    storage.saplings.set(4, loaded);
    storage.next_sapling_id = 5;

    for (const offset of [8, 16]) {
      lifecycle.register_sapling(new_entity(constants.names.nut_sapling, at(offset)), game.tick);
    }

    assert.equal(3, lifecycle.force_mature_all_saplings(game.tick));
  });

  it("registers only entities of the right kind", () => {
    const { names } = constants;
    // In the alphabet, the chest comes before all of them and the forest tree after them.
    const all_names = ["iron-chest", names.nut_sapling, names.nut_tree, names.nut_tree_harvested, "tree-01"];
    const register = [
      [names.nut_sapling, lifecycle.register_sapling],
      [names.nut_tree, lifecycle.harvest_nut_tree],
      [names.nut_tree_harvested, lifecycle.register_harvested_nut_tree],
    ] as const;

    for (const name of all_names) {
      const entity = new_entity(name);
      for (const [accepted_name, register_entity] of register) {
        const accepted = register_entity(entity, game.tick);
        assert.equal(
          name === accepted_name,
          accepted !== undefined && accepted !== false,
          `${accepted_name} got ${name}`,
        );
      }
      entity.destroy();
    }
  });

  it("registers nothing for an entity that is missing or gone", () => {
    const gone = new_entity(constants.names.nut_sapling);
    gone.destroy();

    assert.is_nil(lifecycle.register_sapling(undefined));
    assert.is_nil(lifecycle.register_sapling(gone));
    assert.is_nil(lifecycle.register_harvested_nut_tree(undefined));
    assert.is_nil(lifecycle.register_harvested_nut_tree(gone));
  });

  it("harvests and tracks nothing for an entity that is missing or gone", () => {
    const gone_tree = new_entity(constants.names.nut_tree);
    gone_tree.destroy();
    const gone_sapling = new_entity(constants.names.nut_sapling);
    gone_sapling.destroy();

    assert.is_false(lifecycle.harvest_nut_tree(undefined));
    assert.is_false(lifecycle.harvest_nut_tree(gone_tree));
    assert.is_falsy(lifecycle.is_tracked_tree(undefined));
    assert.is_falsy(lifecycle.is_tracked_tree(gone_sapling));
  });

  for (const { name, entries, register, growth_time } of KINDS) {
    it(`replaces the entry of a tree that is gone, also when something else stands there: ${name}`, () => {
      const gone = new_entity(name);
      register(gone, 100);
      gone.destroy();
      new_entity(constants.names.nut_tree);

      register(new_entity(name), 200);

      assert.equal(1, table_size(storage[entries]));
      assert.equal(200 + growth_time, first_entry(storage[entries])!.mature_tick);
    });
  }

  it("forgets the tree that stood there first, also when its entry is not the first one", () => {
    // Above 1024, the game goes through the ids in the order in which they were stored.
    for (const id of [5002, 5001, 5003]) {
      storage.harvested_nut_trees.set(id, { surface_index: surface().index, position: ORIGIN, mature_tick: id });
    }

    lifecycle.unregister_harvested_nut_tree(surface().index, ORIGIN);

    assert.equal(2, table_size(storage.harvested_nut_trees));
    assert.is_nil(storage.harvested_nut_trees.get(5001));
  });

  it("tells the region about a tree that grew, a picked nut tree that was placed, and one that was cloned", () => {
    const region = regions.mark_dirty(surface().index, ORIGIN);
    function marks_region(change: () => void): boolean {
      region.dirty = false;
      change();
      return region.dirty;
    }
    const picked = new_entity(constants.names.nut_tree_harvested, at(-4));
    lifecycle.register_harvested_nut_tree(picked, 100);
    storage.pending_entity_replacements = [
      { surface_index: surface().index, position: at(-8), name: constants.names.nut_tree_harvested, due_tick: 100 },
    ];
    const clone = new_entity(constants.names.nut_tree_harvested, at(-12));

    assert.is_true(marks_region(() => lifecycle.register_cloned_tree(picked, clone, 100)));
    assert.is_true(marks_region(() => lifecycle.resolve_pending_replacements(100)));
    assert.is_true(marks_region(() => lifecycle.force_recover_all_harvested_nut_trees(100)));
  });

  it("tells the region that a nut tree was harvested", () => {
    const region = regions.mark_dirty(surface().index, ORIGIN);
    const nut_tree = new_entity(constants.names.nut_tree);
    region.dirty = false;

    lifecycle.harvest_nut_tree(nut_tree, 100);

    assert.is_true(region.dirty);
  });

  it("drops the trees and the replacements of a surface that is gone", () => {
    const missing_index = surface().index + 1000;
    storage.saplings.set(1, { surface_index: missing_index, position: ORIGIN, mature_tick: 100 });
    storage.pending_entity_replacements = [
      { surface_index: missing_index, position: ORIGIN, name: constants.names.nut_tree_harvested, due_tick: 100 },
    ];

    assert.equal(0, lifecycle.mature_ready_saplings(100));
    assert.equal(0, lifecycle.resolve_pending_replacements(100));

    assert.equal(0, table_size(storage.saplings));
    assert.equal(0, storage.pending_entity_replacements.length);
  });

  it("raises no event of a built entity when a tree grows or a picked nut tree is placed", () => {
    const changeable: { create_neutral_entity: CreateEntity } = world;
    const real_create = changeable.create_neutral_entity;
    const raised: [name: string, raise_built: boolean][] = [];
    changeable.create_neutral_entity = (on_surface, name, position, raise_built) => {
      raised.push([name, raise_built]);
      return real_create(on_surface, name, position, raise_built);
    };
    after_test(() => {
      changeable.create_neutral_entity = real_create;
    });
    lifecycle.register_sapling(new_entity(constants.names.nut_sapling), 100);
    lifecycle.harvest_nut_tree(new_entity(constants.names.nut_tree, at(8)), 100);

    lifecycle.force_mature_all_saplings(200);
    lifecycle.resolve_pending_replacements(200);

    assert.same(
      [
        [constants.names.nut_tree, false],
        [constants.names.nut_tree_harvested, false],
      ],
      raised,
    );
  });

  describe("when the game creates no entity", () => {
    const changeable: { create_neutral_entity: CreateEntity } = world;
    const create_neutral_entity = changeable.create_neutral_entity;

    before_each(() => {
      changeable.create_neutral_entity = () => undefined;
    });

    after_each(() => {
      changeable.create_neutral_entity = create_neutral_entity;
    });

    it("tries again later for all picked nut trees", () => {
      for (const offset of [0, 8]) {
        const nut_tree = new_entity(constants.names.nut_tree, at(offset));
        lifecycle.harvest_nut_tree(nut_tree, game.tick);
        nut_tree.destroy();
      }

      assert.equal(0, lifecycle.resolve_pending_replacements(game.tick + 1));

      changeable.create_neutral_entity = create_neutral_entity;
      assert.equal(2, lifecycle.resolve_pending_replacements(game.tick + 2));
      assert.equal(2, count_entities(constants.names.nut_tree_harvested));
    });

    it("does not count a sapling as grown", () => {
      lifecycle.register_sapling(new_entity(constants.names.nut_sapling), game.tick);
      assert.equal(0, lifecycle.force_mature_all_saplings(game.tick));
    });
  });

  // The mod supports only one surface so far, so these tests let it support a second one.
  describe("with trees at the same place on two surfaces", () => {
    const changeable: { is_supported_surface: (this: void, surface: LuaSurface | undefined) => boolean } = world;
    const is_supported_surface = changeable.is_supported_surface;
    let other_surface: LuaSurface;

    before_each(() => {
      other_surface = scene.create_second_surface(ORIGIN);
      changeable.is_supported_surface = () => true;
    });

    after_each(() => {
      changeable.is_supported_surface = is_supported_surface;
    });

    /**
     * Puts the entity on both surfaces and registers it there. Then runs check with the surface that gets
     * the command and the one that must stay as it is. Does this for each of the two surfaces.
     */
    function for_each_surface(
      name: string,
      register: (this: void, entity: LuaEntity, tick: uint32) => unknown,
      check: (given: LuaSurface, untouched: LuaSurface) => void,
    ): void {
      const pairs_of_surfaces: [LuaSurface, LuaSurface][] = [
        [surface(), other_surface],
        [other_surface, surface()],
      ];
      for (const pair of pairs_of_surfaces) {
        storage.saplings = new LuaMap();
        storage.harvested_nut_trees = new LuaMap();
        storage.pending_entity_replacements = [];
        for (const on_surface of pair) {
          const old_entities = on_surface.find_entities_filtered({ position: ORIGIN, radius: 20 });
          for (const old_entity of old_entities) old_entity.destroy();
          register(new_entity(name, ORIGIN, on_surface), game.tick);
        }

        check(pair[0], pair[1]);
      }
    }

    it("grows only the ready saplings of the given surface", () => {
      const due_tick = game.tick + constants.nut_sapling_growth_time;

      for_each_surface(constants.names.nut_sapling, lifecycle.register_sapling, (given, untouched) => {
        assert.equal(1, lifecycle.mature_ready_saplings(due_tick, given.index));
        assert.equal(1, count_entities(constants.names.nut_tree, given));
        assert.equal(1, count_entities(constants.names.nut_sapling, untouched));
      });
    });

    it("replaces only the picked nut trees of the given surface", () => {
      for_each_surface(constants.names.nut_tree, lifecycle.harvest_nut_tree, (given, untouched) => {
        assert.equal(1, lifecycle.resolve_pending_replacements(game.tick + 1, given.index));
        assert.equal(1, count_entities(constants.names.nut_tree_harvested, given));
        assert.equal(0, count_entities(constants.names.nut_tree_harvested, untouched));
      });
    });

    it("forces only the saplings of the given surface to grow", () => {
      for_each_surface(constants.names.nut_sapling, lifecycle.register_sapling, (given) => {
        assert.equal(1, lifecycle.force_mature_all_saplings(game.tick, given.index));
        // The sapling of the other surface still needs its whole time.
        assert.equal(0, lifecycle.mature_ready_saplings(game.tick));
      });
    });

    it("forces only the picked nut trees of the given surface to recover", () => {
      for_each_surface(constants.names.nut_tree_harvested, lifecycle.register_harvested_nut_tree, (given) => {
        assert.equal(1, lifecycle.force_recover_all_harvested_nut_trees(game.tick, given.index));
        assert.equal(0, lifecycle.recover_ready_harvested_nut_trees(game.tick));
      });
    });

    it("forgets only the sapling of the given surface", () => {
      // The sapling that stays has the lower id, so its entry would be the first one to go.
      for_each_surface(constants.names.nut_sapling, lifecycle.register_sapling, (untouched, given) => {
        lifecycle.unregister_sapling(given.index, ORIGIN);
        assert.equal(1, lifecycle.force_mature_all_saplings(game.tick));
        assert.equal(1, count_entities(constants.names.nut_tree, untouched));
      });
    });
  });

  it("matures planted saplings into nut trees and improves local habitat", () => {
    const before = recompute_at(ORIGIN);
    plant_sapling();

    assert.equal(1, force_mature_with_command());

    const after = recompute_at(ORIGIN);

    assert.equal(0, before.nut_tree_count);
    assert.equal(1, after.nut_tree_count);
    assert.equal(0, after.sapling_count);
    assert.is_true(after.forest_health > before.forest_health);
    assert.is_true(after.squirrel_trust > before.squirrel_trust);
  });

  it("clears stale sapling records when the entity disappears before maturation", () => {
    const sapling = plant_sapling();

    assert.equal(1, table_size(storage.saplings));

    sapling.destroy();

    assert.equal(1, table_size(storage.saplings));
    assert.equal(0, force_mature_with_command());
    assert.equal(0, table_size(storage.saplings));
  });

  it("unregisters sapling records when removal bookkeeping runs", () => {
    plant_sapling();

    assert.equal(1, table_size(storage.saplings));

    habitat.unregister_sapling(surface().index, ORIGIN);

    assert.equal(0, table_size(storage.saplings));
  });

  describe("when another mod moves trees", () => {
    it("keeps the growth of each sapling when a row of them moves by its own spacing", () => {
      const saplings: LuaEntity[] = [];
      storage.saplings = new LuaMap();
      for (const place of $range(1, 3)) {
        saplings.push(new_entity(constants.names.nut_sapling, at(place * 3)));
        // The first sapling has the highest id, so the ids do not follow the order of the moves.
        storage.saplings.set(4 - place, {
          surface_index: surface().index,
          position: at(place * 3),
          mature_tick: game.tick + place * 1000,
        });
      }
      storage.next_sapling_id = 4;

      // For a moment, each one stands on the place of the next one.
      for (const [index, sapling] of saplings.entries()) move(sapling, at((index + 1) * 3 + 3));

      const mature_ticks = new LuaMap<number, number>();
      for (const [, entry] of storage.saplings) {
        mature_ticks.set(entry.position.x - ORIGIN.x, entry.mature_tick - game.tick);
      }
      assert.same({ 6: 1000, 9: 2000, 12: 3000 }, mature_ticks);
    });

    it("forgets the growth of a sapling that is gone when another one moves to its place", () => {
      const moved = new_entity(constants.names.nut_sapling, at(0));
      const gone = new_entity(constants.names.nut_sapling, at(6));
      lifecycle.register_sapling(moved, 100);
      lifecycle.register_sapling(gone, 200);
      gone.destroy();

      move(moved, at(6));

      assert.equal(1, table_size(storage.saplings));
      assert.same(
        { surface_index: surface().index, position: at(6), mature_tick: 100 + constants.nut_sapling_growth_time },
        first_entry(storage.saplings),
      );
    });

    for (const { name, entries, register, growth_time } of KINDS) {
      it(`keeps the growth of a tree that moves onto another one, which then goes away: ${name}`, () => {
        const moved = new_entity(name, at(0));
        const below = new_entity(name, at(6));
        register(moved, 200);
        register(below, 100);

        move(moved, at(6));
        below.destroy({ raise_destroy: true });

        assert.equal(1, table_size(storage[entries]));
        assert.same(
          { surface_index: surface().index, position: at(6), mature_tick: 200 + growth_time },
          first_entry(storage[entries]),
        );
      });
    }
  });

  describe("when the engineer mines nut trees", () => {
    let old_position: MapPosition;

    before_each(() => {
      old_position = player().physical_position;
      main_inventory().clear();
    });

    after_each(() => {
      main_inventory().clear();
      player().teleport(old_position, surface());
    });

    it("harvests nut trees without counting as deforestation", () => {
      const position = at(12);
      const nut_tree = new_entity(constants.names.nut_tree, position);
      const before = recompute_at(position);

      player().teleport({ x: position.x + 1, y: position.y }, surface());

      assert.is_true(player().mine_entity(nut_tree, true));
      assert.equal(1, habitat.resolve_pending_replacements(game.tick + 1, surface().index));

      const after = recompute_at(position);
      const expected_nuts = amount_from(constants.names.nut_tree, constants.names.nut);

      assert.is_not_nil(find(constants.names.nut_tree_harvested, position));
      assert.is_true(expected_nuts > 0);
      assert.equal(expected_nuts, main_inventory().get_item_count(constants.names.nut));
      // two harvests must stock a feeder past the threshold, or the mitigation loop stays tedious
      assert.is_true(expected_nuts * 2 >= constants.stocked_feeder_threshold);
      assert.equal(0, after.recent_tree_loss);
      assert.equal(0, after.recent_tree_loss_penalty);
      assert.equal(before.tree_count, after.tree_count);
      assert.equal(0, after.nut_tree_count);
      assert.equal(1, after.harvested_nut_tree_count);
      // harvesting is the primary way to stock feeders, so it must not cost standing
      assert.equal(before.nut_tree_bonus, after.nut_tree_bonus);
      assert.equal(before.forest_health, after.forest_health);
      assert.equal(before.squirrel_trust, after.squirrel_trust);
      assert.is_true(storage.force_tutorials.get(player().force.index)!.harvest_hint);
    });

    it("yields vanilla tree wood when a picked nut tree is felled", () => {
      const vanilla_wood = amount_from("tree-05", "wood");
      const picked_wood = amount_from(constants.names.nut_tree_harvested, "wood");

      assert.is_true(vanilla_wood > 0);
      assert.equal(vanilla_wood, picked_wood);

      const position = { x: ORIGIN.x + 28, y: ORIGIN.y + 12 };
      const picked = new_entity(constants.names.nut_tree_harvested, position);

      player().teleport({ x: position.x + 1, y: position.y }, surface());

      assert.is_true(player().mine_entity(picked, true));

      const after = recompute_at(position);

      assert.equal(vanilla_wood, main_inventory().get_item_count("wood"));
      // felling is the permanent choice, so unlike harvesting it does cost standing
      assert.is_true(after.recent_tree_loss > 0);
      assert.equal(0, after.harvested_nut_tree_count);
    });

    it("lets picked nut trees recover into mature nut trees", () => {
      const position = at(20);
      const nut_tree = new_entity(constants.names.nut_tree, position);

      player().teleport({ x: position.x + 1, y: position.y }, surface());

      assert.is_true(player().mine_entity(nut_tree, true));
      assert.equal(1, habitat.resolve_pending_replacements(game.tick + 1, surface().index));
      assert.equal(1, table_size(storage.harvested_nut_trees));
      assert.equal(
        1,
        habitat.force_recover_all_harvested_nut_trees(
          game.tick + constants.nut_tree_harvest_regrowth_time,
          surface().index,
        ),
      );

      assert.is_not_nil(find(constants.names.nut_tree, position));
      assert.equal(0, table_size(storage.harvested_nut_trees));
    });
  });
});
