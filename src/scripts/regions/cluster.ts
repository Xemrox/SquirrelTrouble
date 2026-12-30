import type { int32, LuaSurface, MapPosition, uint32 } from "factorio:runtime";
import * as constants from "../constants";
import * as living_trees from "../living_trees";
import type { Region } from "../storage";
import * as factors from "./factors";
import type { ClusterMember, ClusterReport } from "./factors";
import * as math_ops from "./math";
import * as recompute from "./recompute";
import * as store from "./store";

function sort_cluster_members(members: ClusterMember[]): void {
  table.sort(members, (left, right) => {
    if (left.region_x !== right.region_x) return left.region_x < right.region_x;

    return left.region_y < right.region_y;
  });
}

function find_cluster_seed(surface: LuaSurface, anchor_position: MapPosition, tick?: uint32): Region {
  const anchor = store.position_to_region_coord(anchor_position);
  let best_region: Region | undefined;
  let best_distance = 0;
  let best_mass = -1;

  for (const offset of math_ops.cluster_seed_offsets()) {
    const region_x = anchor.x + offset.dx;
    const region_y = anchor.y + offset.dy;

    if (store.region_intersects_circle(region_x, region_y, anchor_position, constants.survey_station_exact_radius)) {
      const candidate = recompute.ensure_region_recomputed(surface, region_x, region_y, tick);

      if (store.region_is_cluster_candidate(candidate)) {
        const mass = living_trees.forest_mass(candidate);

        if (
          !best_region ||
          offset.distance_squared < best_distance ||
          (offset.distance_squared === best_distance && mass > best_mass)
        ) {
          best_region = candidate;
          best_distance = offset.distance_squared;
          best_mass = mass;
        }
      }
    }
  }

  return best_region ?? recompute.ensure_region_recomputed(surface, anchor.x, anchor.y, tick);
}

function aggregate_cluster_report(
  seed_region: Region,
  anchor_region_x: int32,
  anchor_region_y: int32,
  members: Region[],
): ClusterReport {
  const report: Partial<ClusterReport> & Pick<ClusterReport, "member_regions" | "drivers"> = {
    scope: "cluster",
    anchor_region_x,
    anchor_region_y,
    seed_region_x: seed_region.region_x,
    seed_region_y: seed_region.region_y,
    region_count: members.length,
    member_regions: [],
    drivers: [],
  };
  const unique_drivers = new LuaSet<string>();
  let min_region_x: int32 | undefined;
  let max_region_x: int32 | undefined;
  let min_region_y: int32 | undefined;
  let max_region_y: int32 | undefined;

  for (const region of members) {
    report.member_regions.push({ region_x: region.region_x, region_y: region.region_y });
    min_region_x = min_region_x === undefined ? region.region_x : math.min(min_region_x, region.region_x);
    max_region_x = max_region_x === undefined ? region.region_x : math.max(max_region_x, region.region_x);
    min_region_y = min_region_y === undefined ? region.region_y : math.min(min_region_y, region.region_y);
    max_region_y = max_region_y === undefined ? region.region_y : math.max(max_region_y, region.region_y);

    for (const driver of region.drivers ?? []) unique_drivers.add(driver);
  }

  sort_cluster_members(report.member_regions);

  for (const driver of unique_drivers) report.drivers.push(driver);
  table.sort(report.drivers);

  factors.combine(members, store.region_cluster_weight, report);
  // There is always at least one member.
  report.bounds = {
    min_region_x: min_region_x!,
    max_region_x: max_region_x!,
    min_region_y: min_region_y!,
    max_region_y: max_region_y!,
  };

  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- combine() has just set all other fields
  return report as ClusterReport;
}

export function build_forest_cluster(surface: LuaSurface, anchor_position: MapPosition, tick?: uint32): ClusterReport {
  const anchor = store.position_to_region_coord(anchor_position);
  const seed_region = find_cluster_seed(surface, anchor_position, tick);

  const members: Region[] = [];
  const queue: ClusterMember[] = [{ region_x: seed_region.region_x, region_y: seed_region.region_y }];
  let read_index = 0;
  const visited = new LuaSet<string>();

  while (read_index < queue.length) {
    const entry = queue[read_index]!;
    read_index += 1;
    const key = math_ops.region_key(entry.region_x, entry.region_y);

    if (!visited.has(key)) {
      visited.add(key);

      const within_anchor_limit =
        math.abs(entry.region_x - anchor.x) <= constants.survey_cluster_search_radius &&
        math.abs(entry.region_y - anchor.y) <= constants.survey_cluster_search_radius;
      const within_station_range = store.region_intersects_circle(
        entry.region_x,
        entry.region_y,
        anchor_position,
        constants.survey_station_exact_radius,
      );

      if (within_anchor_limit && within_station_range) {
        const region = recompute.ensure_region_recomputed(surface, entry.region_x, entry.region_y, tick);

        if (store.region_is_cluster_candidate(region)) {
          members.push(region);

          for (const neighbor of math_ops.CLUSTER_NEIGHBOR_OFFSETS) {
            queue.push({ region_x: entry.region_x + neighbor[0], region_y: entry.region_y + neighbor[1] });
          }
        }
      }
    }
  }

  if (members.length === 0) members.push(seed_region);

  return aggregate_cluster_report(seed_region, anchor.x, anchor.y, members);
}
