import type { LuaPlayer, LuaSurface, LuaTechnology, MapPosition, PlayerIndex, uint32 } from "factorio:runtime";
import * as constants from "../constants";
import * as regions from "../regions/module";
import type { ForceTutorials } from "../storage";
import * as world from "./world";

function get_force_tutorials(force_index: uint32): ForceTutorials {
  const known = storage.force_tutorials.get(force_index);
  if (known) return known;

  const created: ForceTutorials = {};
  storage.force_tutorials.set(force_index, created);
  return created;
}

function find_player(player_index: uint32): LuaPlayer | undefined {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Lua code passes plain numbers
  return game.get_player(player_index as PlayerIndex);
}

export function maybe_show_deforestation_hint(
  player_index: uint32 | undefined,
  surface: LuaSurface,
  position: MapPosition,
  tick: uint32,
): void {
  if (player_index === undefined) return;

  const player = find_player(player_index);
  if (!(player && player.valid && world.is_supported_surface(surface))) return;

  const tutorials = get_force_tutorials(player.force.index);
  if (tutorials.deforestation_hint) return;

  const region = regions.get_region_report_at_position(surface, position, { fresh: true, tick });
  if (region.recent_tree_loss >= constants.tutorial_tree_loss_threshold) {
    tutorials.deforestation_hint = true;
    player.force.print(["message.squirrel-madness-deforestation-hint"]);
  }
}

export function maybe_show_sapling_hint(player_index: uint32 | undefined): void {
  if (player_index === undefined) return;

  const player = find_player(player_index);
  if (!(player && player.valid)) return;

  const tutorials = get_force_tutorials(player.force.index);
  if (tutorials.sapling_hint) return;

  tutorials.sapling_hint = true;
  player.print(["message.squirrel-madness-sapling-planted"]);
}

export function maybe_show_harvest_hint(player_index: uint32 | undefined): void {
  if (player_index === undefined) return;

  const player = find_player(player_index);
  if (!(player && player.valid)) return;

  const tutorials = get_force_tutorials(player.force.index);
  if (tutorials.harvest_hint) return;

  tutorials.harvest_hint = true;
  player.print(["message.squirrel-madness-nut-tree-harvested"]);
}

export function on_research_finished(research: LuaTechnology | undefined): void {
  if (!(research && research.valid && research.force.valid)) return;

  const tutorials = get_force_tutorials(research.force.index);

  if (research.name === constants.technologies.arboriculture && !tutorials.arboriculture_hint) {
    tutorials.arboriculture_hint = true;
    research.force.print(["message.squirrel-madness-arboriculture-hint"]);
  } else if (research.name === constants.technologies.wildlife_diversion && !tutorials.wildlife_diversion_hint) {
    tutorials.wildlife_diversion_hint = true;
    research.force.print(["message.squirrel-madness-wildlife-diversion-hint"]);
  }
}
