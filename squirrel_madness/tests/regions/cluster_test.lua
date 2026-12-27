-- Behavioral tests for scripts/regions/cluster.lua. The cluster builder does a
-- flood-fill over candidate regions around a survey anchor and aggregates a
-- weighted report. The first tests place real forest entities so regions become
-- genuine cluster candidates, and show that the region values and the cluster fit
-- together. The others set the values of the regions, and check where a cluster
-- starts, which regions belong to it, and how the report describes them.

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
local FAR_REGION_X = ANCHOR_REGION_X + 2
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
    -- the fewest trees that make a region a candidate
    local per_region = constants.survey_cluster_min_tree_count
    plant_in_region(ANCHOR_REGION_X, ANCHOR_REGION_Y, per_region)
    plant_in_region(ANCHOR_REGION_X + 1, ANCHOR_REGION_Y, per_region)

    local report = cluster.build_forest_cluster(surface(), ANCHOR_POSITION, 1000)

    assert.equal("cluster", report.scope)
    assert.equal(2, report.region_count)
    assert.equal(per_region * 2, report.tree_count)
    assert.is_true(report.bounds.max_region_x > report.bounds.min_region_x)
    -- member regions are sorted by (region_x, region_y)
    assert.same({
      {region_x = ANCHOR_REGION_X, region_y = ANCHOR_REGION_Y},
      {region_x = ANCHOR_REGION_X + 1, region_y = ANCHOR_REGION_Y}
    }, report.member_regions)
  end)

  it("does not pull in dense regions outside the survey station radius", function()
    local per_region = constants.survey_cluster_min_tree_count + 2
    plant_in_region(ANCHOR_REGION_X, ANCHOR_REGION_Y, per_region)
    plant_in_region(ANCHOR_REGION_X + 1, ANCHOR_REGION_Y, per_region)
    -- a dense region behind the neighbour can never intersect the station circle:
    -- the radius reach (2 * survey_station_exact_radius) is less than one region span.
    plant_in_region(FAR_REGION_X, ANCHOR_REGION_Y, per_region)

    local report = cluster.build_forest_cluster(surface(), ANCHOR_POSITION, 1000)

    -- the distant grove is excluded, although it touches a member of the cluster
    assert.equal(2, report.region_count)
    assert.is_true(report.bounds.max_region_x < FAR_REGION_X)
    assert.same({
      {region_x = ANCHOR_REGION_X, region_y = ANCHOR_REGION_Y},
      {region_x = ANCHOR_REGION_X + 1, region_y = ANCHOR_REGION_Y}
    }, report.member_regions)
  end)
end)

describe("choice of the regions in a survey cluster", function()
  local STATION_REGION_X, STATION_REGION_Y = 20, 24
  local AREA = regions.region_area(STATION_REGION_X, STATION_REGION_Y)
  local RANGE = constants.survey_station_exact_radius
  local ENOUGH = constants.survey_cluster_min_tree_count

  -- The corners are 1 tile away from both borders, so four regions are in range.
  local CENTER = {x = AREA.left_top.x + (SPAN / 2), y = AREA.left_top.y + (SPAN / 2)}
  local NORTH_WEST = {x = AREA.left_top.x + 1, y = AREA.left_top.y + 1}
  local NORTH_EAST = {x = AREA.right_bottom.x - 1, y = AREA.left_top.y + 1}
  local SOUTH_WEST = {x = AREA.left_top.x + 1, y = AREA.right_bottom.y - 1}
  local SOUTH_EAST = {x = AREA.right_bottom.x - 1, y = AREA.right_bottom.y - 1}

  -- dx and dy are the distance from the region of the station.
  ---@param dx integer
  ---@param dy integer
  ---@param tree_count integer
  ---@param drivers string[]?
  local function set_forest(dx, dy, tree_count, drivers)
    scene.set_region_values(STATION_REGION_X + dx, STATION_REGION_Y + dy, {
      tree_count = tree_count,
      drivers = drivers or {}
    })
  end

  -- Sets the region of the station and all regions up to two regions away.
  ---@param tree_count integer
  local function set_all_forests(tree_count)
    for dx = -2, 2 do
      for dy = -2, 2 do
        set_forest(dx, dy, tree_count)
      end
    end
  end

  -- A station in the north-west corner of its region is farther away from these neighbours than from any other.
  local function set_forests_in_the_south_east()
    set_forest(1, 0, ENOUGH)
    set_forest(0, 1, ENOUGH)
    set_forest(1, 1, ENOUGH)
  end

  ---@param station_position MapPosition
  ---@return ClusterReport
  local function survey(station_position)
    return cluster.build_forest_cluster(surface(), station_position, game.tick)
  end

  -- The region where the cluster starts, as {dx, dy}.
  ---@param report ClusterReport
  ---@return integer[]
  local function start_of(report)
    return {report.seed_region_x - STATION_REGION_X, report.seed_region_y - STATION_REGION_Y}
  end

  -- The members as {dx, dy}, in the order of the report.
  ---@param report ClusterReport
  ---@return integer[][]
  local function members_of(report)
    local members = {}
    for index, member in ipairs(report.member_regions) do
      members[index] = {member.region_x - STATION_REGION_X, member.region_y - STATION_REGION_Y}
    end
    assert.equal(#members, report.region_count)
    return members
  end

  before_each(function()
    scene.set_up()
    -- Natural trees and the trees of other tests must not join the cluster.
    set_all_forests(0)
  end)

  after_each(scene.tear_down)

  it("starts at the region of the station when a neighbour has more forest", function()
    set_forest(0, 0, ENOUGH)
    set_forest(1, 0, ENOUGH + 10)

    assert.same({0, 0}, start_of(survey(SOUTH_EAST)))
  end)

  it("starts at a direct neighbour when a diagonal one has more forest", function()
    set_forest(1, 0, ENOUGH)
    set_forest(1, 1, ENOUGH + 10)

    local report = survey(SOUTH_EAST)

    assert.same({1, 0}, start_of(report))
    assert.same({{1, 0}, {1, 1}}, members_of(report))
  end)

  it("starts at the region with more forest when two are at the same distance", function()
    set_forest(0, 1, ENOUGH)
    set_forest(1, 0, ENOUGH + 1)
    assert.same({1, 0}, start_of(survey(SOUTH_EAST)))

    set_forest(0, 1, ENOUGH + 2)
    assert.same({0, 1}, start_of(survey(SOUTH_EAST)))
  end)

  it("starts at the western region when distance and forest are equal", function()
    set_forest(0, 1, ENOUGH)
    set_forest(1, 0, ENOUGH)
    assert.same({0, 1}, start_of(survey(SOUTH_EAST)))

    set_forest(-1, 0, ENOUGH)
    assert.same({-1, 0}, start_of(survey(SOUTH_WEST)))
  end)

  it("does not start at a forest beyond the range of the station", function()
    set_forest(0, 0, ENOUGH - 1)
    set_forests_in_the_south_east()

    local report = survey(NORTH_WEST)

    assert.same({0, 0}, start_of(report))
    assert.same({{0, 0}}, members_of(report))
  end)

  it("covers only the region of the station when no region has enough forest", function()
    set_all_forests(ENOUGH - 1)
    set_forest(0, 0, 0)

    local report = survey(SOUTH_EAST)

    assert.same({0, 0}, start_of(report))
    assert.same({{0, 0}}, members_of(report))
  end)

  it("contains no neighbour when none is within the range of the station", function()
    set_forest(0, 0, ENOUGH)
    set_forests_in_the_south_east()

    assert.same({{0, 0}}, members_of(survey(NORTH_WEST)))
  end)

  -- at is the station position when the border to the neighbour is as far away as the range,
  -- and away is one step away from this border.
  for name, case in pairs({
    west = {
      at = {x = AREA.left_top.x + RANGE, y = CENTER.y}, away = {1, 0}, neighbour = {-1, 0},
      members = {{-1, 0}, {0, 0}}
    },
    east = {
      at = {x = AREA.right_bottom.x - RANGE, y = CENTER.y}, away = {-1, 0}, neighbour = {1, 0},
      members = {{0, 0}, {1, 0}}
    },
    north = {
      at = {x = CENTER.x, y = AREA.left_top.y + RANGE}, away = {0, 1}, neighbour = {0, -1},
      members = {{0, -1}, {0, 0}}
    },
    south = {
      at = {x = CENTER.x, y = AREA.right_bottom.y - RANGE}, away = {0, -1}, neighbour = {0, 1},
      members = {{0, 0}, {0, 1}}
    }
  }) do
    it("contains the neighbour in the " .. name .. " up to the range of the station", function()
      set_forest(0, 0, ENOUGH)
      set_forest(case.neighbour[1], case.neighbour[2], ENOUGH)

      assert.same(case.members, members_of(survey(case.at)))
      assert.same({{0, 0}}, members_of(survey({x = case.at.x + case.away[1], y = case.at.y + case.away[2]})))
    end)
  end

  for name, case in pairs({
    ["north-west"] = {station = NORTH_WEST, members = {{-1, -1}, {-1, 0}, {0, -1}, {0, 0}}},
    ["north-east"] = {station = NORTH_EAST, members = {{0, -1}, {0, 0}, {1, -1}, {1, 0}}},
    ["south-west"] = {station = SOUTH_WEST, members = {{-1, 0}, {-1, 1}, {0, 0}, {0, 1}}},
    ["south-east"] = {station = SOUTH_EAST, members = {{0, 0}, {0, 1}, {1, 0}, {1, 1}}}
  }) do
    it("lists the regions around the " .. name .. " corner from west to east, then from north to south", function()
      set_all_forests(ENOUGH)

      assert.same(case.members, members_of(survey(case.station)))
    end)
  end

  it("contains a forest that touches the first one only at a corner", function()
    set_forest(0, 0, ENOUGH)
    set_forest(1, 1, ENOUGH)

    assert.same({{0, 0}, {1, 1}}, members_of(survey(SOUTH_EAST)))
  end)

  for name, case in pairs({
    west = {station = NORTH_WEST, neighbour = {-1, 0}, borders = {west = -1, east = 0, north = 0, south = 0}},
    east = {station = SOUTH_EAST, neighbour = {1, 0}, borders = {west = 0, east = 1, north = 0, south = 0}},
    north = {station = NORTH_WEST, neighbour = {0, -1}, borders = {west = 0, east = 0, north = -1, south = 0}},
    south = {station = SOUTH_EAST, neighbour = {0, 1}, borders = {west = 0, east = 0, north = 0, south = 1}}
  }) do
    it("names the borders of a cluster that reaches to the " .. name, function()
      set_forest(0, 0, ENOUGH)
      set_forest(case.neighbour[1], case.neighbour[2], ENOUGH)

      assert.same({
        min_region_x = STATION_REGION_X + case.borders.west,
        max_region_x = STATION_REGION_X + case.borders.east,
        min_region_y = STATION_REGION_Y + case.borders.north,
        max_region_y = STATION_REGION_Y + case.borders.south
      }, survey(case.station).bounds)
    end)
  end

  it("names each driver of its regions once, in alphabetical order", function()
    set_forest(0, 0, ENOUGH, {"pollution", "tree-loss"})
    set_forest(1, 0, ENOUGH, {"conflict", "pollution"})

    assert.same({"conflict", "pollution", "tree-loss"}, survey(SOUTH_EAST).drivers)
  end)
end)
