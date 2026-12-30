// Behavioral tests for scripts/regions/cluster.ts. The cluster builder does a
// flood-fill over candidate regions around a survey anchor and aggregates a
// weighted report. The first tests place real forest entities so regions become
// genuine cluster candidates, and show that the region values and the cluster fit
// together. The others set the values of the regions, and check where a cluster
// starts, which regions belong to it, and how the report describes them.

import type { int32, MapPosition, uint32 } from "factorio:runtime";
import { set_region_values, set_up, spawn_forest, surface, tear_down } from "tests.scene";
import * as constants from "../../scripts/constants";
import * as cluster from "../../scripts/regions/cluster";
import * as factors from "../../scripts/regions/factors";
import type { ClusterReport } from "../../scripts/regions/factors";
import * as regions from "../../scripts/regions/module";

const SPAN = constants.region_tile_span;
// Region 20,20 anchored well clear of the other tests.
// The anchor sits one tile inside the +x edge of region 20 so the survey
// station's exact radius spills into region 21, letting the flood-fill reach it;
// floor((21*SPAN - 1) / SPAN) is still 20, so the anchor resolves to region 20.
const ANCHOR_REGION_X = 20;
const ANCHOR_REGION_Y = 20;
const ANCHOR_POSITION = {
  x: (ANCHOR_REGION_X + 1) * SPAN - 1,
  y: ANCHOR_REGION_Y * SPAN + SPAN / 2,
};
// The border between the anchor region and its neighbour, so that the place covers both.
const CLUSTER_PLACE = { x: (ANCHOR_REGION_X + 1) * SPAN, y: ANCHOR_POSITION.y };
const FAR_REGION_X = ANCHOR_REGION_X + 2;
const FAR_PLACE = { x: FAR_REGION_X * SPAN + SPAN / 2, y: ANCHOR_POSITION.y };

function plant_in_region(region_x: int32, region_y: int32, count: uint32): void {
  spawn_forest(count, { x: region_x * SPAN + SPAN / 2, y: region_y * SPAN + SPAN / 2 });
}

function survey(station_position: MapPosition): ClusterReport {
  return cluster.build_forest_cluster(surface(), station_position, game.tick);
}

describe("regions.cluster submodule", () => {
  before_each(() => {
    set_up(CLUSTER_PLACE, FAR_PLACE);
  });

  after_each(tear_down);

  it("returns a single-region report when no region qualifies as a candidate", () => {
    // a couple of trees, below survey_cluster_min_tree_count
    plant_in_region(ANCHOR_REGION_X, ANCHOR_REGION_Y, 2);

    const report = cluster.build_forest_cluster(surface(), ANCHOR_POSITION, 1000);

    assert.equal("cluster", report.scope);
    assert.equal(1, report.region_count);
    assert.equal(1, report.member_regions.length);
    assert.equal(ANCHOR_REGION_X, report.anchor_region_x);
    assert.equal(ANCHOR_REGION_Y, report.anchor_region_y);
  });

  it("aggregates a single dense candidate region into the cluster report", () => {
    const tree_count = constants.survey_cluster_min_tree_count + 4;
    plant_in_region(ANCHOR_REGION_X, ANCHOR_REGION_Y, tree_count);

    const report = cluster.build_forest_cluster(surface(), ANCHOR_POSITION, 1000);

    assert.equal(1, report.region_count);
    assert.equal(tree_count, report.tree_count);
    assert.is_true(report.forest_health > 0);
    // band classifications are derived from the weighted metrics
    assert.equal("string", type(report.forest_health_band));
    assert.equal("string", type(report.habitat_pressure_band));
    // bounds collapse to the single member region
    assert.equal(ANCHOR_REGION_X, report.bounds.min_region_x);
    assert.equal(ANCHOR_REGION_X, report.bounds.max_region_x);
  });

  it("reports every factor of a region for the cluster too", () => {
    plant_in_region(ANCHOR_REGION_X, ANCHOR_REGION_Y, constants.survey_cluster_min_tree_count + 4);
    regions.note_squirrel_death(surface().index, ANCHOR_POSITION, 1, 1000);

    const cluster_report = cluster.build_forest_cluster(surface(), ANCHOR_POSITION, 1000);
    const region_report = regions.get_region_report_by_coord(surface(), ANCHOR_REGION_X, ANCHOR_REGION_Y);

    assert.equal(1, cluster_report.region_count);
    assert.is_true(region_report.squirrel_death_penalty > 0);
    // Only the reports call the pollution rolling_pollution, so their types have no field pollution.
    const region_values: Partial<Record<factors.RegionFactorName | "rolling_pollution", number>> = region_report;
    const cluster_values: typeof region_values = cluster_report;
    for (const factor of factors.list) {
      const name = factor.report_name ?? factor.name;
      assert.equal("number", type(region_values[name]));
      assert.equal(region_values[name], cluster_values[name]);
    }
  });

  it("weights the averages by the forest mass of each region", () => {
    plant_in_region(ANCHOR_REGION_X, ANCHOR_REGION_Y, 8);
    plant_in_region(ANCHOR_REGION_X + 1, ANCHOR_REGION_Y, 16);

    const report = cluster.build_forest_cluster(surface(), ANCHOR_POSITION, 1000);

    assert.equal(2, report.region_count);
    assert.equal(24, report.tree_count);
    // canopy 11 with 8 trees and canopy 22 with 16 trees
    assert.equal(18, report.canopy_score);
  });

  it("flood-fills across adjacent candidate regions and sums their trees", () => {
    // the fewest trees that make a region a candidate
    const per_region = constants.survey_cluster_min_tree_count;
    plant_in_region(ANCHOR_REGION_X, ANCHOR_REGION_Y, per_region);
    plant_in_region(ANCHOR_REGION_X + 1, ANCHOR_REGION_Y, per_region);

    const report = cluster.build_forest_cluster(surface(), ANCHOR_POSITION, 1000);

    assert.equal("cluster", report.scope);
    assert.equal(2, report.region_count);
    assert.equal(per_region * 2, report.tree_count);
    assert.is_true(report.bounds.max_region_x > report.bounds.min_region_x);
    // member regions are sorted by (region_x, region_y)
    assert.same(
      [
        { region_x: ANCHOR_REGION_X, region_y: ANCHOR_REGION_Y },
        { region_x: ANCHOR_REGION_X + 1, region_y: ANCHOR_REGION_Y },
      ],
      report.member_regions,
    );
  });

  it("does not pull in dense regions outside the survey station radius", () => {
    const per_region = constants.survey_cluster_min_tree_count + 2;
    plant_in_region(ANCHOR_REGION_X, ANCHOR_REGION_Y, per_region);
    plant_in_region(ANCHOR_REGION_X + 1, ANCHOR_REGION_Y, per_region);
    // a dense region behind the neighbour can never intersect the station circle:
    // the radius reach (2 * survey_station_exact_radius) is less than one region span.
    plant_in_region(FAR_REGION_X, ANCHOR_REGION_Y, per_region);

    const report = cluster.build_forest_cluster(surface(), ANCHOR_POSITION, 1000);

    // the distant grove is excluded, although it touches a member of the cluster
    assert.equal(2, report.region_count);
    assert.is_true(report.bounds.max_region_x < FAR_REGION_X);
    assert.same(
      [
        { region_x: ANCHOR_REGION_X, region_y: ANCHOR_REGION_Y },
        { region_x: ANCHOR_REGION_X + 1, region_y: ANCHOR_REGION_Y },
      ],
      report.member_regions,
    );
  });
});

describe("choice of the regions in a survey cluster", () => {
  /** The distance from the region of the station. */
  type Offset = readonly [dx: int32, dy: int32];

  const STATION_REGION_X = 20;
  const STATION_REGION_Y = 24;
  const AREA = regions.region_area(STATION_REGION_X, STATION_REGION_Y);
  const RANGE = constants.survey_station_exact_radius;
  const ENOUGH = constants.survey_cluster_min_tree_count;

  // The corners are 1 tile away from both borders, so four regions are in range.
  const CENTER = { x: AREA.left_top.x + SPAN / 2, y: AREA.left_top.y + SPAN / 2 };
  const NORTH_WEST = { x: AREA.left_top.x + 1, y: AREA.left_top.y + 1 };
  const NORTH_EAST = { x: AREA.right_bottom.x - 1, y: AREA.left_top.y + 1 };
  const SOUTH_WEST = { x: AREA.left_top.x + 1, y: AREA.right_bottom.y - 1 };
  const SOUTH_EAST = { x: AREA.right_bottom.x - 1, y: AREA.right_bottom.y - 1 };

  // dx and dy are the distance from the region of the station.
  function set_forest(dx: int32, dy: int32, tree_count: uint32, drivers: string[] = []): void {
    set_region_values(STATION_REGION_X + dx, STATION_REGION_Y + dy, { tree_count, drivers });
  }

  /** Sets the region of the station and all regions up to two regions away. */
  function set_all_forests(tree_count: uint32): void {
    for (const dx of $range(-2, 2)) {
      for (const dy of $range(-2, 2)) set_forest(dx, dy, tree_count);
    }
  }

  /** A station in the north-west corner of its region is farther away from these neighbours than from any other. */
  function set_forests_in_the_south_east(): void {
    set_forest(1, 0, ENOUGH);
    set_forest(0, 1, ENOUGH);
    set_forest(1, 1, ENOUGH);
  }

  /** The region where the cluster starts. */
  function start_of(report: ClusterReport): Offset {
    return [report.seed_region_x - STATION_REGION_X, report.seed_region_y - STATION_REGION_Y];
  }

  /** The members, in the order of the report. */
  function members_of(report: ClusterReport): Offset[] {
    const members: Offset[] = [];
    for (const member of report.member_regions) {
      members.push([member.region_x - STATION_REGION_X, member.region_y - STATION_REGION_Y]);
    }
    assert.equal(members.length, report.region_count);
    return members;
  }

  before_each(() => {
    set_up();
    // Natural trees and the trees of other tests must not join the cluster.
    set_all_forests(0);
  });

  after_each(tear_down);

  it("starts at the region of the station when a neighbour has more forest", () => {
    set_forest(0, 0, ENOUGH);
    set_forest(1, 0, ENOUGH + 10);

    assert.same([0, 0], start_of(survey(SOUTH_EAST)));
  });

  it("starts at a direct neighbour when a diagonal one has more forest", () => {
    set_forest(1, 0, ENOUGH);
    set_forest(1, 1, ENOUGH + 10);

    const report = survey(SOUTH_EAST);

    assert.same([1, 0], start_of(report));
    assert.same(
      [
        [1, 0],
        [1, 1],
      ],
      members_of(report),
    );
  });

  it("starts at the region with more forest when two are at the same distance", () => {
    set_forest(0, 1, ENOUGH);
    set_forest(1, 0, ENOUGH + 1);
    assert.same([1, 0], start_of(survey(SOUTH_EAST)));

    set_forest(0, 1, ENOUGH + 2);
    assert.same([0, 1], start_of(survey(SOUTH_EAST)));
  });

  it("starts at the western region when distance and forest are equal", () => {
    set_forest(0, 1, ENOUGH);
    set_forest(1, 0, ENOUGH);
    assert.same([0, 1], start_of(survey(SOUTH_EAST)));

    set_forest(-1, 0, ENOUGH);
    assert.same([-1, 0], start_of(survey(SOUTH_WEST)));
  });

  it("does not start at a forest beyond the range of the station", () => {
    set_forest(0, 0, ENOUGH - 1);
    set_forests_in_the_south_east();

    const report = survey(NORTH_WEST);

    assert.same([0, 0], start_of(report));
    assert.same([[0, 0]], members_of(report));
  });

  it("covers only the region of the station when no region has enough forest", () => {
    set_all_forests(ENOUGH - 1);
    set_forest(0, 0, 0);

    const report = survey(SOUTH_EAST);

    assert.same([0, 0], start_of(report));
    assert.same([[0, 0]], members_of(report));
  });

  it("contains no neighbour when none is within the range of the station", () => {
    set_forest(0, 0, ENOUGH);
    set_forests_in_the_south_east();

    assert.same([[0, 0]], members_of(survey(NORTH_WEST)));
  });

  // at is the station position when the border to the neighbour is as far away as the range,
  // and away is one step away from this border.
  const neighbours: Record<
    string,
    { at: { x: number; y: number }; away: Offset; neighbour: Offset; members: Offset[] }
  > = {
    west: {
      at: { x: AREA.left_top.x + RANGE, y: CENTER.y },
      away: [1, 0],
      neighbour: [-1, 0],
      members: [
        [-1, 0],
        [0, 0],
      ],
    },
    east: {
      at: { x: AREA.right_bottom.x - RANGE, y: CENTER.y },
      away: [-1, 0],
      neighbour: [1, 0],
      members: [
        [0, 0],
        [1, 0],
      ],
    },
    north: {
      at: { x: CENTER.x, y: AREA.left_top.y + RANGE },
      away: [0, 1],
      neighbour: [0, -1],
      members: [
        [0, -1],
        [0, 0],
      ],
    },
    south: {
      at: { x: CENTER.x, y: AREA.right_bottom.y - RANGE },
      away: [0, -1],
      neighbour: [0, 1],
      members: [
        [0, 0],
        [0, 1],
      ],
    },
  };
  for (const [name, { at, away, neighbour, members }] of pairs(neighbours)) {
    it(`contains the neighbour in the ${name} up to the range of the station`, () => {
      set_forest(0, 0, ENOUGH);
      set_forest(neighbour[0], neighbour[1], ENOUGH);

      assert.same(members, members_of(survey(at)));
      assert.same([[0, 0]], members_of(survey({ x: at.x + away[0], y: at.y + away[1] })));
    });
  }

  const corners: Record<string, { station: MapPosition; members: Offset[] }> = {
    "north-west": {
      station: NORTH_WEST,
      members: [
        [-1, -1],
        [-1, 0],
        [0, -1],
        [0, 0],
      ],
    },
    "north-east": {
      station: NORTH_EAST,
      members: [
        [0, -1],
        [0, 0],
        [1, -1],
        [1, 0],
      ],
    },
    "south-west": {
      station: SOUTH_WEST,
      members: [
        [-1, 0],
        [-1, 1],
        [0, 0],
        [0, 1],
      ],
    },
    "south-east": {
      station: SOUTH_EAST,
      members: [
        [0, 0],
        [0, 1],
        [1, 0],
        [1, 1],
      ],
    },
  };
  for (const [name, { station, members }] of pairs(corners)) {
    it(`lists the regions around the ${name} corner from west to east, then from north to south`, () => {
      set_all_forests(ENOUGH);

      assert.same(members, members_of(survey(station)));
    });
  }

  it("contains a forest that touches the first one only at a corner", () => {
    set_forest(0, 0, ENOUGH);
    set_forest(1, 1, ENOUGH);

    assert.same(
      [
        [0, 0],
        [1, 1],
      ],
      members_of(survey(SOUTH_EAST)),
    );
  });

  const reaches = {
    west: { station: NORTH_WEST, neighbour: [-1, 0], borders: { west: -1, east: 0, north: 0, south: 0 } },
    east: { station: SOUTH_EAST, neighbour: [1, 0], borders: { west: 0, east: 1, north: 0, south: 0 } },
    north: { station: NORTH_WEST, neighbour: [0, -1], borders: { west: 0, east: 0, north: -1, south: 0 } },
    south: { station: SOUTH_EAST, neighbour: [0, 1], borders: { west: 0, east: 0, north: 0, south: 1 } },
  } as const;
  for (const [name, { station, neighbour, borders }] of pairs(reaches)) {
    it(`names the borders of a cluster that reaches to the ${name}`, () => {
      set_forest(0, 0, ENOUGH);
      set_forest(neighbour[0], neighbour[1], ENOUGH);

      assert.same(
        {
          min_region_x: STATION_REGION_X + borders.west,
          max_region_x: STATION_REGION_X + borders.east,
          min_region_y: STATION_REGION_Y + borders.north,
          max_region_y: STATION_REGION_Y + borders.south,
        },
        survey(station).bounds,
      );
    });
  }

  it("names each driver of its regions once, in alphabetical order", () => {
    set_forest(0, 0, ENOUGH, ["pollution", "tree-loss"]);
    set_forest(1, 0, ENOUGH, ["conflict", "pollution"]);

    assert.same(["conflict", "pollution", "tree-loss"], survey(SOUTH_EAST).drivers);
  });
});
