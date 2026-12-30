// Tests of the entity definitions.

import type { BoundingBox } from "factorio:runtime";
import * as scene from "tests.scene";
import { feeder_entity_names, names } from "../../scripts/constants";
import * as feeders from "../../scripts/feeders/module";

const surface = scene.surface;
const ORIGIN = { x: 300, y: 300 };

function box_width(box: BoundingBox): number {
  return box.right_bottom.x - box.left_top.x;
}

function box_height(box: BoundingBox): number {
  return box.right_bottom.y - box.left_top.y;
}

describe("entity prototypes", () => {
  it("gives squirrels a readable clickable footprint", () => {
    const moving = prototypes.entity[names.squirrel]!;
    const sitting = prototypes.entity[names.squirrel_sitting]!;

    assert.is_not_nil(moving);
    assert.is_not_nil(sitting);
    assert.is_true(moving.selectable_in_game);
    assert.equal(moving.selection_box.left_top.x, sitting.selection_box.left_top.x);
    assert.equal(moving.selection_box.right_bottom.x, sitting.selection_box.right_bottom.x);
    assert.is_true(moving.selection_box.right_bottom.x - moving.selection_box.left_top.x >= 1.4);
    assert.is_true(moving.collision_box.right_bottom.x - moving.collision_box.left_top.x > 0);
    assert.is_true(
      moving.collision_box.right_bottom.x - moving.collision_box.left_top.x <
        moving.selection_box.right_bottom.x - moving.selection_box.left_top.x,
    );
    assert.equal(moving.selection_box.left_top.x, -moving.selection_box.right_bottom.x);
  });

  it("makes mature nut trees visibly larger than their vanilla source footprint", () => {
    const nut_tree = prototypes.entity[names.nut_tree]!;
    const source_tree = prototypes.entity["tree-05"]!;

    assert.is_not_nil(nut_tree);
    assert.is_not_nil(source_tree);
    assert.is_true(box_width(nut_tree.selection_box) > box_width(source_tree.selection_box));
    assert.is_true(box_height(nut_tree.selection_box) > box_height(source_tree.selection_box));
    assert.is_true(box_width(nut_tree.collision_box) > box_width(source_tree.collision_box));
    assert.is_true(box_height(nut_tree.collision_box) > box_height(source_tree.collision_box));
  });

  it("sorts the nut tree stump with tree remnants without reordering the squirrel corpse", () => {
    const stump = prototypes.entity["nut-tree-stump"]!;
    const corpse = prototypes.entity[names.squirrel_corpse]!;

    assert.is_not_nil(stump);
    assert.is_not_nil(corpse);
    assert.equal("d[remnants]-a[tree]-z[nut-tree-stump]", stump.order);
    assert.not_equal(stump.order, corpse.order);
  });

  it("keeps both squirrel variants registered for movement and belt sitting", () => {
    const moving = prototypes.entity[names.squirrel]!;
    const sitting = prototypes.entity[names.squirrel_sitting]!;

    assert.is_not_nil(moving);
    assert.is_not_nil(sitting);
    assert.equal(moving.type, sitting.type);
    assert.equal(moving.collision_box.left_top.x, sitting.collision_box.left_top.x);
    assert.equal(moving.collision_box.right_bottom.x, sitting.collision_box.right_bottom.x);
    assert.equal(moving.selection_box.left_top.y, sitting.selection_box.left_top.y);
    assert.equal(moving.selection_box.right_bottom.y, sitting.selection_box.right_bottom.y);
  });

  it("advertises the feeder protection radius on every feeder tier", () => {
    for (const feeder_name of feeder_entity_names) {
      const prototype = prototypes.entity[feeder_name]!;

      assert.is_not_nil(prototype);

      const spec = prototype.radius_visualisation_specification!;

      // proves the engine stored the specification rather than silently dropping it
      assert.is_not_nil(spec);
      assert.equal(feeders.protection_radius(feeder_name), spec.distance);
      assert.is_true(spec.draw_in_cursor);
      assert.is_true(spec.draw_on_selection);
    }
  });

  it("keeps feeders useless as general purpose storage", () => {
    const wooden = prototypes.entity[names.feeder]!;
    const steel = prototypes.entity[names.steel_feeder]!;
    const steel_chest = prototypes.entity["steel-chest"]!;

    assert.is_not_nil(wooden);
    assert.is_not_nil(steel);
    assert.is_not_nil(steel_chest);

    const wooden_slots = wooden.get_inventory_size(defines.inventory.chest)!;
    const steel_slots = steel.get_inventory_size(defines.inventory.chest)!;
    const chest_slots = steel_chest.get_inventory_size(defines.inventory.chest)!;

    assert.is_true(steel_slots > wooden_slots);
    assert.is_true(steel_slots <= 4);
    assert.is_true(chest_slots >= steel_slots * 8);
  });

  it("lets the player repair every feeder tier", () => {
    for (const feeder_name of feeder_entity_names) {
      assert.is_false(prototypes.entity[feeder_name]!.has_flag("not-repairable"));
    }
  });

  it("disables vanilla chest item overlays on feeders", () => {
    for (const name of feeder_entity_names) {
      const spec = prototypes.entity[name]!.icon_draw_specification;
      assert.is_not_nil(spec);
      assert.equal(0, spec.scale);
      assert.equal(0, spec.scale_for_many);
    }
  });

  it("disables vanilla chest item overlays on forest stashes", () => {
    const stash = prototypes.entity[names.stash]!;
    const spec = stash.icon_draw_specification;

    assert.is_not_nil(stash);
    assert.is_not_nil(spec);
    assert.equal(0, spec.scale);
    assert.equal(0, spec.scale_for_many);
  });

  it("defangs the inherited biter attack on squirrels", () => {
    const squirrel = prototypes.entity[names.squirrel]!;

    assert.is_not_nil(squirrel);
    assert.is_not_nil(squirrel.attack_parameters);
    assert.is_true(squirrel.attack_parameters!.range > 0);
    assert.is_true(squirrel.attack_parameters!.range < 0.02);
    assert.is_false("sound" in squirrel.attack_parameters!);
    assert.is_not_nil(squirrel.collision_mask);
    assert.is_not_nil(squirrel.collision_mask.layers);
    assert.is_not_nil(next(squirrel.collision_mask.layers)[0]);
  });
});

// These tests read the values from an entity that stands on a surface.
describe("placed entity prototypes", () => {
  before_each(() => {
    scene.set_up(ORIGIN);
  });
  after_each(scene.tear_down);

  it("keeps both feeder tiers sturdier than their chest bases", () => {
    const wooden_chest = surface().create_entity({
      name: "wooden-chest",
      position: ORIGIN,
      force: "player",
    })!;
    const wooden_feeder = surface().create_entity({
      name: names.feeder,
      position: { x: ORIGIN.x + 2, y: ORIGIN.y },
      force: "player",
    })!;
    const steel_chest = surface().create_entity({
      name: "steel-chest",
      position: { x: ORIGIN.x + 4, y: ORIGIN.y },
      force: "player",
    })!;
    const steel_feeder = surface().create_entity({
      name: names.steel_feeder,
      position: { x: ORIGIN.x + 6, y: ORIGIN.y },
      force: "player",
    })!;

    assert.is_true(wooden_feeder.health! > wooden_chest.health!);
    assert.is_true(steel_feeder.health! > steel_chest.health!);
  });

  it("places the survey station as a radar instead of a container", () => {
    const entity = surface().create_entity({
      name: names.survey_station,
      position: ORIGIN,
      force: "player",
    })!;

    assert.is_not_nil(entity);
    assert.equal("radar", entity.type);
    assert.is_nil(entity.get_inventory(defines.inventory.chest));
    assert.is_nil(entity.get_module_inventory());
  });
});
