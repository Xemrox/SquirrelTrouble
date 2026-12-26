-- PROTOTYPE #164: compares the drawn nuts with today's filled feeder, next to neighbours that could cover them.
-- The command /feeder-nuts goes there, and each further call changes between day and night.

local constants = require("scripts.constants")

local M = {}

local SURFACE = "feeder-nut-comparison"
local COMMAND = "feeder-nuts"
local NOON = 0
local MIDNIGHT = 0.5
local COLUMN_WIDTH = 4
local CASE_WIDTH = 18
local CASE_HEIGHT = 8
local CASES_PER_ROW = 3

---@class NutSceneColumn
---@field name string
---@field label string
---@field overlay boolean

---@type NutSceneColumn[]
local COLUMNS = {
  {name = constants.names.feeder_empty, label = "drawn", overlay = true},
  {name = constants.names.feeder, label = "today", overlay = false},
  {name = constants.names.steel_feeder_empty, label = "drawn", overlay = true},
  {name = constants.names.steel_feeder, label = "today", overlay = false}
}

---@alias NutScenePlace fun(name: string, dx: number, dy: number, extra: table?): LuaEntity
---@alias NutSceneFeeder fun(dx: number, dy: number): LuaEntity

---@param inserter LuaEntity
local function freeze_with_item(inserter)
  inserter.held_stack.set_stack({name = "iron-plate", count = 1})
  -- It keeps its arm where it is, and shows no warning about missing power.
  inserter.disabled_by_script = true
end

-- The characters shine at night, so they stand far from the lamp and from the feeders in the dark.
---@type {title: string, build: fun(place: NutScenePlace, feeder: NutSceneFeeder)}[]
M.cases = {
  {title = "lamp", build = function(place, feeder)
    local power = place("electric-energy-interface", 0, 2)
    power.power_production = 1e6
    power.energy = 1e6
    place("small-electric-pole", -1, 0)
    feeder(0, 0)
    place("small-lamp", 1, 0)
  end},
  {title = "alone", build = function(_, feeder)
    feeder(0, 0)
  end},
  {title = "feeders directly north and south", build = function(_, feeder)
    -- From south to north, so that the build order cannot help the sorting.
    feeder(0, 1)
    feeder(0, 0)
    feeder(0, -1)
  end},
  {title = "belts north and south", build = function(place, feeder)
    for _, dy in ipairs({-1, 1}) do
      for dx = -1, 1 do
        local belt = place("transport-belt", dx, dy, {direction = defines.direction.east})
        for line = 1, 2 do
          belt.get_transport_line(line).insert_at(0.5, {name = "copper-plate", count = 1})
        end
      end
    end
    feeder(0, 0)
  end},
  {title = "inserters north and south, hands on the feeder", build = function(place, feeder)
    feeder(0, 0)
    freeze_with_item(place("inserter", 0, -1, {direction = defines.direction.south}))
    freeze_with_item(place("inserter", 0, 1, {direction = defines.direction.north}))
  end},
  {title = "long arm across, from the south", build = function(place, feeder)
    feeder(0, 0)
    freeze_with_item(place("long-handed-inserter", 0, 1, {direction = defines.direction.north}))
  end},
  {title = "poles north and south", build = function(place, feeder)
    place("small-electric-pole", 0, -1)
    feeder(0, 0)
    place("big-electric-pole", 0.5, 1.5)
  end},
  {title = "trees north and south", build = function(place, feeder)
    local north = place("tree-02", -0.4, -1)
    feeder(0, 0)
    local south = place("tree-02", 1.1, 1.2)
    for _, tree in ipairs({north, south}) do
      tree.graphics_variation = 1
      tree.tree_color_index = 1
    end
  end},
  {title = "machines north and south", build = function(place, feeder)
    place("stone-furnace", 0.5, -1.5)
    feeder(0, 0)
    place("assembling-machine-1", 0, 2)
  end},
  {title = "character north", build = function(place, feeder)
    place("character", 0, -0.6, {direction = defines.direction.south})
    feeder(0, 0)
  end},
  {title = "character south", build = function(place, feeder)
    feeder(0, 0)
    place("character", 0.1, 0.6, {direction = defines.direction.north})
  end},
  {title = "circuit wire and squirrel south", build = function(place, feeder)
    local pole = place("small-electric-pole", -1, -1)
    local entity = feeder(0, 0)
    local red = defines.wire_connector_id.circuit_red
    entity.get_wire_connector(red, true).connect_to(pole.get_wire_connector(red, true))
    local squirrel = place(constants.names.squirrel, 0.5, 0.6)
    squirrel.disabled_by_script = true
  end}
}

---@param index integer
---@return MapPosition.struct left_feeder
function M.case_position(index)
  return {
    x = ((index - 1) % CASES_PER_ROW) * CASE_WIDTH + 0.5,
    y = math.floor((index - 1) / CASES_PER_ROW) * CASE_HEIGHT + 0.5
  }
end

---@return LuaSurface
local function empty_surface()
  local surface = game.surfaces[SURFACE]
  if not surface then
    surface = game.create_surface(SURFACE, {width = 128, height = 128} --[[@as MapGenSettings]])
    surface.request_to_generate_chunks({0, 0}, 3)
    surface.force_generate_chunk_requests()
    local tiles = {}
    for x = -64, 63 do
      for y = -64, 63 do
        tiles[#tiles + 1] = {name = "grass-1", position = {x, y}}
      end
    end
    surface.set_tiles(tiles)
    surface.freeze_daytime = true
    surface.wind_speed = 0
  end
  for _, entity in ipairs(surface.find_entities()) do
    if not (entity.type == "character" and entity.player) then
      entity.destroy()
    end
  end
  surface.destroy_decoratives({})
  for _, object in ipairs(rendering.get_all_objects(constants.mod_name)) do
    if object.surface == surface then
      object.destroy()
    end
  end
  return surface
end

---@param surface LuaSurface
---@param text string
---@param x number
---@param y number
local function label(surface, text, x, y)
  rendering.draw_text({
    text = text, surface = surface, target = {x, y}, color = {1, 1, 1}, scale = 1.2, alignment = "center"
  })
end

---@param swap boolean? puts today's feeder where the drawn one stands and the other way round, for pixel comparisons
---@return LuaSurface
---@return integer overlay_feeders
function M.build(swap)
  local surface = empty_surface()
  local overlay_feeders = 0

  for index, case in ipairs(M.cases) do
    local left = M.case_position(index)
    if not swap then
      label(surface, case.title, left.x + 1.5 * COLUMN_WIDTH, left.y - 4.2)
    end
    for number in ipairs(COLUMNS) do
      local column = COLUMNS[swap and (number % 2 == 1 and number + 1 or number - 1) or number]
      local x = left.x + (number - 1) * COLUMN_WIDTH
      if not swap then
        label(surface, column.label, x, left.y - 3.4)
      end

      ---@type NutScenePlace
      local function place(name, dx, dy, extra)
        local options = {name = name, position = {x + dx, left.y + dy}, force = "player"}
        for key, value in pairs(extra or {}) do
          options[key] = value
        end
        return assert(surface.create_entity(options), name)
      end

      case.build(place, function(dx, dy)
        -- raise_built goes through the live path: the feeder gets a record, and the next sync draws the nuts.
        local entity = place(column.name, dx, dy, {raise_built = true})
        entity.insert({name = constants.names.nut, count = 5})
        overlay_feeders = overlay_feeders + (column.overlay and 1 or 0)
        return entity
      end)
    end
  end
  return surface, overlay_feeders
end

---@param player LuaPlayer
function M.show(player)
  local surface = game.surfaces[SURFACE] or M.build()
  surface.daytime = NOON
  player.teleport({x = 24, y = 3.5}, surface)
  player.insert({name = constants.names.nut, count = 50})
  player.print("Left of each pair: drawn nuts. Right: today's filled feeder. /" .. COMMAND .. " changes day and night.")
end

---@param player LuaPlayer
function M.toggle(player)
  if player.surface.name ~= SURFACE then
    M.show(player)
  else
    player.surface.daytime = player.surface.daytime == NOON and MIDNIGHT or NOON
  end
end

function M.register()
  commands.add_command(COMMAND, "PROTOTYPE #164: go to the feeder comparison, then change day and night", function(event)
    local player = event.player_index and game.get_player(event.player_index)
    if player then
      M.toggle(player)
    end
  end)
end

return M
