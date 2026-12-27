-- Behavioral tests for scripts/living_trees.lua against real tree entities.

local constants = require("scripts.constants")
local living_trees = require("scripts.living_trees")
local scene = require("tests.scene")

local ORIGIN = {x = 2700, y = 2700}
local AREA = {
  left_top = {x = ORIGIN.x - 16, y = ORIGIN.y - 16},
  right_bottom = {x = ORIGIN.x + 16, y = ORIGIN.y + 16}
}

local surface = scene.surface

local function player()
  return game.players[1]
end

---@param name string
---@param column integer
---@return LuaEntity
local function place(name, column)
  local entity = surface().create_entity({
    name = name,
    position = {x = ORIGIN.x - 12 + (column * 3), y = ORIGIN.y},
    force = "neutral"
  })
  assert.is_not_nil(entity)
  ---@cast entity -?
  return entity
end

describe("living trees", function()
  before_each(function()
    scene.set_up(ORIGIN)
  end)

  after_each(scene.tear_down)

  it("counts vanilla trees, nut trees and picked nut trees as living", function()
    for column, name in ipairs({"tree-01", constants.names.nut_tree, constants.names.nut_tree_harvested}) do
      assert.is_true(living_trees.is_living(place(name, column)))
    end

    assert.equal(3, living_trees.count(surface(), AREA))
  end)

  it("does not count saplings, dead trunks or other entities as living", function()
    local names = {
      constants.names.nut_sapling,
      "dry-tree",
      "dead-tree-desert",
      "dead-grey-trunk",
      "dead-dry-hairy-tree",
      "wooden-chest"
    }
    for column, name in ipairs(names) do
      assert.is_false(living_trees.is_living(place(name, column)))
    end

    assert.equal(0, living_trees.count(surface(), AREA))
  end)

  it("counts each nut tree once and adds saplings to the forest mass", function()
    assert.equal(14, living_trees.forest_mass({tree_count = 12, nut_tree_count = 5, sapling_count = 2}))
  end)

  it("keeps dead wood out of the canopy score", function()
    local before = remote.call(
      constants.mod_name,
      "force_recompute_at_position",
      surface().index,
      ORIGIN.x,
      ORIGIN.y
    )

    for index, dead_name in ipairs(constants.dead_tree_entity_names) do
      surface().create_entity({
        name = dead_name,
        position = {x = ORIGIN.x + (index * 3), y = ORIGIN.y},
        force = "neutral"
      })
    end

    local after = remote.call(
      constants.mod_name,
      "force_recompute_at_position",
      surface().index,
      ORIGIN.x,
      ORIGIN.y
    )

    -- a dead trunk is not somewhere a squirrel can live, so it is not cover
    assert.equal(before.tree_count, after.tree_count)
    assert.equal(before.canopy_score, after.canopy_score)
    assert.equal(before.forest_health, after.forest_health)
  end)

  describe("when the engineer mines them", function()
    local old_position ---@type MapPosition

    before_each(function()
      old_position = player().physical_position
      player().get_main_inventory().clear()
    end)

    after_each(function()
      player().get_main_inventory().clear()
      player().teleport(old_position, surface())
    end)

    it("treats clearing dead wood as free while felling a living tree still costs standing", function()
      ---@param entity_name string
      ---@param position MapPosition
      ---@return RegionReport
      local function mine_at(entity_name, position)
        local entity = surface().create_entity({
          name = entity_name,
          position = position,
          force = "neutral"
        })

        assert.is_not_nil(entity)
        ---@cast entity -?

        player().teleport({x = position.x + 1, y = position.y --[[@as number]]}, surface())
        assert.is_true(player().mine_entity(entity, true))

        return remote.call(
          constants.mod_name,
          "force_recompute_at_position",
          surface().index,
          position.x,
          position.y
        ) --[[@as RegionReport]]
      end

      for _, dead_name in ipairs(constants.dead_tree_entity_names) do
        local after = mine_at(dead_name, ORIGIN)

        assert.equal(0, after.recent_tree_loss)
        assert.equal(0, after.recent_tree_loss_penalty)
      end

      -- contrast: the same action on a living tree is deforestation
      local living = mine_at("tree-01", {x = ORIGIN.x + 8, y = ORIGIN.y})

      assert.is_true(living.recent_tree_loss > 0)
      assert.is_true(living.recent_tree_loss_penalty > 0)
    end)
  end)
end)
