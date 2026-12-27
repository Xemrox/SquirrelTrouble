-- Behavioral tests for scripts/selection/survey.lua: which survey mode applies, the
-- overlay of a survey station, and the exact report that an engineer gets near a
-- powered one.

local constants = require("scripts.constants")
local regions = require("scripts.regions.module")
local scene = require("tests.scene")
local selection = require("scripts.selection.module")

local POSITION = {x = 3600, y = 3000}
local surface = scene.surface

describe("selection survey report", function()
  before_each(function()
    scene.set_up(POSITION)
  end)

  after_each(scene.tear_down)

  it("lists squirrel deaths, rough handling and relocations in the exact report", function()
    regions.note_squirrel_death(surface().index, POSITION, 1, game.tick)
    regions.note_rough_handling(surface().index, POSITION, 1, game.tick)
    regions.note_successful_relocation(surface().index, POSITION, 1, game.tick)

    local printed = {}
    local reader = ({
      surface = surface(),
      print = function(message)
        printed[message[1]] = message
      end
    }) --[[@as LuaPlayer]]
    selection.survey.print_result(reader, {mode = "exact", anchor_position = POSITION})

    local forces = printed["message.squirrel-madness-region-forces"]
    assert.is_table(forces)
    assert.equal(constants.squirrel_death_penalty_per_event, forces[9])
    assert.equal(constants.squirrel_rough_handling_penalty_per_event, forces[10])
    assert.equal(constants.relocation_bonus_per_event, forces[11])
  end)

  it("shows the values of the cluster report on the station panel", function()
    local player = game.players[1]
    ---@param name string
    ---@param x_offset number
    ---@return LuaEntity
    local function spawn(name, x_offset)
      local entity = surface().create_entity({
        name = name,
        position = {x = POSITION.x + x_offset, y = POSITION.y},
        force = player.force
      })
      assert.is_not_nil(entity)
      ---@cast entity -?
      return entity
    end

    local station = spawn(constants.names.survey_station, 0)
    spawn("tree-01", 6)
    spawn(constants.names.nut_tree, 9)
    spawn(constants.names.feeder, -6).get_inventory(defines.inventory.chest).insert({
      name = constants.names.nut,
      count = constants.stocked_feeder_threshold
    })
    spawn(constants.names.feeder, -9)

    selection.survey.show(player, station, game.tick)

    local cluster = regions.get_forest_cluster_report_at_position(surface(), station.position, game.tick)
    local captions = {}
    for _, label in ipairs(player.gui.left["squirrel_madness_survey_station_panel"].children[1].children) do
      captions[label.caption[1]] = label.caption
    end

    selection.survey.clear(player.index)

    ---@param key string
    ---@param index integer
    ---@return string
    local function shown(key, index)
      return tostring(captions["gui.squirrel-madness-survey-panel-" .. key][index])
    end

    assert.is_true(cluster.nut_tree_count >= 1)
    assert.is_true(cluster.feeder_count > cluster.stocked_feeders)
    assert.equal(tostring(cluster.forest_health), shown("health", 2))
    assert.equal(tostring(cluster.squirrel_unrest), shown("unrest", 2))
    assert.equal(tostring(cluster.squirrel_trust), shown("trust", 2))
    assert.equal(tostring(cluster.habitat_pressure), shown("pressure", 2))
    assert.equal(tostring(cluster.tree_count), shown("observed", 2))
    assert.equal(tostring(cluster.nut_tree_count), shown("observed", 3))
    assert.equal(tostring(cluster.stocked_feeders), shown("feeders", 2))
    assert.equal(tostring(cluster.feeder_count), shown("feeders", 3))
    assert.is_not_nil(captions["gui.squirrel-madness-survey-panel-forces"])
  end)
end)

describe("selection survey mode and station overlay", function()
  -- The corner of four regions, so that the place covers them completely.
  local CORNER = {x = 56 * constants.region_tile_span, y = 47 * constants.region_tile_span}
  local technology ---@type LuaTechnology
  local was_researched ---@type boolean

  before_each(function()
    scene.set_up(CORNER)
    technology = game.forces["player"].technologies[constants.technologies.forest_surveying]
    was_researched = technology.researched
    technology.researched = true
  end)

  after_each(function()
    technology.researched = was_researched
    scene.tear_down()
  end)

  ---@param x_offset number?
  ---@param y_offset number?
  ---@param name string? the survey station by default
  ---@return LuaEntity
  local function build(x_offset, y_offset, name)
    local entity = surface().create_entity({
      name = name or constants.names.survey_station,
      position = {x = CORNER.x + (x_offset or 0), y = CORNER.y + (y_offset or 0)},
      force = "player"
    })
    assert.is_not_nil(entity)
    ---@cast entity -?
    return entity
  end

  ---@param player LuaPlayer
  ---@param entity LuaEntity?
  local function select_entity(player, entity)
    player.selected = entity
  end

  -- An engineer at the corner who presses the survey key. Returns the messages in their order.
  ---@return LocalisedString[]
  local function survey_at_corner()
    local messages = {}
    selection.survey.run_for_player(({
      valid = true,
      surface = surface(),
      position = CORNER,
      force = game.forces["player"],
      print = function(message)
        messages[#messages + 1] = message
      end
    }) --[[@as LuaPlayer]])
    return messages
  end

  ---@param messages LocalisedString[]
  ---@return string[]
  local function keys_of(messages)
    local keys = {}
    for index, message in ipairs(messages) do
      keys[index] = message[1]
    end
    return keys
  end

  -- The locale keys and the text between them, as the player reads them.
  ---@param text LocalisedString
  ---@return string
  local function flatten(text)
    if type(text) ~= "table" then
      return tostring(text)
    end
    if text[1] ~= "" then
      return text[1] --[[@as string]]
    end

    local parts = {}
    for index = 2, #text do
      parts[#parts + 1] = flatten(text[index] --[[@as LocalisedString]])
    end
    return table.concat(parts)
  end

  -- Sets the drivers of the region west and east of the corner, south of it. The corner lies in the eastern one.
  ---@param west string[]
  ---@param east string[]
  local function set_drivers(west, east)
    local region = regions.position_to_region_coord(CORNER)
    local trees = constants.survey_cluster_min_tree_count
    scene.set_region_values(region.x - 1, region.y, {tree_count = trees, drivers = west})
    scene.set_region_values(region.x, region.y, {tree_count = trees, drivers = east})
  end

  -- What the station panel shows for a key, for example "forces".
  ---@param station LuaEntity
  ---@param key string
  ---@return table? caption
  local function panel_line(station, key)
    local player = game.players[1]
    selection.survey.show(player, station, game.tick)
    local labels = player.gui.left["squirrel_madness_survey_station_panel"].children[1].children
    local found
    for _, label in ipairs(labels) do
      if type(label.caption) == "table" and label.caption[1] == "gui.squirrel-madness-survey-panel-" .. key then
        found = label.caption
      end
    end
    selection.survey.clear(player.index)
    return found
  end

  ---@return string
  local function drivers_on_panel()
    local line = panel_line(build(), "forces")
    assert.is_table(line)
    ---@cast line -?
    return flatten(line[2] --[[@as LocalisedString]])
  end

  it("uses broad survey mode before any station is available", function()
    local result = remote.call(constants.mod_name, "debug_resolve_survey", surface().index, CORNER.x, CORNER.y)

    assert.is_table(result)
    assert.equal("broad", result.mode)
    assert.is_nil(result.source)
    assert.same(CORNER, result.anchor_position)
    assert.is_false(result.station_powered)
  end)

  it("requires power before a nearby survey station grants exact values", function()
    local station = build()

    local before_power = remote.call(constants.mod_name, "debug_resolve_survey", surface().index, CORNER.x + 2, CORNER.y + 2)
    assert.equal("power-required", before_power.mode)
    assert.equal("nearby", before_power.source)
    assert.same(station.position, before_power.anchor_position)
    assert.is_false(before_power.station_powered)

    station.energy = 60000

    local after_power = remote.call(constants.mod_name, "debug_resolve_survey", surface().index, CORNER.x + 2, CORNER.y + 2)
    assert.equal("exact", after_power.mode)
    assert.equal("nearby", after_power.source)
    assert.same(station.position, after_power.anchor_position)
    assert.is_true(after_power.station_powered)
  end)

  it("anchors exact survey mode to the selected powered station", function()
    local station = build()
    station.energy = 60000

    local result = remote.call(
      constants.mod_name,
      "debug_resolve_survey",
      surface().index,
      CORNER.x + 24,
      CORNER.y + 16,
      station.position.x,
      station.position.y
    )

    assert.equal("exact", result.mode)
    assert.equal("selected", result.source)
    assert.same(station.position, result.anchor_position)
    assert.is_true(result.station_powered)
  end)

  it("shows and clears a station footprint overlay for the selecting player", function()
    local station = build()
    station.energy = 60000
    scene.spawn_forest(constants.survey_cluster_min_tree_count, {x = CORNER.x + 4, y = CORNER.y + 4})

    local shown = remote.call(
      constants.mod_name,
      "debug_show_survey_overlay",
      game.players[1].index,
      surface().index,
      CORNER.x,
      CORNER.y
    )
    local overlay = remote.call(constants.mod_name, "debug_get_survey_overlay_state", game.players[1].index)
    local panel = remote.call(constants.mod_name, "debug_get_survey_panel_state", game.players[1].index)

    assert.is_table(shown)
    assert.is_table(overlay)
    assert.is_table(panel)
    assert.equal(shown.region_count, overlay.region_count)
    assert.equal(constants.survey_station_exact_radius, overlay.exact_radius)
    assert.equal(1, overlay.region_count)
    -- one fill plus one outline per surveyed region, plus the station marker
    assert.equal((overlay.region_count * 2) + 1, overlay.render_count)
    assert.is_true(panel.powered)
    assert.equal(1, panel.region_count)
    assert.equal(constants.survey_cluster_min_tree_count, panel.tree_count)

    -- the overlay must trace the regions the numbers describe, not a station-centred circle
    local rectangles = 0

    for _, render_id in ipairs(overlay.render_ids) do
      local object = rendering.get_object_by_id(render_id)

      assert.is_not_nil(object)

      if object.type == "rectangle" then
        rectangles = rectangles + 1

        local matched_region = false

        for _, member in ipairs(overlay.member_regions) do
          local area = regions.region_area(member.region_x, member.region_y)

          if object.left_top.position.x == area.left_top.x
            and object.left_top.position.y == area.left_top.y
            and object.right_bottom.position.x == area.right_bottom.x
            and object.right_bottom.position.y == area.right_bottom.y
          then
            matched_region = true
          end
        end

        assert.is_true(matched_region)
      else
        -- the only non-rectangle left is the small station marker, never a survey-radius circle
        assert.equal("circle", object.type)
        assert.is_true(object.radius < constants.survey_station_exact_radius)
      end
    end

    assert.equal(overlay.region_count * 2, rectangles)

    assert.is_true(remote.call(constants.mod_name, "debug_clear_survey_overlay", game.players[1].index))
    assert.is_nil(remote.call(constants.mod_name, "debug_get_survey_overlay_state", game.players[1].index))
  end)

  it("names each driver of the surveyed regions once on the panel, separated by commas", function()
    set_drivers({"dense-canopy", "rough-handling"}, {"dense-canopy", "empty-feeders"})

    assert.equal(
      "message.squirrel-madness-driver-dense-canopy"
        .. ", message.squirrel-madness-driver-empty-feeders"
        .. ", message.squirrel-madness-driver-rough-handling",
      drivers_on_panel()
    )
  end)

  it("says on the panel that no driver stands out", function()
    set_drivers({}, {})

    assert.equal("message.squirrel-madness-no-dominant-forces", drivers_on_panel())
  end)

  it("names the drivers of the region in the rough report, separated by commas", function()
    set_drivers({}, {"dense-canopy", "empty-feeders", "rough-handling"})

    assert.equal(
      "message.squirrel-madness-driver-dense-canopy"
        .. ", message.squirrel-madness-driver-empty-feeders"
        .. ", message.squirrel-madness-driver-rough-handling",
      flatten(survey_at_corner()[2][2] --[[@as LocalisedString]])
    )
  end)

  it("shows on the panel whether the station has power", function()
    local station = build()
    assert.is_nil(panel_line(station, "status-working"))
    assert.is_not_nil(panel_line(station, "status-unpowered"))

    station.energy = 60000

    assert.is_not_nil(panel_line(station, "status-working"))
    assert.is_nil(panel_line(station, "status-unpowered"))
  end)

  it("gives a rough report and names the station as the way to exact values", function()
    assert.same({
      "message.squirrel-madness-region-broad-report",
      "message.squirrel-madness-region-broad-forces",
      "message.squirrel-madness-survey-exact-hint"
    }, keys_of(survey_at_corner()))
  end)

  it("gives a rough report and asks for power when the station has none", function()
    build()

    assert.same({
      "message.squirrel-madness-region-broad-report",
      "message.squirrel-madness-region-broad-forces",
      "message.squirrel-madness-survey-power-required"
    }, keys_of(survey_at_corner()))
  end)

  it("gives only the exact report when the station has power", function()
    build().energy = 60000

    assert.same({
      "message.squirrel-madness-cluster-report",
      "message.squirrel-madness-region-factors",
      "message.squirrel-madness-region-forces"
    }, keys_of(survey_at_corner()))
  end)

  it("uses the nearest of several stations", function()
    build(-15, 0)
    local nearest = build(4, 0)
    build(15, 0)

    local request = selection.survey.resolve_request(game.forces["player"], surface(), CORNER, nil)

    assert.equal(nearest, request.station)
  end)

  it("ignores stations beyond its range on every side", function()
    local beyond = constants.survey_station_exact_radius + 4
    for _, offset in ipairs({{-beyond, 0}, {beyond, 0}, {0, -beyond}, {0, beyond}}) do
      local station = build(offset[1], offset[2])
      assert.equal("broad", selection.survey.resolve_request(game.forces["player"], surface(), CORNER, nil).mode)
      station.destroy()
    end
  end)

  it("does not take another machine with power for a station", function()
    -- One name before and one after the name of the station in the alphabet.
    for index, name in ipairs({"accumulator", "radar"}) do
      local machine = build(index * 6, 0, name)
      machine.energy = 1000
      assert.is_true(machine.energy > 0)

      assert.is_false(selection.survey.is_powered_station(machine))
      assert.equal("broad", selection.survey.resolve_request(game.forces["player"], surface(), CORNER, machine).mode)
    end
  end)

  it("shows no station panel for another selected machine", function()
    local player = game.players[1]
    local machine = build(0, 0, "accumulator")
    select_entity(player, machine)
    assert.equal(machine, player.selected)

    local current = selection.survey.current(player)
    select_entity(player, nil)

    assert.is_nil(current)
  end)

  it("does not fail without a player", function()
    selection.survey.run_for_player(nil)
    selection.survey.run_for_player(({
      valid = false,
      surface = surface(),
      position = CORNER,
      force = game.forces["player"],
      print = function()
        error("a player who left the game gets no report")
      end
    }) --[[@as LuaPlayer]])
  end)
end)
