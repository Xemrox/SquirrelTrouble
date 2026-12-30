// Behavioral tests for scripts/squirrels/stash.ts. Exercises the
// real stash bookkeeping
// against live stash entities, inventories and storage so the ongoing
// decomposition of the squirrel runtime cannot silently change stash behavior.

import type { LuaEntity, LuaSurface, MapPosition, uint32 } from "factorio:runtime";
import { create_second_surface, set_up, surface, tear_down } from "tests.scene";
import * as constants from "../../scripts/constants";
import * as stash from "../../scripts/squirrels/stash";
import type { SquirrelRecord } from "../../scripts/storage";
import { record_with } from "./records";

const REGION_X = 5;
const REGION_Y = 5;
const ORIGIN = { x: 300, y: 300 };

function new_stash_entity(position?: MapPosition): LuaEntity {
  const entity = surface().create_entity({
    name: constants.names.stash,
    position: position ?? ORIGIN,
    force: "neutral",
  });
  assert.is_not_nil(entity);
  return entity!;
}

function block_stash(entity: LuaEntity): void {
  entity.get_inventory(defines.inventory.chest)!.set_bar(1);
}

function squirrel_of_region(): SquirrelRecord {
  return record_with({
    surface_index: surface().index,
    region_x: REGION_X,
    region_y: REGION_Y,
    home_position: ORIGIN,
  });
}

function listed_ids(): uint32[] {
  const ids: uint32[] = [];
  for (const match of stash.available_region_stashes(surface().index, REGION_X, REGION_Y)) ids.push(match.stash_id);
  return ids;
}

function stored_stash(stash_id: uint32): object | undefined {
  return storage.squirrel_stashes.get(surface().index)!.get(stash_id);
}

function target_count(stash_id: uint32): uint32 | undefined {
  return storage.squirrel_stash_target_counts.get(stash_id);
}

function trees_south_of(position: MapPosition): uint32 {
  return surface().count_entities_filtered({
    type: "tree",
    area: {
      left_top: { x: position.x - constants.squirrel_stash_occlusion_width, y: position.y },
      right_bottom: {
        x: position.x + constants.squirrel_stash_occlusion_width,
        y: position.y + constants.squirrel_stash_occlusion_reach,
      },
    },
  });
}

function plant_tree(x: number, y: number): LuaEntity | undefined {
  return surface().create_entity({
    name: "tree-01",
    position: { x: ORIGIN.x + x, y: ORIGIN.y + y },
    force: "neutral",
  });
}

function can_place_stash(position: MapPosition): boolean {
  return surface().can_place_entity({ name: constants.names.stash, position, force: "neutral" });
}

/** Registers a stash some tiles to the east of the origin. */
function register_stash_at(offset: number): LuaMultiReturn<[entity: LuaEntity, stash_id: uint32]> {
  const entity = new_stash_entity({ x: ORIGIN.x + offset, y: ORIGIN.y });
  return $multi(entity, stash.register_stash(entity, REGION_X, REGION_Y)!);
}

/**
 * Plants a forest that covers every place in reach. With visible, seen from the origin, it leaves out the trees that
 * cover this place or stand on it. The origin is free, but covered.
 */
function grow_forest(visible?: MapPosition): void {
  const width = constants.squirrel_stash_occlusion_width;
  const reach = constants.squirrel_stash_occlusion_reach;
  // With this spacing, each place has a tree at most width to its side and at most reach to its south.
  const column_spacing = 2 * width;
  const row_spacing = reach;
  const columns = math.ceil(constants.squirrel_stash_search_radius / column_spacing) + 1;
  const rows = math.ceil(constants.squirrel_stash_search_radius / row_spacing) + 1;
  // More than half of a tree, so that the search does not have to find the exact place.
  const margin = 1;

  for (const column of $range(-columns, columns)) {
    for (const row of $range(-rows, rows)) {
      const x = column * column_spacing;
      const y = (row + 0.5) * row_spacing;
      const covers_visible =
        visible &&
        math.abs(x - visible.x) <= width + margin &&
        y >= visible.y - margin &&
        y <= visible.y + reach + margin;
      if (!covers_visible) assert.is_not_nil(plant_tree(x, y));
    }
  }
}

/** Without loot, a squirrel gets a new stash only while the region has room for one. */
function ensure_without_loot(
  count: uint32,
): LuaMultiReturn<[full_stashes: LuaEntity[], chosen: LuaEntity | undefined, record: SquirrelRecord]> {
  const full_stashes: LuaEntity[] = [];
  for (const index of $range(1, count)) {
    const [full_stash] = register_stash_at(index * 2);
    block_stash(full_stash);
    full_stashes.push(full_stash);
  }
  const record = squirrel_of_region();
  return $multi(full_stashes, stash.ensure_stash(record, undefined, ORIGIN), record);
}

describe("squirrels.stash submodule", () => {
  before_each(() => {
    set_up(ORIGIN);
  });
  after_each(tear_down);

  it("registers a stash and lists it for its region", () => {
    const entity = new_stash_entity();
    const stash_id = stash.register_stash(entity, REGION_X, REGION_Y);

    assert.is_number(stash_id);
    const matches = stash.available_region_stashes(surface().index, REGION_X, REGION_Y);
    assert.equal(1, matches.length);
    assert.equal(stash_id, matches[0]!.stash_id);
  });

  it("tracks stash target counts as records claim and release stashes", () => {
    const record = record_with({});
    stash.set_record_stash(record, 7);
    assert.equal(7, record.stash_id);
    assert.equal(1, target_count(7));

    stash.set_record_stash(record, 9);
    assert.equal(9, record.stash_id);
    assert.is_nil(target_count(7));
    assert.equal(1, target_count(9));

    stash.set_record_stash(record, undefined);
    assert.is_nil(record.stash_id);
    assert.is_nil(target_count(9));
  });

  it("keeps an empty stash until the last squirrel gives it up", () => {
    const [entity, stash_id] = register_stash_at(0);
    const first = squirrel_of_region();
    const second = squirrel_of_region();
    stash.set_record_stash(first, stash_id);
    stash.set_record_stash(second, stash_id);

    stash.set_record_stash(first, undefined);
    stash.cleanup_empty_stashes();
    assert.is_true(entity.valid);

    stash.set_record_stash(second, undefined);
    stash.cleanup_empty_stashes();
    assert.is_false(entity.valid);
  });

  it("leaves no count behind when a squirrel gives up a stash that is gone", () => {
    const [, stash_id] = register_stash_at(0);
    const record = squirrel_of_region();
    stash.set_record_stash(record, stash_id);
    stash.unregister_stash(surface().index, stash_id);

    stash.set_record_stash(record, undefined);

    assert.is_nil(record.stash_id);
    assert.is_nil(target_count(stash_id));
  });

  it("counts nothing when there is no squirrel", () => {
    stash.set_record_stash(undefined, 7);

    assert.is_nil(target_count(7));
  });

  it("lists the stashes of a region by age, not by the order in the index", () => {
    // Puts the stashes into the index with the highest id first.
    const expected: uint32[] = [];
    for (const index of $range(5, 1, -1)) {
      storage.next_squirrel_stash_id = 5000 + index;
      const [, stash_id] = register_stash_at(index * 2);
      table.insert(expected, 1, stash_id);
    }

    assert.same(expected, listed_ids());
  });

  it("drops a stash that is gone from the list of its region", () => {
    const [gone, gone_id] = register_stash_at(0);
    const [, kept_id] = register_stash_at(4);
    gone.destroy();

    assert.same([kept_id], listed_ids());
    assert.is_nil(stored_stash(gone_id));
  });

  it("keeps no trace of a removed stash in the index and the counts", () => {
    const [gone, gone_id] = register_stash_at(0);
    const [, kept_id] = register_stash_at(4);
    const record = squirrel_of_region();
    stash.set_record_stash(record, kept_id);
    const index = storage.squirrel_stashes_by_region.get(surface().index)!;
    const key = `${REGION_X},${REGION_Y}`;
    gone.destroy();

    stash.available_region_stashes(surface().index, REGION_X, REGION_Y);
    assert.is_false(index.get(key)!.ids.has(gone_id));
    assert.is_true(index.get(key)!.ids.has(kept_id));

    stash.unregister_stash(surface().index, kept_id);
    assert.is_nil(index.get(key));
    assert.is_nil(target_count(kept_id));
  });

  it("removes only the given stash from its region", () => {
    const [, removed_id] = register_stash_at(0);
    const [, kept_id] = register_stash_at(4);

    stash.unregister_stash(surface().index, removed_id);
    assert.same([kept_id], listed_ids());

    // a second removal finds nothing and changes nothing
    stash.unregister_stash(surface().index, removed_id);
    assert.same([kept_id], listed_ids());
  });

  it("does not register a stash that is gone", () => {
    const entity = new_stash_entity();
    entity.destroy();

    assert.is_nil(stash.register_stash(entity, REGION_X, REGION_Y));
    assert.is_nil(stash.register_stash(undefined, REGION_X, REGION_Y));
    assert.same([], listed_ids());
  });

  it("creates a new stash when a squirrel has none in range", () => {
    const record = squirrel_of_region();

    const entity = stash.ensure_stash(record, { name: constants.names.nut, count: 1 }, ORIGIN);

    assert.is_not_nil(entity);
    assert.equal(constants.names.stash, entity!.name);
    assert.is_number(record.stash_id);
    assert.equal(1, stash.available_region_stashes(surface().index, REGION_X, REGION_Y).length);
  });

  it("reuses an existing acceptable stash in the region", () => {
    const existing = new_stash_entity();
    const existing_id = stash.register_stash(existing, REGION_X, REGION_Y);
    const record = squirrel_of_region();

    const entity = stash.ensure_stash(record, { name: constants.names.nut, count: 1 }, ORIGIN);

    assert.equal(existing.unit_number, entity!.unit_number);
    assert.equal(existing_id, record.stash_id);
  });

  it("lets a squirrel keep its stash when the region has an older one", () => {
    register_stash_at(0);
    const [own, own_id] = register_stash_at(4);
    const record = squirrel_of_region();
    stash.set_record_stash(record, own_id);

    const entity = stash.ensure_stash(record, { name: constants.names.nut, count: 1 }, ORIGIN);

    assert.equal(own, entity);
    assert.equal(own_id, record.stash_id);
  });

  it("creates a stash at the given origin, or else at the home of the squirrel", () => {
    // The game moves a stash to the middle of its tile, so both places are there already.
    const home = { x: ORIGIN.x + 0.5, y: ORIGIN.y + 0.5 };
    const origin = { x: home.x + 6, y: home.y };
    const loot = { name: constants.names.nut, count: 1 };
    const record = squirrel_of_region();
    record.home_position = home;

    const at_origin = stash.ensure_stash(record, loot, origin);
    assert.is_not_nil(at_origin);
    assert.same(origin, at_origin!.position);

    block_stash(at_origin!);
    const at_home = stash.ensure_stash(record, loot);
    assert.is_not_nil(at_home);
    assert.same(home, at_home!.position);
  });

  it("creates another stash while the region is below its limit", () => {
    const [full_stashes, chosen, record] = ensure_without_loot(constants.max_stashes_per_region - 1);

    assert.is_not_nil(chosen);
    assert.equal(full_stashes.length + 1, listed_ids().length);
    assert.equal(record.stash_id, listed_ids()[full_stashes.length]);
  });

  for (const [name, extra] of pairs({ "at its limit": 0, "above its limit": 1 })) {
    it(`uses the oldest stash when the region is ${name}`, () => {
      const [full_stashes, chosen, record] = ensure_without_loot(constants.max_stashes_per_region + extra);

      assert.equal(full_stashes[0], chosen);
      assert.equal(full_stashes.length, listed_ids().length);
      assert.equal(listed_ids()[0], record.stash_id);
    });
  }

  it("reports whether a stash can accept an item stack", () => {
    const entity = new_stash_entity();
    const stack = { name: constants.names.nut, count: 1 };

    assert.is_true(stash.stash_can_accept(entity, stack));

    block_stash(entity);
    assert.is_falsy(stash.stash_can_accept(entity, stack));
  });

  it("totals the items held in an inventory", () => {
    const entity = new_stash_entity();
    const inventory = entity.get_inventory(defines.inventory.chest)!;
    inventory.insert({ name: constants.names.nut, count: 12 });

    assert.equal(12, stash.inventory_total_count(inventory));
  });

  it("counts no items without an inventory", () => {
    assert.equal(0, stash.inventory_total_count(undefined));
  });

  it("moves a stash out from behind a tree canopy", () => {
    // a trunk just south of the origin: nothing collides, but its canopy draws over the origin
    assert.is_not_nil(plant_tree(0, 2));
    assert.is_true(trees_south_of(ORIGIN) > 0);

    const chosen = stash.find_stash_position(surface(), ORIGIN);

    assert.is_not_nil(chosen);
    // the chosen spot must not itself be in a canopy shadow
    assert.equal(0, trees_south_of(chosen!));
    // and it must still be a legal placement near the origin
    assert.is_true(can_place_stash(chosen!));
  });

  it("still returns a position when every nearby spot is under canopy", () => {
    // Grid the area with trunks spaced widely enough that gaps remain placeable, but close enough
    // that every gap sits in some trunk's canopy shadow. Packing them tighter would instead test the
    // unrelated "no room at all" case, where there is genuinely nowhere to put a stash.
    let planted = 0;
    for (const offset_x of $range(-12, 12, 3)) {
      for (const offset_y of $range(-12, 12, 3)) {
        if (plant_tree(offset_x, offset_y)) planted += 1;
      }
    }

    assert.is_true(planted > 0);

    // a hidden stash still beats losing the squirrel's hoard
    const chosen = stash.find_stash_position(surface(), ORIGIN);

    assert.is_not_nil(chosen);
    assert.is_true(can_place_stash(chosen!));
  });

  it("uses the origin when the trees around it do not cover it", () => {
    const beside = constants.squirrel_stash_occlusion_width + 1;
    const too_far_south = constants.squirrel_stash_occlusion_reach + 1;
    assert.is_not_nil(plant_tree(beside, 2));
    assert.is_not_nil(plant_tree(-beside, 2));
    assert.is_not_nil(plant_tree(0, too_far_south));
    assert.is_not_nil(plant_tree(0, -2));

    assert.same(ORIGIN, stash.find_stash_position(surface(), ORIGIN));
  });

  it("uses the covered origin when no place nearby is visible", () => {
    grow_forest();

    assert.is_true(trees_south_of(ORIGIN) > 0);
    assert.same(ORIGIN, stash.find_stash_position(surface(), ORIGIN));
  });

  const far = constants.squirrel_stash_search_radius - 1;
  const VISIBLE_PLACES: Record<string, MapPosition> = {
    north: { x: 0, y: -far },
    "east-northeast": { x: far * math.cos(math.pi / 8), y: -far * math.sin(math.pi / 8) },
    east: { x: far, y: 0 },
    south: { x: 0, y: far },
    west: { x: -far, y: 0 },
  };
  for (const [direction, visible] of pairs(VISIBLE_PLACES)) {
    it(`finds the only visible place of a forest in the ${direction}`, () => {
      grow_forest(visible);

      const chosen = stash.find_stash_position(surface(), ORIGIN)!;

      assert.is_not_nil(chosen);
      assert.equal(0, trees_south_of(chosen));
      const distance = math.sqrt((chosen.x - ORIGIN.x) ** 2 + (chosen.y - ORIGIN.y) ** 2);
      assert.is_true(distance <= constants.squirrel_stash_search_radius + 0.01);
    });
  }

  it("destroys empty untargeted stashes and prunes stale references", () => {
    const [, empty_id] = register_stash_at(0);
    const [stocked, stocked_id] = register_stash_at(4);
    stocked.get_inventory(defines.inventory.chest)!.insert({ name: constants.names.nut, count: 3 });

    const destroyed = stash.cleanup_empty_stashes(surface().index);

    assert.equal(1, destroyed);
    assert.is_nil(stored_stash(empty_id));
    assert.is_not_nil(stored_stash(stocked_id));
  });

  it("forgets a stash that is gone without counting it as destroyed", () => {
    const [entity, stash_id] = register_stash_at(0);
    entity.destroy();

    assert.equal(0, stash.cleanup_empty_stashes(surface().index));
    assert.is_nil(stored_stash(stash_id));
  });

  describe("with a second surface", () => {
    let other_surface: LuaSurface;

    before_each(() => {
      other_surface = create_second_surface({ x: 0, y: 0 });
    });

    function register_stash_there(): LuaEntity {
      const entity = other_surface.create_entity({
        name: constants.names.stash,
        position: { x: 0, y: 0 },
        force: "neutral",
      });
      assert.is_not_nil(entity);
      stash.register_stash(entity, REGION_X, REGION_Y);
      return entity!;
    }

    it("cleans up only the given surface", () => {
      const [here] = register_stash_at(0);
      const there = register_stash_there();

      assert.equal(1, stash.cleanup_empty_stashes(other_surface.index));
      assert.is_true(here.valid);
      assert.is_false(there.valid);

      const there_again = register_stash_there();
      assert.equal(1, stash.cleanup_empty_stashes(surface().index));
      assert.is_false(here.valid);
      assert.is_true(there_again.valid);
    });
  });

  it("keeps forest stashes intact after heavy direct damage", () => {
    const entity = new_stash_entity();

    entity.damage(10000, game.forces["player"]!);
    assert.is_true(entity.valid);
  });
});
