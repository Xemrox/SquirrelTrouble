-- Behavioral tests for scripts/habitat/seeding.lua, targeting the guard and
-- once-only edges. Milestone 2 covers the spread-selection counts and starting
-- grove against real forests; here we pin the unsupported-surface guard, the
-- empty-candidate fast path, and the seeded-chunk dedupe key bookkeeping.

local seeding = require("scripts.habitat.seeding")
local constants = require("scripts.constants")
local scene = require("tests.scene")

local surface = scene.surface
local ORIGIN = {x = 1500, y = 1500}

---@param center MapPosition
---@param radius number
---@return Area
local function area_around(center, radius)
  return {
    left_top = {x = center.x - radius, y = center.y - radius},
    right_bottom = {x = center.x + radius, y = center.y + radius}
  }
end

describe("habitat.seeding submodule", function()
  before_each(function()
    scene.set_up(ORIGIN)
  end)

  after_each(scene.tear_down)

  it("refuses to seed on an unsupported surface", function()
    local fake_surface = ({valid = true, name = "elsewhere"}) --[[@as LuaSurface]]
    assert.equal(0, seeding.seed_nut_trees_in_area(fake_surface, area_around(ORIGIN, 24), 3, true))
  end)

  it("returns zero when the area holds no convertible trees", function()
    local empty_area = area_around({x = ORIGIN.x + 200, y = ORIGIN.y + 200}, 16)
    assert.equal(0, seeding.seed_nut_trees_in_area(surface(), empty_area, 3, true))
  end)

  it("converts an explicit count of regular trees into nut trees", function()
    scene.spawn_forest(6, ORIGIN)
    local seeded = seeding.seed_nut_trees_in_area(surface(), area_around(ORIGIN, 32), 2, true)

    assert.equal(2, seeded)
    assert.equal(2, surface().count_entities_filtered({
      area = area_around(ORIGIN, 32),
      name = constants.names.nut_tree
    }))
  end)

  it("does not turn dead trunks into nut trees", function()
    local area = area_around(ORIGIN, 32)
    local trunks = {}
    for column, name in ipairs(constants.dead_tree_entity_names) do
      local trunk = surface().create_entity({
        name = name,
        position = {x = ORIGIN.x + (column * 4), y = ORIGIN.y}
      })
      assert.is_not_nil(trunk)
      trunks[#trunks + 1] = trunk
    end

    assert.equal(0, seeding.seed_nut_trees_in_area(surface(), area, 2, true))
    for _, trunk in ipairs(trunks) do
      assert.is_true(trunk.valid)
    end
  end)

  it("marks a chunk seeded even when sparse forest yields no nut trees", function()
    local chunk_position = {x = 47, y = 47}
    local area = {
      left_top = {x = chunk_position.x * constants.chunk_size, y = chunk_position.y * constants.chunk_size},
      right_bottom = {
        x = (chunk_position.x + 1) * constants.chunk_size,
        y = (chunk_position.y + 1) * constants.chunk_size
      }
    }
    -- below nut_tree_seed_min_regular_trees and not allow_sparse_patch
    scene.spawn_forest(4, {x = area.left_top.x + 2, y = area.left_top.y + 2})

    local seeded = seeding.seed_chunk(surface(), chunk_position, area)

    assert.equal(0, seeded)
    -- the chunk is still flagged so it is not retried
    assert.is_true(storage.seeded_chunks[surface().index]["47,47"])
  end)
end)
