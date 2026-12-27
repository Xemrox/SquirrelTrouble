-- Behavioral tests for scripts/debug/module.lua. All of them call the commands of
-- the debug remote: on squirrels in a small forest, on places and players that do
-- not exist, and on the lists that a playtest reads. The remote has no player as
-- the cause of a squirrel's death.

local constants = require("scripts.constants")
local habitat = require("scripts.habitat.module")
local regions = require("scripts.regions.module")
local scene = require("tests.scene")
local selection = require("scripts.selection.module")
local squirrels = require("scripts.squirrels.module")

local ORIGIN = {x = 3000, y = 2800}
-- No surface has these indexes: one is below and one is above every real index.
local LOWER_SURFACE_INDEX = 0
local MISSING_SURFACE_INDEX = 9999
-- Factorio visits keys above 1024 in the order they were added.
local HIGH_ID = 5000
local surface = scene.surface

---@return LuaPlayer
local function player()
  return game.players[1]
end

---@return integer
local function missing_player_index()
  return #game.players + 1
end

---@param command string
---@param ... any
---@return any
local function call(command, ...)
  return remote.call(constants.mod_name, command, ...)
end

---@param name string
---@param x_offset number
---@return LuaEntity
local function build(name, x_offset)
  local entity = surface().create_entity({
    name = name,
    position = {x = ORIGIN.x + x_offset, y = ORIGIN.y},
    force = "player"
  })
  assert.is_not_nil(entity)
  ---@cast entity -?
  return entity
end

local function spawn_squirrel_in_forest()
  scene.spawn_forest(18, ORIGIN)
  local squirrel_id = remote.call(constants.mod_name, "debug_spawn_squirrel", surface().index, ORIGIN.x + 6, ORIGIN.y) --[[@as integer]]
  local entity = squirrels.entity_for_squirrel_id(squirrel_id)
  assert.is_not_nil(entity)
  return squirrel_id, entity
end

---@param position MapPosition
---@return RegionReport
local function fresh_region_report(position)
  return regions.get_region_report_at_position(surface(), position, {fresh = true})
end

---@param position MapPosition
---@return SquirrelState
local function squirrel_state_at(position)
  return remote.call(constants.mod_name, "debug_squirrel_state_at_position", surface().index, position.x, position.y) --[[@as SquirrelState]]
end

describe("debug remote", function()
  before_each(function()
    scene.set_up(ORIGIN)
  end)

  after_each(scene.tear_down)

  it("counts one squirrel death, starts grief and records no incident when the debug remote kills a squirrel", function()
    local squirrel_id, entity = spawn_squirrel_in_forest()
    local position = entity.position
    assert.equal(0, fresh_region_report(position).recent_squirrel_deaths)
    assert.are_not.equal("grieving", squirrel_state_at(position))

    assert.is_true(remote.call(constants.mod_name, "debug_kill_squirrel", squirrel_id))

    assert.is_nil(squirrels.entity_for_squirrel_id(squirrel_id))
    assert.equal(1, fresh_region_report(position).recent_squirrel_deaths)
    assert.equal("grieving", squirrel_state_at(position))
    assert.equal(0, #remote.call(constants.mod_name, "debug_get_squirrel_incidents", surface().index))
  end)

  it("exposes remote/debug inspection for squirrel state and local nuisance actions", function()
    local squirrel_id = spawn_squirrel_in_forest()
    local report = remote.call(constants.mod_name, "debug_get_squirrel_report", surface().index)

    assert.is_number(squirrel_id)
    assert.equal(1, #report.squirrels)
    assert.equal(squirrel_id, report.squirrels[1].squirrel_id)
    assert.is_string(report.squirrels[1].state)
    assert.is_string(report.squirrels[1].mode)
    assert.is_table(report.squirrels[1].position)
  end)

  it("starts the fear of a squirrel at the tick that the debug command for a step gets", function()
    local squirrel_id, entity = spawn_squirrel_in_forest()
    local tick = game.tick + 600

    remote.call(constants.mod_name, "debug_handle_player_step", game.players[1].index, entity.position.x, entity.position.y, tick)

    assert.equal(tick + constants.squirrel_fear_duration, squirrels.snapshot(squirrel_id).fear_until_tick)
  end)

  it("ignores a step of a player that does not exist", function()
    local squirrel_id, entity = spawn_squirrel_in_forest()

    remote.call(constants.mod_name, "debug_handle_player_step", #game.players + 1, entity.position.x, entity.position.y)

    assert.are_not.equal("flee", squirrels.snapshot(squirrel_id).mode)
  end)

  it("can clear all squirrels on a surface in one debug call", function()
    spawn_squirrel_in_forest()
    remote.call(constants.mod_name, "debug_force_region_squirrels", surface().index, ORIGIN.x + 10, ORIGIN.y)

    local before = remote.call(constants.mod_name, "debug_get_squirrel_report", surface().index)
    local destroyed = remote.call(constants.mod_name, "debug_clear_surface_squirrels", surface().index)
    local after = remote.call(constants.mod_name, "debug_get_squirrel_report", surface().index)

    assert.is_true(#before.squirrels >= 2)
    assert.equal(#before.squirrels, destroyed)
    assert.equal(0, #after.squirrels)
  end)

  describe("without the surface, the player or the entity", function()
    local overlay_enabled = constants.debug_squirrel_selection_overlay

    before_each(function()
      -- Without this option, the command for the squirrel overlay always returns nothing.
      constants.debug_squirrel_selection_overlay = true
    end)

    after_each(function()
      constants.debug_squirrel_selection_overlay = overlay_enabled
    end)

    for _, command in ipairs({
      "get_region_at_position",
      "debug_resolve_survey",
      "debug_get_survey_station_state",
      "debug_get_survey_cluster",
      "force_recompute_at_position",
      "get_region_by_coord",
      "debug_find_relocation_destination"
    }) do
      it("returns nothing for a surface that does not exist: " .. command, function()
        assert.is_nil(call(command, MISSING_SURFACE_INDEX, 0, 0))
      end)
    end

    it("seeds and spawns nothing on a surface that does not exist", function()
      assert.equal(0, call("seed_nut_trees_in_area", MISSING_SURFACE_INDEX, 0, 0, 32, 32))
      assert.equal(0, call("debug_seed_squirrel_chunk", MISSING_SURFACE_INDEX, 0, 0))
      assert.equal(0, call("ensure_starting_grove", MISSING_SURFACE_INDEX))
      assert.equal(0, call("debug_force_region_squirrels", MISSING_SURFACE_INDEX, 0, 0))
    end)

    for command, entity_name in pairs({
      debug_show_survey_overlay = constants.names.survey_station,
      debug_show_squirrel_overlay = constants.names.squirrel,
      debug_show_squirrel_panel = constants.names.squirrel,
      debug_show_feeder_overlay = constants.names.feeder
    }) do
      it("shows nothing without a player, a surface or an entity: " .. command, function()
        local position = build(entity_name, 0).position

        assert.is_nil(call(command, missing_player_index(), surface().index, position.x, position.y))
        assert.is_nil(call(command, player().index, MISSING_SURFACE_INDEX, position.x, position.y))
        assert.is_nil(call(command, player().index, surface().index, position.x + 10, position.y))
      end)
    end

    it("does nothing with a squirrel that does not exist", function()
      local squirrel_id, entity = spawn_squirrel_in_forest()

      assert.is_nil(call("debug_relocate_squirrel", squirrel_id + 1))
      assert.is_false(call("debug_kill_squirrel", squirrel_id + 1))
      assert.is_true(entity.valid)
    end)

    it("finds no selection of a player that does not exist", function()
      assert.is_nil(call("debug_refresh_player_selection", missing_player_index()))
    end)
  end)

  describe("survey and region commands", function()
    it("ignores a selected station with only one coordinate", function()
      local result = call("debug_resolve_survey", surface().index, ORIGIN.x, ORIGIN.y, ORIGIN.x)

      assert.same(ORIGIN, result.anchor_position)
      assert.is_false(result.station_powered)
    end)

    it("tells the energy of a survey station, and nothing where no station is", function()
      local station = build(constants.names.survey_station, 0)
      station.energy = 0
      assert.same({energy = 0, powered = false}, call("debug_get_survey_station_state", surface().index, ORIGIN.x, ORIGIN.y))

      station.energy = 1000
      assert.same({energy = 1000, powered = true}, call("debug_get_survey_station_state", surface().index, ORIGIN.x, ORIGIN.y))

      assert.is_nil(call("debug_get_survey_station_state", surface().index, ORIGIN.x + 10, ORIGIN.y))
    end)

    it("reports the whole forest around a position, and one region by its coordinates", function()
      -- The corner of four regions, so that the place covers them completely.
      local corner = {x = 47 * constants.region_tile_span, y = 44 * constants.region_tile_span}
      scene.set_up(corner)
      -- The border between two regions divides these trees: 6 in the west and 12 in the east. No tree
      -- stands on the border, because both regions would count it.
      local origin = {x = corner.x - 6, y = corner.y - 14}
      scene.spawn_forest(18, origin)
      local west = regions.position_to_region_coord(origin)

      local cluster = call("debug_get_survey_cluster", surface().index, origin.x, origin.y)

      assert.same({
        {region_x = west.x, region_y = west.y},
        {region_x = west.x + 1, region_y = west.y}
      }, cluster.member_regions)
      assert.equal(18, cluster.tree_count)
      assert.equal(6, call("get_region_by_coord", surface().index, west.x, west.y).tree_count)
      assert.equal(12, call("get_region_by_coord", surface().index, west.x + 1, west.y).tree_count)
    end)

    it("queues the regions around a player who did not move, unless the caller does not force it", function()
      call("debug_enqueue_active_regions")
      storage.region_refresh_queue = {}
      storage.region_refresh_enqueued = {}

      assert.equal(0, call("debug_enqueue_active_regions", false))
      assert.is_true(call("debug_enqueue_active_regions") > 0)
    end)
  end)

  it("recovers a harvested nut tree at once and counts it", function()
    local nut_tree = build(constants.names.nut_tree, 0)
    local position = nut_tree.position
    assert.is_true(habitat.harvest_nut_tree(nut_tree))
    nut_tree.destroy()
    habitat.resolve_pending_replacements(game.tick + 1, surface().index)
    assert.is_nil(surface().find_entity(constants.names.nut_tree, position))

    assert.equal(1, call("force_recover_all_harvested_nut_trees", surface().index))

    assert.is_not_nil(surface().find_entity(constants.names.nut_tree, position))
  end)

  it("tells which item a squirrel wants more", function()
    assert.is_true(call("debug_squirrel_item_desirability", constants.names.nut) > call("debug_squirrel_item_desirability", "iron-plate"))
    assert.equal(0, call("debug_squirrel_item_desirability", "no-such-item"))
  end)

  describe("lists", function()
    ---@param entries {incident_id: integer}[]
    ---@return integer[]
    local function incident_ids(entries)
      local ids = {}
      for _, entry in ipairs(entries) do
        ids[#ids + 1] = entry.incident_id
      end
      return ids
    end

    ---@param incident_id integer
    ---@param surface_index integer
    local function add_incident(incident_id, surface_index)
      storage.squirrel_incidents[incident_id] = {incident_id = incident_id, surface_index = surface_index}
    end

    it("lists the incidents of the chosen surface by id, or of all surfaces", function()
      add_incident(HIGH_ID + 4, surface().index)
      add_incident(HIGH_ID + 2, surface().index)
      add_incident(HIGH_ID + 5, LOWER_SURFACE_INDEX)
      add_incident(HIGH_ID + 3, surface().index)
      add_incident(HIGH_ID + 1, MISSING_SURFACE_INDEX)

      assert.same(
        {HIGH_ID + 2, HIGH_ID + 3, HIGH_ID + 4},
        incident_ids(call("debug_get_squirrel_incidents", surface().index))
      )
      assert.same(
        {HIGH_ID + 1, HIGH_ID + 2, HIGH_ID + 3, HIGH_ID + 4, HIGH_ID + 5},
        incident_ids(call("debug_get_squirrel_incidents"))
      )
    end)

    it("lists the feedback of the chosen player, or of all players", function()
      for incident_id, player_index in ipairs({1, 2, 3}) do
        storage.squirrel_retaliation_feedback[incident_id] = {
          kind = "death-site-pin",
          player_index = player_index,
          incident_id = incident_id,
          expires_tick = game.tick + 100
        }
      end

      assert.same({2}, incident_ids(call("debug_get_retaliation_feedback", 2)))
      assert.same({1, 2, 3}, incident_ids(call("debug_get_retaliation_feedback")))
    end)
  end)

  describe("selection commands", function()
    before_each(function()
      player().teleport({x = ORIGIN.x, y = ORIGIN.y - 6}, surface())
    end)

    after_each(function()
      player().selected = nil
      selection.reset()
      player().teleport({x = 0, y = 0}, surface())
    end)

    it("names the selected entity also when it is not a squirrel", function()
      local chest = build("wooden-chest", 0)
      player().selected = chest

      assert.same({
        name = "wooden-chest",
        unit_number = chest.unit_number,
        surface_index = surface().index
      }, call("debug_refresh_player_selection", player().index))
    end)

    it("locks a selected squirrel from the given tick, or from the current tick", function()
      local _, entity = spawn_squirrel_in_forest()
      player().selected = entity
      local later = game.tick + 600

      for _, case in ipairs({{expected = game.tick}, {given = later, expected = later}}) do
        selection.squirrel.clear_lock(player().index)
        call("debug_refresh_player_selection", player().index, case.given)

        local lock = call("debug_get_squirrel_selection_lock", player().index)
        assert.equal(case.expected, lock.next_refresh_tick)
        assert.equal(case.expected + constants.squirrel_selection_hold_ticks, lock.expires_tick)
      end
    end)

    it("has no squirrel overlay when only the panel is there", function()
      local _, entity = spawn_squirrel_in_forest()

      local shown = call("debug_show_squirrel_panel", player().index, surface().index, entity.position.x, entity.position.y)

      assert.equal(0, shown.render_count)
      assert.is_not_nil(call("debug_get_squirrel_panel_state", player().index))
      assert.is_nil(call("debug_get_squirrel_overlay_state", player().index))
    end)

    it("confirms that it refreshed the locked selections", function()
      assert.is_true(call("debug_refresh_locked_squirrel_selections"))
    end)
  end)
end)
