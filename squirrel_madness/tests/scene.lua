-- Prepares places for a test and cleans up after it. A place is an area of grass around a position
-- that the test chooses, with no entities within CLEAR_RADIUS and no pollution.
-- set_up and tear_down also reset the storage of the mod. For tests with two surfaces, create_second_surface
-- adds one.

local region_math = require("scripts.regions.math")
local region_store = require("scripts.regions.store")
local regions = require("scripts.regions.module")
local storage_lib = require("scripts.storage")

local M = {}

local TREE_NAME = "tree-01"
local GRASS_RADIUS = 32
-- Larger than the grass, because squirrels walk away and natural trees near the place count as forest.
local CLEAR_RADIUS = 64
-- FactorioTest keeps the state of the running tests in our storage.
local FACTORIO_TEST_KEY = "__factorio_test"

local places = {} ---@type MapPosition.struct[]
local tracked_entities = {} ---@type LuaEntity[]
local second_surface ---@type LuaSurface?

---@return LuaSurface
function M.surface()
  return game.surfaces["nauvis"]
end

---@param position MapPosition
---@param chunk_radius integer
local function generate_chunks(position, chunk_radius)
  M.surface().request_to_generate_chunks(position, chunk_radius)
  M.surface().force_generate_chunk_requests()
end

---@param position MapPosition.struct
---@param radius number
---@return BoundingBox
local function area_around(position, radius)
  return {{position.x - radius, position.y - radius}, {position.x + radius, position.y + radius}}
end

-- Changes only the other tiles, because most set-ups find the grass of an earlier test.
---@param place MapPosition.struct
local function lay_grass(place)
  local tiles = {}
  for _, tile in ipairs(M.surface().find_tiles_filtered({
    area = area_around(place, GRASS_RADIUS),
    name = "grass-1",
    invert = true
  })) do
    tiles[#tiles + 1] = {name = "grass-1", position = tile.position}
  end
  M.surface().set_tiles(tiles, true)
end

-- Leaves the places without entities, pollution, and storage from before.
local function clear()
  for _, place in ipairs(places) do
    for _, entity in ipairs(M.surface().find_entities_filtered({area = area_around(place, CLEAR_RADIUS)})) do
      if entity.valid and entity.type ~= "character" then
        entity.destroy()
      end
    end
  end
  M.surface().clear_pollution()

  for key in pairs(storage) do
    if key ~= FACTORIO_TEST_KEY then
      storage[key] = nil
    end
  end
  storage_lib.ensure()
end

---@param ... MapPosition.struct
function M.set_up(...)
  places = {...}
  tracked_entities = {}
  for _, place in ipairs(places) do
    generate_chunks(place, 2)
    lay_grass(place)
  end
  clear()
end

function M.tear_down()
  for _, entity in ipairs(tracked_entities) do
    if entity.valid then
      entity.destroy()
    end
  end
  if second_surface then
    game.delete_surface(second_surface)
    second_surface = nil
  end
  clear()
end

-- Creates a surface that tear_down deletes. Its index is higher than the index of the surface of the scene.
---@param position MapPosition? generates the chunks around this position
---@return LuaSurface
function M.create_second_surface(position)
  assert(not second_surface, "the test has a second surface already")
  second_surface = game.create_surface("second-test-surface-" .. game.tick)
  if position then
    second_surface.request_to_generate_chunks(position, 1)
    second_surface.force_generate_chunk_requests()
  end
  return second_surface
end

-- Lets tear_down remove an entity that can be outside of the places, and returns it.
---@param entity LuaEntity?
---@return LuaEntity?
function M.track_entity(entity)
  if entity then
    tracked_entities[#tracked_entities + 1] = entity
  end

  return entity
end

---@param position MapPosition
---@return LuaEntity?
local function plant_tree(position)
  return M.track_entity(M.surface().create_entity({name = TREE_NAME, position = position}))
end

-- Plants rows of six trees, from the origin to the east and south.
---@param count integer
---@param origin MapPosition.struct
---@return LuaEntity[]
function M.spawn_forest(count, origin)
  local trees = {}

  for index = 1, count do
    local x = origin.x + (((index - 1) % 6) * 4)
    local y = origin.y + (math.floor((index - 1) / 6) * 4)
    trees[#trees + 1] = plant_tree({x = x, y = y})
  end

  return trees
end

-- The region can be outside of the places.
---@param region_x integer
---@param region_y integer
---@param spacing number
---@return LuaEntity[]
function M.fill_region_with_forest(region_x, region_y, spacing)
  local area = regions.region_area(region_x, region_y)
  local trees = {}

  generate_chunks({
    x = (area.left_top.x + area.right_bottom.x) / 2,
    y = (area.left_top.y + area.right_bottom.y) / 2
  }, 1)
  for x = area.left_top.x + 4, area.right_bottom.x - 4, spacing do
    for y = area.left_top.y + 4, area.right_bottom.y - 4, spacing do
      trees[#trees + 1] = plant_tree({x = x, y = y})
    end
  end

  return trees
end

-- Sets the values of a region, so that a test of a decision needs no trees. Every value that is not named
-- gets its default. The region counts as just calculated, so the mod uses the values as they are for
-- constants.region_update_interval ticks, or until something changes the region.
---@param region_x integer
---@param region_y integer
---@param values Partial<Region>
function M.set_region_values(region_x, region_y, values)
  local surface_index = M.surface().index
  local region = region_store.default_region(surface_index, region_x, region_y)
  for name, value in pairs(values --[[@as table<string, any>]]) do
    assert(region[name] ~= nil, "a region has no value " .. name)
    region[name] = value
  end
  region.dirty = false
  region.last_updated_tick = game.tick
  region_store.get_surface_regions(surface_index)[region_math.region_key(region_x, region_y)] = region
end

return M
