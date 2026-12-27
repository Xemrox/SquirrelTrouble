-- Behavioral tests for scripts/selection/squirrel.lua: the panel that shows a
-- player the selected squirrel. The panel renders through the public squirrel
-- views, so its values must match the squirrel snapshot and the selection
-- overlay state. Other tests cover the overlays, which are a debug option, and
-- how long the selection holds.

local constants = require("scripts.constants")
local incidents = require("scripts.incidents.module")
local regions = require("scripts.regions.module")
local relocation = require("scripts.relocation")
local scene = require("tests.scene")
local selection = require("scripts.selection.module")
local squirrels = require("scripts.squirrels.module")
local theft_scene = require("tests.squirrels.theft_scene")

local ORIGIN = {x = 3200, y = 3000}
local PANEL_NAME = "squirrel_madness_selected_squirrel_panel"
local surface = scene.surface

local function player()
  return game.players[1]
end

local function spawn_squirrel_in_forest()
  scene.spawn_forest(18, ORIGIN)
  local squirrel_id = remote.call(constants.mod_name, "debug_spawn_squirrel", surface().index, ORIGIN.x + 6, ORIGIN.y) --[[@as integer]]
  local entity = squirrels.entity_for_squirrel_id(squirrel_id)
  assert.is_not_nil(entity)
  ---@cast entity -?
  return squirrel_id, entity
end

describe("selection squirrel panel and overlays", function()
  local relocation_researched

  before_each(function()
    relocation_researched = player().force.technologies[constants.technologies.wildlife_relocation].researched
    player().force.technologies[constants.technologies.wildlife_relocation].researched = false
    selection.squirrel.reset()
    scene.set_up(ORIGIN)
  end)

  after_each(function()
    player().selected = nil
    selection.squirrel.reset()
    player().teleport({x = 0, y = 0}, surface())
    scene.tear_down()
    player().force.technologies[constants.technologies.wildlife_relocation].researched = relocation_researched
  end)

  it("renders the selected squirrel's panel with the values of the public squirrel views", function()
    local squirrel_id, entity = spawn_squirrel_in_forest()
    player().selected = entity
    assert.equal(entity, player().selected)

    selection.update_for_player(player(), game.tick)

    local snapshot = squirrels.snapshot(squirrel_id)
    local overlay = squirrels.selection_overlay_state(entity, game.tick)
    assert.is_not_nil(snapshot)
    assert.is_not_nil(overlay)

    local panel = selection.squirrel.state(player().index)
    assert.is_table(panel)
    assert.equal(entity.unit_number, panel.unit_number)
    assert.equal(snapshot.surface_index, panel.surface_index)
    assert.equal(snapshot.region_x, panel.region_x)
    assert.equal(snapshot.region_y, panel.region_y)
    assert.equal(overlay.region_x, panel.region_x)
    assert.equal(overlay.region_y, panel.region_y)
    assert.equal(overlay.state, panel.state)
    assert.equal(overlay.habitat_pressure, panel.habitat_pressure)
    assert.is_true(panel.relocation_locked)

    local frame = player().gui.left[PANEL_NAME] ---@type LuaGuiElement
    assert.is_not_nil(frame)
    local labels = frame.children[1].children
    local state_caption = labels[1].caption
    assert.equal("gui.squirrel-madness-squirrel-panel-state", state_caption[1])
    assert.equal("gui.squirrel-madness-squirrel-state-" .. overlay.state, state_caption[2][1])
    local home_caption = labels[2].caption
    assert.equal("gui.squirrel-madness-squirrel-panel-home", home_caption[1])
    assert.equal(tostring(snapshot.region_x), tostring(home_caption[2]))
    assert.equal(tostring(snapshot.region_y), tostring(home_caption[3]))
  end)

  -- Pressure rises while the squirrel stays selected.
  ---@param squirrel_id integer
  local function raise_pressure(squirrel_id)
    local home = squirrels.snapshot(squirrel_id).home_position
    regions.note_tree_loss(surface().index, home, 8, game.tick)
  end

  it("updates the panel while the squirrel stays selected", function()
    local squirrel_id, entity = spawn_squirrel_in_forest()
    -- Squirrels without a player near them are removed.
    player().teleport({x = ORIGIN.x + 6, y = ORIGIN.y - 6}, surface())
    player().selected = entity
    selection.update_for_player(player(), game.tick)
    local before = selection.squirrel.state(player().index).habitat_pressure

    raise_pressure(squirrel_id)

    async(constants.survey_overlay_refresh_interval * 3)
    after_ticks(constants.survey_overlay_refresh_interval + 1, function()
      local panel = selection.squirrel.state(player().index)
      assert.is_table(panel)
      assert.is_true(panel.habitat_pressure > before)

      local labels = player().gui.left[PANEL_NAME].children[1].children ---@type LuaGuiElement[]
      assert.equal(tostring(panel.habitat_pressure), tostring(labels[3].caption[2]))
      done()
    end)
  end)

  it("searches a relocation destination only for a new selection", function()
    player().force.technologies[constants.technologies.wildlife_relocation].researched = true
    local _, entity = spawn_squirrel_in_forest()
    local searches = 0
    local find_destination = relocation.find_destination
    ---@param surface_to_search LuaSurface
    ---@param origin_position MapPosition
    ---@param tick integer?
    ---@return RelocationCandidate?
    ---@return RelocationCandidate[]
    relocation.find_destination = function(surface_to_search, origin_position, tick)
      searches = searches + 1
      return find_destination(surface_to_search, origin_position, tick)
    end

    player().selected = entity
    selection.squirrel.show(player(), entity, game.tick)
    selection.squirrel.refresh_all(game.tick)
    selection.squirrel.refresh_all(game.tick)
    local while_selected = searches
    selection.squirrel.clear(player().index)
    selection.squirrel.show(player(), entity, game.tick)
    relocation.find_destination = find_destination

    assert.equal(1, while_selected)
    assert.equal(2, searches)
  end)

  it("tells the player whether a relocation is possible and why not", function()
    local _, entity = spawn_squirrel_in_forest()
    local find_destination = relocation.find_destination

    ---@param key string
    ---@return LocalisedString?
    local function shows(key)
      selection.squirrel.clear(player().index)
      selection.squirrel.show(player(), entity, game.tick)
      for _, label in ipairs(player().gui.left[PANEL_NAME].children[1].children) do
        if label.caption[1] == "gui.squirrel-madness-squirrel-panel-relocation-" .. key then
          return label.caption
        end
      end
      return nil
    end

    ---@return string[]
    local function lines()
      local keys = {}
      for index, label in ipairs(player().gui.left[PANEL_NAME].children[1].children) do
        keys[index] = label.caption[1]:gsub("^gui%.squirrel%-madness%-squirrel%-panel%-", "")
      end
      return keys
    end

    local locked = shows("locked")
    local locked_lines = lines()
    local locked_panel = selection.squirrel.state(player().index)

    player().force.technologies[constants.technologies.wildlife_relocation].researched = true
    relocation.find_destination = function()
      return nil, {}
    end
    local none = shows("none")
    local none_lines = lines()

    local destination = {
      region_x = 4,
      region_y = 7,
      forest_health = 80,
      squirrel_trust = 70,
      habitat_pressure = 10,
      tree_mass = 40
    }
    relocation.find_destination = function()
      return destination, {destination}
    end
    local ready = shows("ready")
    local outlook = shows("destination")
    local ready_lines = lines()
    relocation.find_destination = find_destination

    assert.is_not_nil(locked)
    assert.is_table(locked_panel)
    assert.is_true(locked_panel.relocation_locked)
    assert.is_false(locked_panel.relocation_available)
    assert.equal(0, locked_panel.relocation_candidate_count)
    assert.is_not_nil(none)
    assert.is_not_nil(ready)
    assert.equal("4", tostring(ready[2]))
    assert.equal("7", tostring(ready[3]))
    assert.is_not_nil(outlook)
    assert.equal("80", tostring(outlook[2]))
    assert.same({"state", "home", "pressure", "relocation-locked"}, locked_lines)
    assert.same({"state", "home", "pressure", "relocation-none"}, none_lines)
    assert.same({
      "state",
      "home",
      "pressure",
      "relocation-ready",
      "relocation-destination",
      "relocation-candidates"
    }, ready_lines)
  end)

  it("draws nothing on the ground for a selected squirrel", function()
    local _, entity = spawn_squirrel_in_forest()
    assert.is_false(constants.debug_squirrel_selection_overlay)

    player().selected = entity
    selection.update_for_player(player(), game.tick)

    assert.equal(0, selection.squirrel.state(player().index).render_count)
  end)

  it("shows no panel for a squirrel that the mod does not track", function()
    local untracked = surface().create_entity({name = constants.names.squirrel, position = ORIGIN})
    assert.is_not_nil(untracked)

    player().selected = untracked
    selection.update_for_player(player(), game.tick)

    assert.equal(untracked, player().selected)
    assert.is_nil(selection.squirrel.state(player().index))
    assert.is_nil(player().gui.left[PANEL_NAME])
  end)

  it("shows and clears squirrel local and belt-interest overlays for the selecting player", function()
    local squirrel_id = spawn_squirrel_in_forest()
    local snapshot = remote.call(constants.mod_name, "debug_get_squirrel_snapshot", squirrel_id)
    local original = constants.debug_squirrel_selection_overlay

    assert.is_number(squirrel_id)
    assert.is_table(snapshot)

    constants.debug_squirrel_selection_overlay = true

    local shown = remote.call(
      constants.mod_name,
      "debug_show_squirrel_overlay",
      player().index,
      surface().index,
      snapshot.position.x,
      snapshot.position.y
    )
    local overlay = remote.call(constants.mod_name, "debug_get_squirrel_overlay_state", player().index)

    assert.is_table(shown)
    assert.is_table(overlay)
    assert.equal(shown.local_radius, overlay.local_radius)
    assert.equal(shown.belt_interest_radius, overlay.belt_interest_radius)
    assert.is_true(overlay.belt_interest_radius > overlay.local_radius)
    assert.equal(shown.state, overlay.state)
    assert.equal(2, overlay.render_count)

    assert.is_true(remote.call(constants.mod_name, "debug_clear_squirrel_overlay", player().index))
    assert.is_nil(remote.call(constants.mod_name, "debug_get_squirrel_overlay_state", player().index))

    constants.debug_squirrel_selection_overlay = original
  end)

  it("suppresses squirrel selection overlays when the debug flag is disabled", function()
    local squirrel_id = spawn_squirrel_in_forest()
    local snapshot = remote.call(constants.mod_name, "debug_get_squirrel_snapshot", squirrel_id)
    local original = constants.debug_squirrel_selection_overlay

    assert.is_number(squirrel_id)
    assert.is_table(snapshot)

    constants.debug_squirrel_selection_overlay = false

    local shown = remote.call(
      constants.mod_name,
      "debug_show_squirrel_overlay",
      player().index,
      surface().index,
      snapshot.position.x,
      snapshot.position.y
    )
    local overlay = remote.call(constants.mod_name, "debug_get_squirrel_overlay_state", player().index)

    constants.debug_squirrel_selection_overlay = original

    assert.is_nil(shown)
    assert.is_nil(overlay)
  end)

  it("keeps a clicked squirrel selected when the cursor moves across nearby entities", function()
    scene.spawn_forest(18, ORIGIN)
    local belts = theft_scene.create_belt_line({x = ORIGIN.x + 10, y = ORIGIN.y + 6}, 4, "iron-plate", 0)

    local squirrel_id = remote.call(constants.mod_name, "debug_spawn_squirrel", surface().index, ORIGIN.x + 6, ORIGIN.y + 6)
    local snapshot = remote.call(constants.mod_name, "debug_get_squirrel_snapshot", squirrel_id)
    local squirrel = surface().find_entities_filtered({
      position = snapshot.position,
      name = constants.names.squirrel,
      limit = 1
    })[1]

    assert.is_table(snapshot)
    assert.is_not_nil(squirrel)

    player().update_selected_entity(squirrel.position)
    assert.is_not_nil(remote.call(constants.mod_name, "debug_refresh_player_selection", player().index, game.tick))

    player().selected = nil

    local sat = remote.call(
      constants.mod_name,
      "debug_force_belt_sit",
      surface().index,
      squirrel_id,
      belts[1].position.x,
      belts[1].position.y
    )

    local restored = remote.call(constants.mod_name, "debug_refresh_player_selection", player().index, game.tick + 1)

    assert.is_table(sat)
    assert.equal(constants.names.squirrel_sitting, sat.entity_name)
    assert.is_table(restored)
    assert.equal(constants.names.squirrel_sitting, restored.name)
    if player().selected then
      assert.equal(constants.names.squirrel_sitting, player().selected.name)
    else
      assert.is_true(restored.via_lock)
    end

    local chest = surface().create_entity({
      name = "wooden-chest",
      position = {x = ORIGIN.x + 14, y = ORIGIN.y + 8},
      force = game.forces.player
    })

    assert.is_not_nil(chest)

    player().update_selected_entity(chest.position)
    local hovered = remote.call(constants.mod_name, "debug_refresh_player_selection", player().index, game.tick + 2)

    assert.is_table(hovered)
    assert.equal(constants.names.squirrel_sitting, hovered.name)

    player().update_selected_entity(chest.position)
    local reaffirmed = remote.call(constants.mod_name, "debug_refresh_player_selection", player().index, game.tick + 3)

    assert.is_table(reaffirmed)
    assert.equal(constants.names.squirrel_sitting, reaffirmed.name)
  end)

  it("clears squirrel selection lock after rough handling so fleeing squirrels lose the player marker", function()
    local _, squirrel_entity = spawn_squirrel_in_forest()

    player().update_selected_entity(squirrel_entity.position)
    local selected = remote.call(constants.mod_name, "debug_refresh_player_selection", player().index, game.tick)

    assert.is_not_nil(selected)
    assert.equal(squirrel_entity.unit_number, selected.unit_number)
    assert.is_true(squirrel_entity.damage(1, player().force, nil, player().character, player().character) > 0)
    assert.is_nil(player().selected)
    assert.is_nil(remote.call(constants.mod_name, "debug_refresh_player_selection", player().index, game.tick))
  end)

  it("shows relocation preview details on the selected squirrel panel", function()
    local origin_trees = scene.spawn_forest(18, ORIGIN)
    local origin_coord = regions.position_to_region_coord(ORIGIN)
    scene.fill_region_with_forest(origin_coord.x + 2, origin_coord.y, 5)
    game.forces.player.technologies[constants.technologies.wildlife_relocation].researched = true

    for index = 1, 4 do
      regions.note_tree_loss(surface().index, origin_trees[index].position, 1, game.tick)
      origin_trees[index].destroy()
    end

    local squirrel_id = remote.call(constants.mod_name, "debug_spawn_squirrel", surface().index, ORIGIN.x + 6, ORIGIN.y)
    local snapshot = remote.call(constants.mod_name, "debug_get_squirrel_snapshot", squirrel_id)
    local destination = remote.call(constants.mod_name, "debug_find_relocation_destination", surface().index, ORIGIN.x, ORIGIN.y)

    local rendered = remote.call(
      constants.mod_name,
      "debug_show_squirrel_panel",
      player().index,
      surface().index,
      snapshot.position.x,
      snapshot.position.y
    )
    remote.call(
      constants.mod_name,
      "debug_show_squirrel_overlay",
      player().index,
      surface().index,
      snapshot.position.x,
      snapshot.position.y
    )
    local panel = remote.call(constants.mod_name, "debug_get_squirrel_panel_state", player().index)

    assert.is_table(rendered)
    assert.is_table(panel)
    assert.is_true(panel.relocation_available)
    assert.is_false(panel.relocation_locked)
    assert.equal(destination.best.region_x, panel.relocation_region_x)
    assert.equal(destination.best.region_y, panel.relocation_region_y)
    assert.equal(destination.best.forest_health, panel.relocation_forest_health)
    assert.equal(destination.best.squirrel_trust, panel.relocation_squirrel_trust)
    assert.equal(destination.best.habitat_pressure, panel.relocation_habitat_pressure)
    assert.equal(destination.best.tree_mass, panel.relocation_tree_mass)
    assert.equal(#destination.candidates, panel.relocation_candidate_count)
  end)

  it("clears squirrel selection locks after player deselects and does not keep extending lock expiry", function()
    local _, squirrel = spawn_squirrel_in_forest()
    local dummy = surface().create_entity({
      name = constants.names.feeder,
      position = {x = ORIGIN.x + 20, y = ORIGIN.y},
      force = game.forces.player
    })

    assert.is_not_nil(dummy)

    player().selected = squirrel
    remote.call(constants.mod_name, "debug_refresh_player_selection", player().index, game.tick)
    local initial_lock = remote.call(constants.mod_name, "debug_get_squirrel_selection_lock", player().index)

    assert.is_table(initial_lock)
    assert.equal(squirrel.unit_number, initial_lock.squirrel_unit_number)

    player().selected = dummy
    remote.call(constants.mod_name, "debug_refresh_locked_squirrel_selections", game.tick + 1)
    local lock_after_tick_refresh = remote.call(constants.mod_name, "debug_get_squirrel_selection_lock", player().index)

    assert.is_table(lock_after_tick_refresh)
    assert.equal(initial_lock.expires_tick, lock_after_tick_refresh.expires_tick)

    player().selected = nil
    remote.call(constants.mod_name, "debug_refresh_player_selection", player().index, game.tick + 2)
    for offset = 3, 25 do
      remote.call(constants.mod_name, "debug_refresh_locked_squirrel_selections", game.tick + offset)
    end
    local cleared_lock = remote.call(constants.mod_name, "debug_get_squirrel_selection_lock", player().index)

    assert.is_nil(cleared_lock)
  end)
end)

-- While the player has opened an armor item, player.opened is a LuaEquipmentGrid, which has no name
-- and no unit_number. The tests with a chest show that an opened entity still works.
describe("selection squirrel with an open window", function()
  local player_position ---@type MapPosition
  local squirrel ---@type LuaEntity

  ---@return LuaInventory
  local function inventory()
    return player().get_main_inventory() --[[@as LuaInventory]]
  end

  ---@param name string
  ---@param dx number
  ---@return LuaEntity
  local function spawn(name, dx)
    local entity = surface().create_entity({name = name, position = {x = ORIGIN.x + dx, y = ORIGIN.y}, force = "player"})
    assert.is_not_nil(entity)
    ---@cast entity -?
    return entity
  end

  before_each(function()
    selection.squirrel.reset()
    scene.set_up(ORIGIN)
    inventory().clear()
    player_position = player().physical_position
    -- Near enough to open the chest.
    player().teleport({x = ORIGIN.x + 3, y = ORIGIN.y}, surface())
    local squirrel_id = squirrels.debug_spawn_squirrel(surface().index, ORIGIN, game.tick)
    squirrel = squirrels.entity_for_squirrel_id(squirrel_id) --[[@as LuaEntity]]
    assert.is_not_nil(squirrel)
  end)

  after_each(function()
    -- First, because a changed selection reads what is open.
    player().opened = nil
    selection.squirrel.reset()
    player().selected = nil
    inventory().clear()
    player().teleport(player_position, surface())
    scene.tear_down()
  end)

  ---@type {name: string, object_name: string, open: fun()}[]
  local windows = {
    {
      name = "an armor item",
      object_name = "LuaEquipmentGrid",
      open = function()
        inventory().insert({name = "modular-armor"})
        player().opened = inventory().find_item_stack("modular-armor")
      end
    },
    {
      name = "a chest",
      object_name = "LuaEntity",
      open = function()
        player().opened = spawn("wooden-chest", 6)
      end
    }
  }

  for _, window in ipairs(windows) do
    local function assert_open()
      local opened = player().opened --[[@as LuaEntity|LuaEquipmentGrid|nil]]
      assert.is_not_nil(opened)
      ---@cast opened -?
      assert.equal(window.object_name, opened.object_name)
    end

    ---@return SquirrelSelectionLock
    local function lock_squirrel()
      player().selected = squirrel
      selection.update_for_player(player(), game.tick)
      local lock = selection.squirrel.lock_state(player().index)
      assert.is_not_nil(lock)
      ---@cast lock -?
      return lock
    end

    it("keeps the lock on the squirrel for a moment while the player has opened " .. window.name, function()
      local lock = lock_squirrel()
      player().selected = nil
      window.open()
      assert_open()

      selection.refresh_locked_squirrel_selections(game.tick + 1)

      assert.equal(lock, selection.squirrel.lock_state(player().index))
      assert_open()
    end)

    it("goes back to the squirrel from another entity while the player has opened " .. window.name, function()
      local lock = lock_squirrel()
      local furnace = spawn("stone-furnace", -6)
      -- Without the lock, the selection event of the furnace does not go back to the squirrel.
      selection.squirrel.clear_lock(player().index)
      player().selected = furnace
      storage.squirrel_selection_locks[player().index] = lock
      window.open()
      assert_open()
      assert.equal(furnace, player().selected)

      assert.equal(squirrel, selection.squirrel.refresh(player(), game.tick + 1))
      assert_open()
    end)

    it("reports rough handling while the player has opened " .. window.name, function()
      window.open()
      assert_open()

      local incident = incidents.report("rough-handling", surface(), squirrel.position, player(), game.tick, {
        entity = squirrel
      })

      assert.is_not_nil(incident)
      ---@cast incident -?
      assert.equal("rough-handling", incident.kind)
      assert_open()
    end)
  end
end)

-- The mod holds the selection of a squirrel for a while after the cursor left it.
describe("selection squirrel hold", function()
  local HOLD = constants.squirrel_selection_hold_ticks
  local player_position ---@type MapPosition
  local squirrel ---@type LuaEntity
  local start ---@type integer
  local other_surface ---@type LuaSurface?

  ---@param dx number
  ---@return LuaEntity
  local function spawn_squirrel(dx)
    local squirrel_id = squirrels.debug_spawn_squirrel(surface().index, {x = ORIGIN.x + dx, y = ORIGIN.y}, start)
    local entity = squirrels.entity_for_squirrel_id(squirrel_id)
    assert.is_not_nil(entity)
    ---@cast entity -?
    return entity
  end

  ---@param dx number
  ---@return LuaEntity
  local function spawn_chest(dx)
    local entity = surface().create_entity({
      name = "wooden-chest",
      position = {x = ORIGIN.x + dx, y = ORIGIN.y + 4},
      force = "player"
    })
    assert.is_not_nil(entity)
    ---@cast entity -?
    return entity
  end

  ---@return SquirrelSelectionLock
  local function lock()
    local current = selection.squirrel.lock_state(player().index)
    assert.is_not_nil(current)
    ---@cast current -?
    return current
  end

  ---@param tick integer
  ---@return LuaEntity?
  local function refresh(tick)
    return selection.squirrel.refresh(player(), tick)
  end

  ---@param entity LuaEntity
  ---@param tick integer
  local function click(entity, tick)
    player().selected = entity
    assert.equal(entity, refresh(tick))
  end

  -- Moves the cursor, but the mod does not react to it yet. Otherwise, the selection event goes back
  -- to the squirrel at once.
  ---@param entity LuaEntity?
  local function move_cursor_to(entity)
    local held = selection.squirrel.lock_state(player().index)
    selection.squirrel.clear_lock(player().index)
    player().selected = entity
    storage.squirrel_selection_locks[player().index] = held
    assert.equal(entity, player().selected)
  end

  before_each(function()
    selection.squirrel.reset()
    scene.set_up(ORIGIN)
    start = game.tick
    player_position = player().physical_position
    player().teleport({x = ORIGIN.x + 3, y = ORIGIN.y}, surface())
    squirrel = spawn_squirrel(0)
  end)

  after_each(function()
    player().opened = nil
    selection.squirrel.reset()
    player().selected = nil
    player().teleport(player_position, surface())
    if other_surface then
      game.delete_surface(other_surface)
      other_surface = nil
    end
    scene.tear_down()
  end)

  it("goes back to the squirrel until the hold time is over", function()
    local chest = spawn_chest(6)
    click(squirrel, start)

    move_cursor_to(chest)
    assert.equal(squirrel, refresh(start + HOLD))
    assert.equal(squirrel, player().selected)

    move_cursor_to(chest)
    assert.is_nil(refresh(start + HOLD + 1))
    assert.equal(chest, player().selected)
    assert.is_nil(selection.squirrel.lock_state(player().index))
  end)

  it("starts the hold time again only when the player selects the squirrel", function()
    click(squirrel, start)
    local first_end = lock().expires_tick
    move_cursor_to(spawn_chest(6))

    -- The mod goes back to the squirrel. The selection event of that can come in the next tick.
    assert.equal(squirrel, refresh(start + 100))
    assert.equal(squirrel, refresh(start + 100))
    assert.equal(first_end, lock().expires_tick)
    assert.equal(squirrel, refresh(start + 101))
    assert.equal(first_end, lock().expires_tick)

    assert.equal(squirrel, refresh(start + 102))
    assert.is_true(lock().expires_tick > first_end)
  end)

  it("follows the squirrel when it sits down on a belt", function()
    local belts = theft_scene.create_belt_line({x = ORIGIN.x + 10, y = ORIGIN.y + 6}, 4, "iron-plate", 0)
    local squirrel_id = squirrels.squirrel_id_for_entity(squirrel) --[[@as integer]]
    click(squirrel, start)
    move_cursor_to(spawn_chest(6))
    assert.equal(squirrel, refresh(start + 1))

    squirrels.debug_force_belt_sit(surface().index, squirrel_id, belts[1].position, start + 1)
    local sitting = squirrels.entity_for_squirrel_id(squirrel_id) --[[@as LuaEntity]]
    assert.equal(constants.names.squirrel_sitting, sitting.name)
    move_cursor_to(sitting)
    assert.equal(sitting, refresh(start + 2))

    assert.equal(sitting.unit_number, lock().squirrel_unit_number)
  end)

  it("goes back to the squirrel at most every ten ticks", function()
    local chest = spawn_chest(6)
    click(squirrel, start)

    move_cursor_to(chest)
    selection.refresh_locked_squirrel_selections(start + 1)
    assert.equal(squirrel, player().selected)

    -- A new click does not bring the next time forward.
    click(squirrel, start + 5)
    move_cursor_to(chest)
    selection.refresh_locked_squirrel_selections(start + 10)
    assert.equal(chest, player().selected)

    selection.refresh_locked_squirrel_selections(start + 11)
    assert.equal(squirrel, player().selected)
  end)

  it("goes back at once when the squirrel was still selected in the tick before", function()
    click(squirrel, start)
    selection.refresh_locked_squirrel_selections(start + 1)

    move_cursor_to(spawn_chest(6))
    selection.refresh_locked_squirrel_selections(start + 2)

    assert.equal(squirrel, player().selected)
  end)

  it("holds the squirrel that the player selected last", function()
    local other = spawn_squirrel(8)

    for _, pair in ipairs({{squirrel, other}, {other, squirrel}}) do
      selection.squirrel.reset()
      click(pair[1], start)
      move_cursor_to(pair[2])
      selection.refresh_locked_squirrel_selections(start + 1)

      assert.equal(pair[2], player().selected)
      assert.equal(pair[2].unit_number, lock().squirrel_unit_number)
    end
  end)

  it("ends when the player points at the entity that they opened", function()
    local chest = spawn_chest(6)
    click(squirrel, start)
    move_cursor_to(chest)
    player().opened = chest

    assert.is_nil(refresh(start + 1))

    assert.equal(chest, player().selected)
    assert.is_nil(selection.squirrel.lock_state(player().index))
  end)

  it("goes on when the player points at another entity than the one that they opened", function()
    local opened = spawn_chest(6)
    local newer = spawn_chest(8)
    click(squirrel, start)
    move_cursor_to(newer)
    player().opened = opened

    assert.equal(squirrel, refresh(start + 1))
    assert.equal(squirrel, player().selected)
  end)

  it("ends when the squirrel is gone", function()
    local chest = spawn_chest(6)
    click(squirrel, start)
    move_cursor_to(chest)
    squirrel.destroy()

    assert.is_nil(refresh(start + 1))

    assert.equal(chest, player().selected)
    assert.is_nil(selection.squirrel.lock_state(player().index))
  end)

  it("does not take anything on another surface for the squirrel", function()
    local other = game.create_surface("squirrel-selection-test-" .. game.tick)
    other_surface = other

    ---@param name string
    ---@param dx number
    ---@return LuaEntity
    local function spawn_there(name, dx)
      local entity = other.create_entity({name = name, position = {x = ORIGIN.x + dx, y = ORIGIN.y}, force = "player"})
      assert.is_not_nil(entity)
      ---@cast entity -?
      return entity
    end

    other.request_to_generate_chunks(ORIGIN, 1)
    other.force_generate_chunk_requests()
    -- One squirrel is older than the selected one, and one is newer.
    local older = spawn_there(constants.names.squirrel, 20)
    local held = spawn_squirrel(12)
    local newer = spawn_there(constants.names.squirrel, -20)
    local chest = spawn_there("wooden-chest", 6)
    local pointed = spawn_there("wooden-chest", -6)

    local found = {} ---@type table<string, LuaEntity|false>
    for name, entity in pairs({older = older, newer = newer, chest = chest}) do
      player().teleport({x = ORIGIN.x + 3, y = ORIGIN.y}, surface())
      click(held, start)
      held.teleport(entity.position)
      player().teleport({x = ORIGIN.x + 3, y = ORIGIN.y}, other)
      move_cursor_to(pointed)
      found[name] = refresh(start + 1) or false
    end

    assert.same({older = false, newer = false, chest = false}, found)
  end)

  it("ignores a player that is gone", function()
    storage.squirrel_selection_locks[99] = {
      surface_index = surface().index,
      expires_tick = start + HOLD,
      next_refresh_tick = start
    }

    selection.squirrel.clear_player(nil)
    assert.is_nil(selection.squirrel.refresh(nil, start))
    selection.refresh_locked_squirrel_selections(start + 1)

    assert.equal(start, storage.squirrel_selection_locks[99].next_refresh_tick)
  end)
end)
