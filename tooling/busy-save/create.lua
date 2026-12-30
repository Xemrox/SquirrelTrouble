-- Plays the game that becomes the busy save. tooling/busy-save.ts adds this file to a copy of the Lua version of the mod,
-- so it can use the modules of that version. It is not part of a release, and the save does not contain it.
-- The forest, the belts and the engineer are built here. What the mod remembers comes from its own functions and events.

local constants = require("scripts.constants")
local count = require("busy-save.count")
local habitat = require("scripts.habitat.module")
local incidents = require("scripts.incidents.module")
local modes = require("scripts.squirrels.modes")
local squirrel_steps = require("scripts.squirrel_steps")
local squirrels = require("scripts.squirrels.module")

local REGION = constants.region_tile_span
-- The squirrels live in the 3 x 3 regions around the engineer, and the mod refreshes 5 x 5 regions.
local FOREST_RADIUS = constants.active_region_radius
local HOME_RADIUS = constants.squirrel_active_region_radius
local ENGINEER = {x = 32.5, y = 6.5}
-- Far from the engineer and from the belts, so that the biters destroy nothing there.
local DEATH_SITE = {x = -200, y = 32}
local NEST = {x = -350, y = 32}
local TREE_SPACING = 5
local EXTRA_SQUIRRELS = 15

-- How many trees the engineer fells in the regions around him. The first region keeps all. Many losses make squirrels steal.
local FELLED = {14, 14, 1, 14, 14, 14, 14, 14}
local ITEMS = {[0] = "electronic-circuit", "iron-plate", "copper-plate", "coal", "iron-gear-wheel", "automation-science-pack",
  "steel-plate", "wood", "iron-stick"}

local surface ---@type LuaSurface
local player ---@type LuaPlayer

---@param name string
---@param position MapPosition
---@param values table?
---@return LuaEntity
local function build(name, position, values)
  local params = {name = name, position = position, force = "player", raise_built = true}
  for key, value in pairs(values or {}) do
    params[key] = value
  end
  return assert(surface.create_entity(params), "no place for " .. name)
end

---@param chest LuaEntity
---@param name string
---@param item_count integer
local function fill(chest, name, item_count)
  assert(chest.insert({name = name, count = item_count}) == item_count, "no space in " .. chest.name)
end

-- A closed loop of belts, so that the items and the engineer go round without an end.
---@param name string
---@param box {left: integer, top: integer, right: integer, bottom: integer}
local function build_loop(name, box)
  for x = box.left, box.right - 1 do
    build(name, {x + 0.5, box.top + 0.5}, {direction = defines.direction.east})
    build(name, {x + 1.5, box.bottom + 0.5}, {direction = defines.direction.west})
  end
  for y = box.top, box.bottom - 1 do
    build(name, {box.right + 0.5, y + 0.5}, {direction = defines.direction.south})
    build(name, {box.left + 0.5, y + 1.5}, {direction = defines.direction.north})
  end
end

---@param left integer
---@param top integer
---@param is_home boolean
---@param index integer
local function build_region(left, top, is_home, index)
  local stocked = build(is_home and constants.names.feeder or constants.names.steel_feeder, {left + 8.5, top + 14.5})
  fill(stocked, constants.names.nut, 100)
  -- Empty feeders annoy squirrels, and saplings calm them.
  build(constants.names.feeder, {left + 56.5, top + 50.5})
  if is_home then
    build(constants.names.feeder, {left + 53.5, top + 50.5})
    build(constants.names.feeder, {left + 50.5, top + 50.5})
  end
  for step = 1, is_home and 1 or 5 do
    build(constants.names.nut_sapling, {left + step * 9 + 0.5, top + 61.5}, {force = "neutral"})
  end

  local is_center = left == 0 and top == 0
  if is_home then
    local box = {left = left + 18, top = top + 24, right = left + 46, bottom = top + 36}
    build_loop("transport-belt", box)
    -- The chest refills the belts, because the squirrels would steal them empty.
    local source = build("infinity-chest", {left + 30.5, top + 28.5})
    source.set_infinity_container_filter(1, {index = 1, name = assert(ITEMS[index]), count = 100, mode = "at-least"})
    build("loader", {left + 30.5, top + 26}, {direction = defines.direction.north, type = "output"})
    fill(build("steel-chest", {left + 24.5, top + 30.5}), "electronic-circuit", 4000)
    fill(build("steel-chest", {left + 40.5, top + 30.5}), "copper-cable", 4000)
  end
  if is_center then
    build_loop("express-transport-belt", {left = left + 6, top = top + 6, right = left + 58, bottom = top + 57})
  end

  for x = left + 2.5, left + REGION - 1, TREE_SPACING do
    for y = top + 2.5, top + REGION - 1, TREE_SPACING do
      local position = {x = x, y = y}
      local around = {{x - 1.6, y - 1.6}, {x + 1.6, y + 1.6}}
      local in_loop = is_home and x > left + 17 and x < left + 48 and y > top + 23 and y < top + 38
      if not in_loop and surface.count_entities_filtered({area = around}) == 0 then
        local is_nut_tree = (x - left + y - top) % 25 == 0
        build(is_nut_tree and constants.names.nut_tree or "tree-01", position, {force = "neutral"})
      end
    end
  end
end

---@param left integer
---@param top integer
---@param name string
---@param amount integer
---@param remove fun(tree: LuaEntity)
local function each_tree(left, top, name, amount, remove)
  local trees = surface.find_entities_filtered({area = {{left, top}, {left + REGION, top + REGION}}, name = name})
  for index = 1, amount do
    remove(assert(trees[index], "not enough trees of the kind " .. name))
  end
end

---@param tree LuaEntity
local function fell(tree)
  tree.destroy({raise_destroy = true})
end

-- An engineer without a character cannot mine, so this calls what the event of the mined tree calls.
---@param tree LuaEntity
local function pick_nuts(tree)
  habitat.harvest_nut_tree(tree, game.tick)
  tree.destroy()
end

local function build_world()
  surface.request_to_generate_chunks({32, 32}, 8)
  surface.request_to_generate_chunks({-280, 32}, 5)
  surface.force_generate_chunk_requests()
  for _, entity in ipairs(surface.find_entities()) do
    entity.destroy()
  end
  player.teleport(ENGINEER)
  build("biter-spawner", NEST, {force = "enemy"})

  local index = 0
  for region_y = -FOREST_RADIUS, FOREST_RADIUS do
    for region_x = -FOREST_RADIUS, FOREST_RADIUS do
      local is_home = math.max(math.abs(region_x), math.abs(region_y)) <= HOME_RADIUS
      build_region(region_x * REGION, region_y * REGION, is_home, index)
      each_tree(region_x * REGION, region_y * REGION, constants.names.nut_tree, 3, pick_nuts)
      if is_home then
        each_tree(region_x * REGION, region_y * REGION, "tree-01", FELLED[index] or 0, fell)
        index = index + 1
      end
    end
  end
end

---@param region_x integer
---@param region_y integer
---@return SquirrelReportEntry[]
local function squirrels_of(region_x, region_y)
  local found = {}
  for _, entry in ipairs(squirrels.debug_report(surface.index).squirrels) do
    if entry.region_x == region_x and entry.region_y == region_y then
      found[#found + 1] = entry
    end
  end
  return found
end

-- The mod brings only 8 squirrels into a region.
---@param tick integer
local function add_squirrels(tick)
  for region_y = -HOME_RADIUS, HOME_RADIUS do
    for region_x = -HOME_RADIUS, HOME_RADIUS do
      for index = 0, EXTRA_SQUIRRELS - 1 do
        local position = {x = (region_x * REGION) + 6 + (index % 5) * 12, y = (region_y * REGION) + 10 + math.floor(index / 5) * 15}
        squirrels.debug_spawn_squirrel(surface.index, position, tick)
      end
    end
  end
end

-- The engineer has no character while the server runs the game, so the death cannot name it as the cause.
-- Like debug_kill_squirrel, this reports the kill first, and the event of the death does the rest.
---@param squirrel_id integer?
---@param tick integer
local function kill(squirrel_id, tick)
  local entity = assert(squirrels.entity_for_squirrel_id(squirrel_id), "no squirrel to kill")
  incidents.report_death(entity.surface, entity.position, player, tick)
  entity.die(player.force)
end

---@param tick integer
local function kill_at_death_site(tick)
  kill(squirrels.debug_spawn_squirrel(surface.index, DEATH_SITE, tick), tick)
end

---@param index integer
---@param tick integer
local function relocate_one(index, tick)
  local region_x, region_y = index % 3 - 1, math.floor(index / 3) % 3 - 1
  local entry = squirrels_of(region_x, region_y)[1]
  if entry then
    incidents.relocate(entry.squirrel_id, player, tick)
  end
end

---@param tick integer
local function handle_roughly(tick)
  for region_x = -1, 1 do
    local entry = assert(squirrels_of(region_x, 1)[1], "no squirrel to hurt")
    incidents.report_rough_handling(squirrels.entity_for_squirrel_id(entry.squirrel_id), player, tick)
  end
end

---@param tick integer
local function start_grief(tick)
  for region_x = -1, 1 do
    kill(assert(squirrels_of(region_x, -1)[1], "no squirrel to kill").squirrel_id, tick)
  end
end

---@param tick integer
local function scare_some(tick)
  for _, entry in ipairs(squirrels_of(0, 0)) do
    squirrel_steps.step(player, surface, entry.position, tick)
  end
end

-- No decision of a squirrel leads to the mode "inspect" any more, so this calls the function that starts it.
---@param tick integer
local function start_inspection(tick)
  for _, record in pairs(storage.squirrels) do
    if record.mode == "idle" then
      modes.start_inspection(record, record.entity, tick)
      return
    end
  end
end

-- What the squirrels must do on their own. The rest of the save follows directly before saving.
---@param tick integer
---@return string[]
local function missing_in_play(tick)
  local found = count.run(tick)
  local missing = {}
  for _, mode in ipairs({"idle", "roam", "approach", "blocking", "retreat"}) do
    if not found.modes[mode] then
      missing[#missing + 1] = mode
    end
  end
  for name, least in pairs({belt_rides = 4, carrying = 1, filled_stashes = 7}) do
    if found[name] < least then
      missing[#missing + 1] = name
    end
  end
  return missing
end

local PLAY_TICKS = 4000
local MAX_TICKS = 12000

---@param age integer ticks since the start
---@param tick integer
---@return boolean saved
local function play(age, tick)
  if age == 1 then
    build_world()
  elseif age == 100 then
    add_squirrels(tick)
  elseif age < PLAY_TICKS then
    -- Only a few, because relocations calm squirrels.
    if age > 600 and age <= 960 and age % 60 == 0 then
      relocate_one(math.floor(age / 60), tick)
    end
    -- Each death sends biters, but only after a pause.
    if age % 400 == 0 then
      kill_at_death_site(tick)
    end
    if age == 2500 then
      handle_roughly(tick)
    elseif age == 3000 then
      start_grief(tick)
    end
  elseif #missing_in_play(tick) == 0 then
    scare_some(tick)
    start_inspection(tick)
    kill_at_death_site(tick)
    return true
  elseif age > MAX_TICKS then
    error("this did not happen in the game: " .. table.concat(missing_in_play(tick), ", "))
  end
  return false
end

local real_game
local age = 0
local is_saved = false
local on_tick = script.get_event_handler(defines.events.on_tick)

script.on_event(defines.events.on_tick, function(event)
  if is_saved then
    -- One tick later, so the save is complete. A server ends only after a signal or an error, and Windows has no signals.
    helpers.write_file("saved", "")
    error("The save is complete, so this ends the server.")
  end
  if not real_game then
    real_game = game
    player = real_game.players[1]
    surface = real_game.surfaces[constants.primary_surface_name]
    -- Only a server saves on command, and nobody is connected to it. So the mod sees the engineer as connected.
    local stand_in = setmetatable({connected_players = {player}}, {__index = function(_, key)
      return real_game[key]
    end})
    rawset(_G, "game", stand_in)
    real_game.speed = 1000
  end

  on_tick(event)
  age = age + 1
  if play(age, event.tick) then
    real_game.speed = 1
    real_game.auto_save("busy")
    is_saved = true
  end
end)
