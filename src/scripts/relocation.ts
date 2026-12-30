import type { int32, LuaSurface, MapPosition, uint32 } from "factorio:runtime";
import * as constants from "./constants";
import * as living_trees from "./living_trees";
import * as regions from "./regions/module";
import type { RelocationCandidate } from "./storage";

function candidate_score(
  report: ReturnType<typeof regions.get_region_report_by_coord>,
  origin_region_x: int32,
  origin_region_y: int32,
): number {
  const distance = math.abs(report.region_x - origin_region_x) + math.abs(report.region_y - origin_region_y);

  return (
    report.forest_health * 2 +
    report.squirrel_trust * 1.25 +
    math.min(living_trees.forest_mass(report), 32) -
    report.habitat_pressure * 1.5 -
    distance * 6
  );
}

export function find_destination(
  surface: LuaSurface,
  origin_position: MapPosition,
  tick?: uint32,
): LuaMultiReturn<[RelocationCandidate | undefined, RelocationCandidate[]]> {
  const origin_coord = regions.position_to_region_coord(origin_position);
  const candidates: RelocationCandidate[] = [];

  for (const dx of $range(-constants.relocation_search_radius, constants.relocation_search_radius)) {
    for (const dy of $range(-constants.relocation_search_radius, constants.relocation_search_radius)) {
      if (dx !== 0 || dy !== 0) {
        const region_x = origin_coord.x + dx;
        const region_y = origin_coord.y + dy;
        const report = regions.get_region_report_by_coord(surface, region_x, region_y, { fresh: true, tick });
        const tree_mass = living_trees.forest_mass(report);

        if (
          report.forest_health >= constants.relocation_min_forest_health &&
          report.habitat_pressure <= constants.relocation_max_habitat_pressure &&
          report.squirrel_trust >= constants.relocation_min_trust &&
          tree_mass >= constants.relocation_min_tree_count
        ) {
          candidates.push({
            region_x,
            region_y,
            forest_health: report.forest_health,
            squirrel_trust: report.squirrel_trust,
            habitat_pressure: report.habitat_pressure,
            tree_mass,
            score: candidate_score(report, origin_coord.x, origin_coord.y),
          });
        }
      }
    }
  }

  table.sort(candidates, (left, right) => {
    if (left.score !== right.score) return left.score > right.score;
    if (left.forest_health !== right.forest_health) return left.forest_health > right.forest_health;
    if (left.region_x !== right.region_x) return left.region_x < right.region_x;
    return left.region_y < right.region_y;
  });

  return $multi(candidates[0], candidates);
}
