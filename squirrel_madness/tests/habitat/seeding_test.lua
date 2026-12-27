-- Behavioral tests for scripts/habitat/seeding.lua: the number of nut trees in
-- real forests and in the starting grove, the unsupported-surface guard, the
-- empty-candidate fast path, and the seeded-chunk dedupe key bookkeeping.

local habitat = require("scripts.habitat.module")
local seeding = require("scripts.habitat.seeding")
local constants = require("scripts.constants")
local scene = require("tests.scene")

local surface = scene.surface
local ORIGIN = {x = 1500, y = 1500}
-- A chunk inside of the place around ORIGIN.
local CHUNK_POSITION = {x = 47, y = 47}
local CHUNK_AREA = {
  left_top = {x = CHUNK_POSITION.x * constants.chunk_size, y = CHUNK_POSITION.y * constants.chunk_size},
  right_bottom = {
    x = (CHUNK_POSITION.x + 1) * constants.chunk_size,
    y = (CHUNK_POSITION.y + 1) * constants.chunk_size
  }
}
local CHUNK_FOREST_ORIGIN = {x = CHUNK_AREA.left_top.x + 2, y = CHUNK_AREA.left_top.y + 2}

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
    -- below nut_tree_seed_min_regular_trees and not allow_sparse_patch
    scene.spawn_forest(4, CHUNK_FOREST_ORIGIN)

    local seeded = seeding.seed_chunk(surface(), CHUNK_POSITION, CHUNK_AREA)

    assert.equal(0, seeded)
    -- the chunk is still flagged so it is not retried
    assert.is_true(storage.seeded_chunks[surface().index]["47,47"])
  end)

  it("seeds natural nut trees into dense forest areas", function()
    scene.spawn_forest(24, ORIGIN)
    local area = area_around(ORIGIN, 32)

    local seeded = remote.call(
      constants.mod_name,
      "seed_nut_trees_in_area",
      surface().index,
      area.left_top.x,
      area.left_top.y,
      area.right_bottom.x,
      area.right_bottom.y,
      2
    )
    local report = remote.call(
      constants.mod_name,
      "force_recompute_at_position",
      surface().index,
      ORIGIN.x,
      ORIGIN.y
    )

    assert.equal(2, seeded)
    assert.equal(2, report.nut_tree_count)
    assert.is_true(report.forest_health > 0)
  end)

  it("clamps explicit seeding to the available candidate trees", function()
    scene.spawn_forest(2, ORIGIN)

    local seeded = habitat.seed_nut_trees_in_area(
      surface(),
      area_around(ORIGIN, 24),
      5,
      true
    )
    local nut_trees = surface().count_entities_filtered({
      area = area_around(ORIGIN, 24),
      name = constants.names.nut_tree
    })

    assert.equal(2, seeded)
    assert.equal(2, nut_trees)
  end)

  it("refuses automatic chunk seeding in sparse forest", function()
    scene.spawn_forest(5, CHUNK_FOREST_ORIGIN)

    local seeded = habitat.seed_chunk(surface(), CHUNK_POSITION, CHUNK_AREA)

    assert.equal(0, seeded)
    assert.equal(0, surface().count_entities_filtered({
      area = CHUNK_AREA,
      name = constants.names.nut_tree
    }))
    assert.is_true(storage.seeded_chunks[surface().index]["47,47"])
  end)

  it("seeds each chunk only once", function()
    scene.spawn_forest(18, CHUNK_FOREST_ORIGIN)

    local first = habitat.seed_chunk(surface(), CHUNK_POSITION, CHUNK_AREA)
    local second = habitat.seed_chunk(surface(), CHUNK_POSITION, CHUNK_AREA)

    assert.equal(1, first)
    assert.equal(0, second)
    assert.equal(1, surface().count_entities_filtered({
      area = CHUNK_AREA,
      name = constants.names.nut_tree
    }))
  end)
end)

describe("habitat.seeding of the starting grove", function()
  local grove_area ---@type Area

  before_each(function()
    local spawn = game.forces["player"].get_spawn_position(surface()) --[[@as MapPosition.struct]]
    grove_area = area_around(spawn, constants.starting_grove_radius)

    -- One place is smaller than the grove, four places cover it.
    local offset = constants.starting_grove_radius / 2
    scene.set_up(
      {x = spawn.x - offset, y = spawn.y - offset},
      {x = spawn.x + offset, y = spawn.y - offset},
      {x = spawn.x - offset, y = spawn.y + offset},
      {x = spawn.x + offset, y = spawn.y + offset}
    )
  end)

  after_each(scene.tear_down)

  it("guarantees a starting grove once and does not duplicate it later", function()
    local first = remote.call(constants.mod_name, "ensure_starting_grove", surface().index)
    local after_first = surface().count_entities_filtered({
      area = grove_area,
      name = constants.names.nut_tree
    })
    local second = remote.call(constants.mod_name, "ensure_starting_grove", surface().index)
    local after_second = surface().count_entities_filtered({
      area = grove_area,
      name = constants.names.nut_tree
    })

    assert.is_true(first > 0)
    assert.is_true(after_first >= constants.starting_grove_target)
    assert.equal(0, second)
    assert.equal(after_first, after_second)
  end)
end)
