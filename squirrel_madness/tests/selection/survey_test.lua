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

  ---@return LuaEntity
  local function build_station()
    local station = surface().create_entity({
      name = constants.names.survey_station,
      position = CORNER,
      force = "player"
    })
    assert.is_not_nil(station)
    ---@cast station -?
    return station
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
    local station = build_station()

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
    local station = build_station()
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
    local station = build_station()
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
end)
