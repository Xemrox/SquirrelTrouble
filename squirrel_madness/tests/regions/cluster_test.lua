-- Behavioral tests for scripts/regions/cluster.lua. The cluster builder does a
-- flood-fill over candidate regions around a survey anchor and aggregates a
-- weighted report. We place real forest entities so regions become genuine
-- cluster candidates, then assert the flood-fill membership, aggregation totals,
-- bounds, and the single-region fallback when no region qualifies.

local cluster = require("scripts.regions.cluster")
local factors = require("scripts.regions.factors")
local regions = require("scripts.regions.module")
local constants = require("scripts.constants")
local scene = require("tests.scene")

local surface = scene.surface
local SPAN = constants.region_tile_span
-- Region 20,20 anchored well clear of the other tests.
-- The anchor sits one tile inside the +x edge of region 20 so the survey
-- station's exact radius spills into region 21, letting the flood-fill reach it;
-- floor((21*SPAN - 1) / SPAN) is still 20, so the anchor resolves to region 20.
local ANCHOR_REGION_X, ANCHOR_REGION_Y = 20, 20
local ANCHOR_POSITION = {
  x = ((ANCHOR_REGION_X + 1) * SPAN) - 1,
  y = (ANCHOR_REGION_Y * SPAN) + (SPAN / 2)
}
-- The border between the anchor region and its neighbour, so that the place covers both.
local CLUSTER_PLACE = {x = (ANCHOR_REGION_X + 1) * SPAN, y = ANCHOR_POSITION.y}
local FAR_REGION_X = ANCHOR_REGION_X + 3
local FAR_PLACE = {x = (FAR_REGION_X * SPAN) + (SPAN / 2), y = ANCHOR_POSITION.y}

---@param region_x integer
---@param region_y integer
---@param count integer
local function plant_in_region(region_x, region_y, count)
  scene.spawn_forest(count, {x = (region_x * SPAN) + (SPAN / 2), y = (region_y * SPAN) + (SPAN / 2)})
end

describe("regions.cluster submodule", function()
  before_each(function()
    scene.set_up(CLUSTER_PLACE, FAR_PLACE)
  end)

  after_each(scene.tear_down)

  it("returns a single-region report when no region qualifies as a candidate", function()
    -- a couple of trees, below survey_cluster_min_tree_count
    plant_in_region(ANCHOR_REGION_X, ANCHOR_REGION_Y, 2)

    local report = cluster.build_forest_cluster(surface(), ANCHOR_POSITION, 1000)

    assert.equal("cluster", report.scope)
    assert.equal(1, report.region_count)
    assert.equal(1, #report.member_regions)
    assert.equal(ANCHOR_REGION_X, report.anchor_region_x)
    assert.equal(ANCHOR_REGION_Y, report.anchor_region_y)
  end)

  it("aggregates a single dense candidate region into the cluster report", function()
    local tree_count = constants.survey_cluster_min_tree_count + 4
    plant_in_region(ANCHOR_REGION_X, ANCHOR_REGION_Y, tree_count)

    local report = cluster.build_forest_cluster(surface(), ANCHOR_POSITION, 1000)

    assert.equal(1, report.region_count)
    assert.equal(tree_count, report.tree_count)
    assert.is_true(report.forest_health > 0)
    -- band classifications are derived from the weighted metrics
    assert.is_string(report.forest_health_band)
    assert.is_string(report.habitat_pressure_band)
    -- bounds collapse to the single member region
    assert.equal(ANCHOR_REGION_X, report.bounds.min_region_x)
    assert.equal(ANCHOR_REGION_X, report.bounds.max_region_x)
  end)

  it("reports every factor of a region for the cluster too", function()
    plant_in_region(ANCHOR_REGION_X, ANCHOR_REGION_Y, constants.survey_cluster_min_tree_count + 4)
    regions.note_squirrel_death(surface().index, ANCHOR_POSITION, 1, 1000)

    local cluster_report = cluster.build_forest_cluster(surface(), ANCHOR_POSITION, 1000)
    local region_report = regions.get_region_report_by_coord(surface(), ANCHOR_REGION_X, ANCHOR_REGION_Y)

    assert.equal(1, cluster_report.region_count)
    assert.is_true(region_report.squirrel_death_penalty > 0)
    for _, factor in ipairs(factors.list) do
      local name = factor.report_name or factor.name
      assert.is_number(region_report[name])
      assert.equal(region_report[name], cluster_report[name])
    end
  end)

  it("weights the averages by the forest mass of each region", function()
    plant_in_region(ANCHOR_REGION_X, ANCHOR_REGION_Y, 8)
    plant_in_region(ANCHOR_REGION_X + 1, ANCHOR_REGION_Y, 16)

    local report = cluster.build_forest_cluster(surface(), ANCHOR_POSITION, 1000)

    assert.equal(2, report.region_count)
    assert.equal(24, report.tree_count)
    -- canopy 11 with 8 trees and canopy 22 with 16 trees
    assert.equal(18, report.canopy_score)
  end)

  it("flood-fills across adjacent candidate regions and sums their trees", function()
    local per_region = constants.survey_cluster_min_tree_count + 2
    plant_in_region(ANCHOR_REGION_X, ANCHOR_REGION_Y, per_region)
    plant_in_region(ANCHOR_REGION_X + 1, ANCHOR_REGION_Y, per_region)

    local report = cluster.build_forest_cluster(surface(), ANCHOR_POSITION, 1000)

    assert.is_true(report.region_count >= 2)
    assert.is_true(report.tree_count >= per_region * 2)
    assert.is_true(report.bounds.max_region_x > report.bounds.min_region_x)
    -- member regions are sorted by (region_x, region_y)
    for index = 2, #report.member_regions do
      local previous = report.member_regions[index - 1]
      local current = report.member_regions[index]
      if previous.region_x == current.region_x then
        assert.is_true(previous.region_y < current.region_y)
      else
        assert.is_true(previous.region_x < current.region_x)
      end
    end
  end)

  it("does not pull in dense regions outside the survey station radius", function()
    local per_region = constants.survey_cluster_min_tree_count + 2
    plant_in_region(ANCHOR_REGION_X, ANCHOR_REGION_Y, per_region)
    -- a dense region three regions away can never intersect the station circle:
    -- the radius reach (2 * survey_station_exact_radius) is less than one region span.
    plant_in_region(FAR_REGION_X, ANCHOR_REGION_Y, per_region)

    local report = cluster.build_forest_cluster(surface(), ANCHOR_POSITION, 1000)

    -- the distant grove is excluded; the cluster never reaches region X+3
    assert.is_true(report.bounds.max_region_x < FAR_REGION_X)
    for _, member in ipairs(report.member_regions) do
      assert.is_true(member.region_x < FAR_REGION_X)
    end
  end)

  it("aggregates adjacent forest regions into a single exact survey cluster", function()
    local station_position = {
      x = ((ANCHOR_REGION_X + 1) * SPAN) - 12,
      y = (ANCHOR_REGION_Y * SPAN) + 32
    }
    local station = surface().create_entity({
      name = constants.names.survey_station,
      position = station_position,
      force = game.forces.player
    })

    assert.is_not_nil(station)
    station.energy = 60000

    plant_in_region(ANCHOR_REGION_X, ANCHOR_REGION_Y, constants.survey_cluster_min_tree_count)
    plant_in_region(ANCHOR_REGION_X + 1, ANCHOR_REGION_Y, constants.survey_cluster_min_tree_count)

    local report = remote.call(constants.mod_name, "debug_get_survey_cluster", surface().index, station_position.x, station_position.y)

    assert.is_table(report)
    assert.equal("cluster", report.scope)
    assert.equal(2, report.region_count)
    assert.equal(constants.survey_cluster_min_tree_count * 2, report.tree_count)
    assert.same({
      {region_x = ANCHOR_REGION_X, region_y = ANCHOR_REGION_Y},
      {region_x = ANCHOR_REGION_X + 1, region_y = ANCHOR_REGION_Y}
    }, report.member_regions)
  end)

  it("keeps exact survey clusters local to the selected station", function()
    local station_position = {
      x = ((ANCHOR_REGION_X + 1) * SPAN) - 12,
      y = (ANCHOR_REGION_Y * SPAN) + 32
    }
    local station = surface().create_entity({
      name = constants.names.survey_station,
      position = station_position,
      force = game.forces.player
    })

    assert.is_not_nil(station)
    station.energy = 60000

    plant_in_region(ANCHOR_REGION_X, ANCHOR_REGION_Y, constants.survey_cluster_min_tree_count)
    plant_in_region(ANCHOR_REGION_X + 1, ANCHOR_REGION_Y, constants.survey_cluster_min_tree_count)
    plant_in_region(ANCHOR_REGION_X + 2, ANCHOR_REGION_Y, constants.survey_cluster_min_tree_count)

    local report = remote.call(constants.mod_name, "debug_get_survey_cluster", surface().index, station_position.x, station_position.y)

    assert.is_table(report)
    assert.equal(2, report.region_count)
    assert.same({
      {region_x = ANCHOR_REGION_X, region_y = ANCHOR_REGION_Y},
      {region_x = ANCHOR_REGION_X + 1, region_y = ANCHOR_REGION_Y}
    }, report.member_regions)
  end)
end)
