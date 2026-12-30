// Everything that a region measures, listed once. The default value, the region
// report, the cluster report and the main factors in the survey all follow from
// these lists. How the factors change health, unrest, trust and pressure is in
// recompute.lua.

import type { int32, uint32 } from "factorio:runtime";
import type { Region, RegionFactors } from "../storage";
import * as math_ops from "./math";

/** What the region report and the cluster report have in common. */
export interface RegionReportBase extends RegionFactors {
  rolling_pollution: number;
}

export interface RegionReport extends RegionReportBase {
  surface_index: uint32;
  region_x: int32;
  region_y: int32;
  recent_tree_loss_window_ticks: uint32;
  recent_conflict_window_ticks: uint32;
  last_updated_tick: uint32;
}

/** A region that a cluster report sums up. */
export interface ClusterMember {
  region_x: int32;
  region_y: int32;
}

export interface ClusterReport extends RegionReportBase {
  scope: "cluster";
  anchor_region_x: int32;
  anchor_region_y: int32;
  seed_region_x: int32;
  seed_region_y: int32;
  region_count: uint32;
  member_regions: ClusterMember[];
  bounds: { min_region_x: int32; max_region_x: int32; min_region_y: int32; max_region_y: int32 };
}

/** The names in the list below. A new one also needs a field in RegionFactors, in storage.ts. */
export type RegionFactorName =
  | "tree_count"
  | "sapling_count"
  | "nut_tree_count"
  | "harvested_nut_tree_count"
  | "feeder_count"
  | "stocked_feeders"
  | "empty_feeders"
  | "recent_tree_loss"
  | "recent_squirrel_deaths"
  | "recent_rough_handling"
  | "recent_relocations"
  | "pollution"
  | "instant_pollution"
  | "canopy_score"
  | "nut_tree_bonus"
  | "stocked_feeder_bonus"
  | "reforestation_bonus"
  | "relocation_bonus"
  | "empty_feeder_penalty"
  | "recent_tree_loss_penalty"
  | "squirrel_death_penalty"
  | "rough_handling_penalty"
  | "rolling_pollution_penalty";

export type RegionResultName = "forest_health" | "squirrel_unrest" | "squirrel_trust" | "habitat_pressure";

/** The results of a region or a report, and the bands that follow from them. */
export type RegionResults = {
  forest_health: number;
  forest_health_band?: string;
  squirrel_unrest: number;
  squirrel_unrest_band?: string;
  squirrel_trust: number;
  squirrel_trust_band?: string;
  habitat_pressure: number;
  habitat_pressure_band?: string;
};

export interface RegionFactor {
  /** The field of the region. */
  name: RegionFactorName;
  /** The field of the reports, if it differs from the name. */
  report_name?: "rolling_pollution";
  /** "sum" adds the regions of a cluster; "average" weights each region by its forest mass. */
  cluster: "sum" | "average";
  /** Rounds the average to tenths instead of whole numbers. */
  tenths?: boolean;
  /** The survey names this driver when the value is at least driver_at. */
  driver?: string;
  driver_at?: number;
}

export const list: RegionFactor[] = [
  { name: "tree_count", cluster: "sum" },
  { name: "sapling_count", cluster: "sum" },
  { name: "nut_tree_count", cluster: "sum" },
  { name: "harvested_nut_tree_count", cluster: "sum" },
  { name: "feeder_count", cluster: "sum" },
  { name: "stocked_feeders", cluster: "sum" },
  { name: "empty_feeders", cluster: "sum" },
  { name: "recent_tree_loss", cluster: "sum" },
  { name: "recent_squirrel_deaths", cluster: "sum" },
  { name: "recent_rough_handling", cluster: "sum" },
  { name: "recent_relocations", cluster: "sum" },
  { name: "pollution", report_name: "rolling_pollution", cluster: "average", tenths: true },
  { name: "instant_pollution", cluster: "average", tenths: true },
  { name: "canopy_score", cluster: "average", driver: "dense-canopy", driver_at: 60 },
  { name: "nut_tree_bonus", cluster: "average" },
  { name: "stocked_feeder_bonus", cluster: "average", driver: "stocked-feeders", driver_at: 10 },
  { name: "reforestation_bonus", cluster: "average", driver: "recovering-grove", driver_at: 4 },
  { name: "relocation_bonus", cluster: "average", driver: "relocations", driver_at: 10 },
  { name: "empty_feeder_penalty", cluster: "average", driver: "empty-feeders", driver_at: 6 },
  { name: "recent_tree_loss_penalty", cluster: "average", driver: "recent-tree-loss", driver_at: 10 },
  { name: "squirrel_death_penalty", cluster: "average", driver: "squirrel-deaths", driver_at: 10 },
  { name: "rough_handling_penalty", cluster: "average", driver: "rough-handling", driver_at: 6 },
  { name: "rolling_pollution_penalty", cluster: "average", driver: "rolling-pollution", driver_at: 10 },
];

/**
 * The four results that the factors lead to. A cluster averages them, and each
 * has a band, stored as <name>_band.
 */
export const results: { name: RegionResultName; band: (this: void, value: number) => string }[] = [
  { name: "forest_health", band: math_ops.positive_band },
  { name: "squirrel_unrest", band: math_ops.unrest_band },
  { name: "squirrel_trust", band: math_ops.positive_band },
  { name: "habitat_pressure", band: math_ops.pressure_band },
];

export function apply_defaults(region: Partial<Region>): void {
  for (const factor of list) region[factor.name] = region[factor.name] ?? 0;
  for (const result of results) {
    const band = `${result.name}_band` as const;
    region[result.name] = region[result.name] ?? 0;
    region[band] = region[band] ?? result.band(0);
  }
}

export function set_bands(report: RegionResults): void {
  for (const result of results) report[`${result.name}_band` as const] = result.band(report[result.name]);
}

/** The report calls the pollution of a region its rolling pollution, so it never gets the field pollution. */
type ReportValues = Partial<Record<RegionFactorName | "rolling_pollution", number>>;

export function copy_to_report(region: Region, report: Partial<RegionReportBase>): void {
  const values: ReportValues = report;
  for (const factor of list) values[factor.report_name ?? factor.name] = region[factor.name];
  for (const result of results) {
    const band = `${result.name}_band` as const;
    report[result.name] = region[result.name];
    report[band] = region[band];
  }
}

export function drivers(region: Region): string[] {
  const names: string[] = [];
  for (const factor of list) {
    if (factor.driver !== undefined && region[factor.name] >= factor.driver_at!) names.push(factor.driver);
  }
  return names;
}

/** Combines the regions of a cluster into report. weight_of(region) is at least 1. */
export function combine(
  members: Region[],
  weight_of: (this: void, region: Region) => number,
  report: Partial<RegionReportBase>,
): void {
  let total_weight = 0;
  for (const region of members) total_weight += weight_of(region);

  function sum(name: RegionFactorName): number {
    let total = 0;
    for (const region of members) total += region[name];
    return math_ops.round_tenths(total);
  }

  function average(name: RegionFactorName | RegionResultName, round: (this: void, value: number) => number): number {
    let total = 0;
    for (const region of members) total += region[name] * weight_of(region);
    return round(total / total_weight);
  }

  const values: ReportValues = report;
  for (const factor of list) {
    values[factor.report_name ?? factor.name] =
      factor.cluster === "sum"
        ? sum(factor.name)
        : average(factor.name, factor.tenths ? math_ops.round_tenths : math_ops.round);
  }
  for (const result of results) report[result.name] = average(result.name, math_ops.round);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the loop has just set all results
  set_bands(report as RegionResults);
}
