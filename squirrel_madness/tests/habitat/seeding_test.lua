-- Behavioral tests for scripts/habitat/seeding.lua: which trees of real forests
-- become nut trees and how many, the places of the starting grove, the
-- unsupported-surface guard, and the seeded-chunk dedupe key bookkeeping.

local habitat = require("scripts.habitat.module")
local seeding = require("scripts.habitat.seeding")
local constants = require("scripts.constants")
local regions = require("scripts.regions.module")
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

---@param area Area
---@return LuaEntity[]
local function nut_trees_in(area)
  return surface().find_entities_filtered({area = area, name = constants.names.nut_tree})
end

-- Plants one regular tree at each offset, in the order of the list.
---@param origin MapPosition.struct
---@param offsets [number, number][]
---@return LuaEntity[]
local function plant_trees(origin, offsets)
  local trees = {}
  for index, offset in ipairs(offsets) do
    trees[index] = scene.spawn_forest(1, {x = origin.x + offset[1], y = origin.y + offset[2]})[1]
  end
  return trees
end

-- The numbers of the trees that are gone, because seeding replaced them.
---@param trees LuaEntity[]
---@return integer[]
local function replaced(trees)
  local numbers = {}
  for number, tree in ipairs(trees) do
    if not tree.valid then
      numbers[#numbers + 1] = number
    end
  end
  return numbers
end

-- The report that other modules get, recomputed only when the region was marked as changed.
---@param position MapPosition
---@return number
local function reported_nut_trees(position)
  return regions.get_region_report_at_position(surface(), position, {fresh = true}).nut_tree_count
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
    assert.equal(0, surface().count_entities_filtered({
      area = CHUNK_AREA,
      name = constants.names.nut_tree
    }))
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

  it("seeds only the chunk itself when the caller gives no area", function()
    scene.spawn_forest(18, CHUNK_FOREST_ORIGIN)
    local neighbours = scene.spawn_forest(30, {x = CHUNK_FOREST_ORIGIN.x, y = CHUNK_AREA.left_top.y - 24})

    assert.equal(1, seeding.seed_chunk(surface(), CHUNK_POSITION))
    assert.equal(1, #nut_trees_in(CHUNK_AREA))
    assert.same({}, replaced(neighbours))
  end)

  it("does not remember chunks of an unsupported surface", function()
    local fake_surface = ({valid = true, name = "elsewhere", index = 999}) --[[@as LuaSurface]]

    assert.equal(0, seeding.seed_chunk(fake_surface, CHUNK_POSITION, CHUNK_AREA))
    assert.is_nil(storage.seeded_chunks[fake_surface.index])
  end)

  it("spreads the nut trees over the forest", function()
    local row = plant_trees(ORIGIN, {{0, 0}, {3, 0}, {6, 0}, {9, 0}, {12, 0}, {15, 0}, {18, 0}, {21, 0}})

    assert.equal(2, seeding.seed_nut_trees_in_area(surface(), area_around(ORIGIN, 32), 2))

    -- Two regular trees remain before, between, and after the nut trees.
    assert.same({3, 6}, replaced(row))
  end)

  it("chooses the same trees no matter in which order they appeared", function()
    -- Numbered from north to south, and from west to east in a row. The columns are not straight.
    local offsets = {
      {4, 0}, {12, 0}, {20, 0},
      {0, 4}, {8, 4}, {16, 4},
      {6, 8}, {14, 8}, {22, 8},
      {2, 12}, {10, 12}, {18, 12}
    }
    for _, planting_order in ipairs({
      {1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12},
      {12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1},
      {7, 2, 11, 4, 9, 1, 12, 6, 3, 10, 5, 8}
    }) do
      local trees = {}
      for _, number in ipairs(planting_order) do
        trees[number] = plant_trees(ORIGIN, {offsets[number]})[1]
      end

      seeding.seed_nut_trees_in_area(surface(), area_around(ORIGIN, 32), 2)

      assert.same({4, 8}, replaced(trees))
      for _, tree in ipairs(surface().find_entities_filtered({area = area_around(ORIGIN, 32), type = "tree"})) do
        tree.destroy()
      end
    end
  end)

  it("does not choose full or picked nut trees again", function()
    local nut_trees = {}
    for index, name in ipairs({constants.names.nut_tree, constants.names.nut_tree_harvested}) do
      nut_trees[index] = scene.track_entity(surface().create_entity({
        name = name,
        position = {x = ORIGIN.x + (index * 4), y = ORIGIN.y}
      }))
    end
    local regular = plant_trees(ORIGIN, {{12, 0}})

    assert.equal(1, seeding.seed_nut_trees_in_area(surface(), area_around(ORIGIN, 32), 3))

    assert.same({1}, replaced(regular))
    assert.same({}, replaced(nut_trees))
  end)

  it("gives larger forests more nut trees, up to the limit", function()
    local minimum = constants.nut_tree_seed_min_regular_trees
    local per_nut_tree = constants.nut_trees_per_chunk_divisor
    local limit = constants.max_nut_trees_per_chunk
    local place = area_around(ORIGIN, 64)

    for _, case in ipairs({
      {trees = minimum - 1, nut_trees = 0},
      {trees = minimum, nut_trees = 1},
      {trees = 2 * per_nut_tree - 1, nut_trees = 1},
      {trees = 2 * per_nut_tree, nut_trees = 2},
      {trees = (limit + 1) * per_nut_tree, nut_trees = limit}
    }) do
      scene.spawn_forest(case.trees, {x = ORIGIN.x - 32, y = ORIGIN.y - 32})

      local message = case.trees .. " trees"
      assert.equal(case.nut_trees, seeding.seed_nut_trees_in_area(surface(), place), message)
      assert.equal(case.nut_trees, #nut_trees_in(place), message)

      for _, tree in ipairs(surface().find_entities_filtered({area = place, type = "tree"})) do
        tree.destroy()
      end
    end
  end)

  it("updates the region of a new nut tree", function()
    scene.spawn_forest(1, ORIGIN)
    assert.equal(0, reported_nut_trees(ORIGIN))

    seeding.seed_nut_trees_in_area(surface(), area_around(ORIGIN, 8), 1)

    assert.equal(1, reported_nut_trees(ORIGIN))
  end)
end)

describe("habitat.seeding of the starting grove", function()
  -- Not the origin of the map, so that the grove must follow the start position.
  local spawn = {x = 1500, y = 1200}
  local grove_area = area_around(spawn, constants.starting_grove_radius)
  local saved_spawn_position ---@type MapPosition

  before_each(function()
    local force = game.forces["player"]
    saved_spawn_position = force.get_spawn_position(surface())
    force.set_spawn_position(spawn, surface())

    -- One place is smaller than the grove, four places cover it. The fifth lays grass in the middle.
    local offset = constants.starting_grove_radius / 2
    scene.set_up(
      spawn,
      {x = spawn.x - offset, y = spawn.y - offset},
      {x = spawn.x + offset, y = spawn.y - offset},
      {x = spawn.x - offset, y = spawn.y + offset},
      {x = spawn.x + offset, y = spawn.y + offset}
    )
  end)

  after_each(function()
    scene.tear_down()
    game.forces["player"].set_spawn_position(saved_spawn_position, surface())
  end)

  ---@param offset_x number
  local function place_nut_tree(offset_x)
    assert.is_not_nil(surface().create_entity({
      name = constants.names.nut_tree,
      position = {x = spawn.x + offset_x, y = spawn.y}
    }))
  end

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

  it("does nothing on an unsupported surface", function()
    local fake_surface = ({valid = true, name = "elsewhere"}) --[[@as LuaSurface]]
    assert.equal(0, seeding.ensure_starting_grove(fake_surface))
  end)

  it("counts the nut trees that are already there and takes the others from the forest", function()
    place_nut_tree(-20)
    place_nut_tree(20)
    local forest = scene.spawn_forest(4 * constants.starting_grove_target, {x = spawn.x, y = spawn.y - 80})

    local created = seeding.ensure_starting_grove(surface())

    assert.equal(constants.starting_grove_target - 2, created)
    assert.equal(created, #replaced(forest))
    assert.equal(constants.starting_grove_target, #nut_trees_in(grove_area))
  end)

  it("plants the missing nut trees when the forest is too small", function()
    place_nut_tree(-20)
    local forest = scene.spawn_forest(2, {x = spawn.x, y = spawn.y - 80})

    assert.equal(constants.starting_grove_target - 1, seeding.ensure_starting_grove(surface()))

    assert.same({1, 2}, replaced(forest))
    assert.equal(constants.starting_grove_target, #nut_trees_in(grove_area))
  end)

  it("leaves trees outside of the grove alone", function()
    local outside = constants.starting_grove_radius + 4
    local trees = plant_trees(spawn, {{-outside, 0}, {outside, 0}, {0, -outside}, {0, outside}})

    seeding.ensure_starting_grove(surface())

    assert.same({}, replaced(trees))
    assert.equal(constants.starting_grove_target, #nut_trees_in(grove_area))
  end)

  it("plants the grove around the start position when there is no forest", function()
    -- Each region of the grove has a report from before the trees.
    local first = regions.position_to_region_coord(grove_area.left_top)
    local last = regions.position_to_region_coord(grove_area.right_bottom)
    for region_x = first.x, last.x do
      for region_y = first.y, last.y do
        assert.equal(0, reported_nut_trees(regions.region_area(region_x, region_y).left_top))
      end
    end

    seeding.ensure_starting_grove(surface())

    local nearest = math.huge ---@type number
    local farthest = 0 ---@type number
    local on_different_sides = false
    local nut_trees = nut_trees_in(grove_area)
    for _, tree in ipairs(nut_trees) do
      assert.is_true(reported_nut_trees(tree.position) > 0, "the region knows its new nut tree")
      local x, y = tree.position.x - spawn.x, tree.position.y - spawn.y
      local distance = math.sqrt(x * x + y * y)
      nearest = math.min(nearest, distance)
      farthest = math.max(farthest, distance)
      for _, other in ipairs(nut_trees) do
        -- Negative when the start position sees the two trees more than a quarter turn apart.
        if x * (other.position.x - spawn.x) + y * (other.position.y - spawn.y) < 0 then
          on_different_sides = true
        end
      end
    end

    assert.equal(constants.starting_grove_target, #nut_trees)
    assert.is_true(nearest >= 20, "the start position stays free, nearest tree at " .. nearest)
    assert.is_true(farthest - nearest >= 10, "the trees do not stand on one circle")
    assert.is_true(on_different_sides, "the trees do not stand on one side only")
  end)
end)
