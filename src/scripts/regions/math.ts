import type { int32 } from "factorio:runtime";
import * as constants from "../constants";

// Joins texts and numbers with `..`. A template such as `${region_x},` also calls tostring() for each number.
declare const concat: LuaConcat<int32 | string, int32 | string, string>;

export function clamp(value: number, minimum: number, maximum: number): number {
  if (value < minimum) return minimum;
  if (value > maximum) return maximum;
  return value;
}

export function round(value: number): int32 {
  return math.floor(value + 0.5);
}

export function round_tenths(value: number): number {
  return math.floor(value * 10 + 0.5) / 10;
}

export function region_key(region_x: int32, region_y: int32): string {
  return concat(region_x, concat(",", region_y));
}

export function average(values: number[]): number {
  if (values.length === 0) return 0;

  let total = 0;
  for (const value of values) total += value;
  return total / values.length;
}

export function positive_band(value: number): string {
  if (value >= 80) return "thriving";
  if (value >= 60) return "stable";
  if (value >= 40) return "strained";
  if (value >= 20) return "fragile";
  return "collapsed";
}

export function unrest_band(value: number): string {
  if (value <= 20) return "calm";
  if (value <= 40) return "watchful";
  if (value <= 60) return "restless";
  if (value <= 80) return "agitated";
  return "crisis";
}

export function pressure_band(value: number): string {
  if (value <= 20) return "light";
  if (value <= 40) return "rising";
  if (value <= 60) return "disruptive";
  if (value <= 80) return "severe";
  return "collapse";
}

export const CLUSTER_NEIGHBOR_OFFSETS = [
  [-1, -1],
  [0, -1],
  [1, -1],
  [-1, 0],
  [1, 0],
  [-1, 1],
  [0, 1],
  [1, 1],
] as const;

export function cluster_seed_offsets(): { dx: int32; dy: int32; distance_squared: int32 }[] {
  const offsets: { dx: int32; dy: int32; distance_squared: int32 }[] = [];

  const radius = constants.survey_cluster_seed_search_radius;
  for (const dx of $range(-radius, radius)) {
    for (const dy of $range(-radius, radius)) offsets.push({ dx, dy, distance_squared: dx * dx + dy * dy });
  }

  table.sort(offsets, (left, right) => {
    if (left.distance_squared !== right.distance_squared) return left.distance_squared < right.distance_squared;
    if (left.dx !== right.dx) return left.dx < right.dx;
    return left.dy < right.dy;
  });

  return offsets;
}
