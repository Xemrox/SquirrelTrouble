-- Tests of the entity definitions.

local constants = require("scripts.constants")
local feeders = require("scripts.feeders.module")
local scene = require("tests.scene")

local surface = scene.surface
local ORIGIN = {x = 300, y = 300}

---@param box BoundingBox
---@return number
local function box_width(box)
  ---@cast box BoundingBox.struct
  return box.right_bottom.x - box.left_top.x
end

---@param box BoundingBox
---@return number
local function box_height(box)
  ---@cast box BoundingBox.struct
  return box.right_bottom.y - box.left_top.y
end

describe("entity prototypes", function()
  it("gives squirrels a readable clickable footprint", function()
    local moving = prototypes.entity[constants.names.squirrel]
    local sitting = prototypes.entity[constants.names.squirrel_sitting]

    assert.is_not_nil(moving)
    assert.is_not_nil(sitting)
    assert.is_true(moving.selectable_in_game)
    assert.equal(moving.selection_box.left_top.x, sitting.selection_box.left_top.x)
    assert.equal(moving.selection_box.right_bottom.x, sitting.selection_box.right_bottom.x)
    assert.is_true((moving.selection_box.right_bottom.x - moving.selection_box.left_top.x) >= 1.4)
    assert.is_true((moving.collision_box.right_bottom.x - moving.collision_box.left_top.x) > 0)
    assert.is_true((moving.collision_box.right_bottom.x - moving.collision_box.left_top.x) < (moving.selection_box.right_bottom.x - moving.selection_box.left_top.x))
    assert.equal(moving.selection_box.left_top.x, -moving.selection_box.right_bottom.x)
  end)

  it("makes mature nut trees visibly larger than their vanilla source footprint", function()
    local nut_tree = prototypes.entity[constants.names.nut_tree]
    local source_tree = prototypes.entity["tree-05"]

    assert.is_not_nil(nut_tree)
    assert.is_not_nil(source_tree)
    assert.is_true(box_width(nut_tree.selection_box) > box_width(source_tree.selection_box))
    assert.is_true(box_height(nut_tree.selection_box) > box_height(source_tree.selection_box))
    assert.is_true(box_width(nut_tree.collision_box) > box_width(source_tree.collision_box))
    assert.is_true(box_height(nut_tree.collision_box) > box_height(source_tree.collision_box))
  end)

  it("sorts the nut tree stump with tree remnants without reordering the squirrel corpse", function()
    local stump = prototypes.entity["nut-tree-stump"]
    local corpse = prototypes.entity[constants.names.squirrel_corpse]

    assert.is_not_nil(stump)
    assert.is_not_nil(corpse)
    assert.equal("d[remnants]-a[tree]-z[nut-tree-stump]", stump.order)
    assert.not_equal(stump.order, corpse.order)
  end)

  it("keeps both squirrel variants registered for movement and belt sitting", function()
    local moving = prototypes.entity[constants.names.squirrel]
    local sitting = prototypes.entity[constants.names.squirrel_sitting]

    assert.is_not_nil(moving)
    assert.is_not_nil(sitting)
    assert.equal(moving.type, sitting.type)
    assert.equal(moving.collision_box.left_top.x, sitting.collision_box.left_top.x)
    assert.equal(moving.collision_box.right_bottom.x, sitting.collision_box.right_bottom.x)
    assert.equal(moving.selection_box.left_top.y, sitting.selection_box.left_top.y)
    assert.equal(moving.selection_box.right_bottom.y, sitting.selection_box.right_bottom.y)
  end)

  it("advertises the feeder protection radius on every feeder variant", function()
    for _, feeder_name in ipairs(constants.feeder_entity_names) do
      local prototype = prototypes.entity[feeder_name]

      assert.is_not_nil(prototype)

      local spec = prototype.radius_visualisation_specification

      -- proves the engine stored the specification rather than silently dropping it
      assert.is_not_nil(spec)
      assert.equal(feeders.protection_radius(feeder_name), spec.distance)
      assert.is_true(spec.draw_in_cursor)
      assert.is_true(spec.draw_on_selection)
    end
  end)

  it("keeps feeders useless as general purpose storage", function()
    local wooden = prototypes.entity[constants.names.feeder]
    local steel = prototypes.entity[constants.names.steel_feeder]
    local steel_chest = prototypes.entity["steel-chest"]

    assert.is_not_nil(wooden)
    assert.is_not_nil(steel)
    assert.is_not_nil(steel_chest)

    local wooden_slots = wooden.get_inventory_size(defines.inventory.chest)
    local steel_slots = steel.get_inventory_size(defines.inventory.chest)
    local chest_slots = steel_chest.get_inventory_size(defines.inventory.chest)

    assert.is_true(steel_slots > wooden_slots)
    assert.is_true(steel_slots <= 4)
    assert.is_true(chest_slots >= steel_slots * 8)
  end)

  it("lets the player repair every feeder variant", function()
    for _, feeder_name in ipairs(constants.feeder_entity_names) do
      assert.is_false(prototypes.entity[feeder_name].has_flag("not-repairable"))
    end
  end)

  it("disables vanilla chest item overlays on feeder variants", function()
    for _, name in ipairs({
      constants.names.feeder,
      constants.names.feeder_empty,
      constants.names.steel_feeder,
      constants.names.steel_feeder_empty
    }) do
      local spec = prototypes.entity[name].icon_draw_specification
      assert.is_not_nil(spec)
      assert.equal(0, spec.scale)
      assert.equal(0, spec.scale_for_many)
    end
  end)

  it("disables vanilla chest item overlays on forest stashes", function()
    local stash = prototypes.entity[constants.names.stash]
    local spec = stash.icon_draw_specification

    assert.is_not_nil(stash)
    assert.is_not_nil(spec)
    assert.equal(0, spec.scale)
    assert.equal(0, spec.scale_for_many)
  end)

  it("defangs the inherited biter attack on squirrels", function()
    local squirrel = prototypes.entity[constants.names.squirrel]

    assert.is_not_nil(squirrel)
    assert.is_not_nil(squirrel.attack_parameters)
    assert.is_true(squirrel.attack_parameters.range > 0)
    assert.is_true(squirrel.attack_parameters.range < 0.02)
    assert.is_nil(squirrel.attack_parameters.sound)
    assert.is_not_nil(squirrel.collision_mask)
    assert.is_not_nil(squirrel.collision_mask.layers)
    assert.is_not_nil(next(squirrel.collision_mask.layers))
  end)
end)

-- These tests read the values from an entity that stands on a surface.
describe("placed entity prototypes", function()
  before_each(function()
    scene.set_up(ORIGIN)
  end)
  after_each(scene.tear_down)

  it("keeps feeder variants sturdier than their chest bases", function()
    local wooden_chest = surface().create_entity({
      name = "wooden-chest",
      position = ORIGIN,
      force = "player"
    })
    local wooden_feeder = surface().create_entity({
      name = constants.names.feeder_empty,
      position = {x = ORIGIN.x + 2, y = ORIGIN.y},
      force = "player"
    })
    local steel_chest = surface().create_entity({
      name = "steel-chest",
      position = {x = ORIGIN.x + 4, y = ORIGIN.y},
      force = "player"
    })
    local steel_feeder = surface().create_entity({
      name = constants.names.steel_feeder_empty,
      position = {x = ORIGIN.x + 6, y = ORIGIN.y},
      force = "player"
    })

    assert.is_true(wooden_feeder.health > wooden_chest.health)
    assert.is_true(steel_feeder.health > steel_chest.health)
  end)

  it("places the survey station as a radar instead of a container", function()
    local entity = surface().create_entity({
      name = constants.names.survey_station,
      position = ORIGIN,
      force = "player"
    })

    assert.is_not_nil(entity)
    assert.equal("radar", entity.type)
    assert.is_nil(entity.get_inventory(defines.inventory.chest))
    assert.is_nil(entity.get_module_inventory())
  end)
end)
