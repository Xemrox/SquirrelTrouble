// The overlay that shows a player the protection radius of a selected feeder.

import type { LuaEntity, LuaPlayer, uint32 } from "factorio:runtime";
import * as feeders from "scripts.feeders.module";
import type { FeederState } from "../storage";
import * as lifecycle from "./lifecycle";
import type { SelectionState, SelectionView } from "./lifecycle";

export interface FeederSelectionState extends SelectionState, FeederState {}

interface FeederSelection extends SelectionView {
  state: (this: void, player_index: uint32) => FeederSelectionState | undefined;
  show: (this: void, player: LuaPlayer, entity: LuaEntity, tick: uint32) => FeederSelectionState | undefined;
}

// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- describe() returns the values of FeederState
const view = lifecycle.new({
  storage_key: "feeder_selection_overlays",
  matches: feeders.is_feeder_entity,
  describe(_, feeder) {
    const feeder_state = feeders.debug_state(feeder.surface.index, feeder.position);
    if (!feeder_state) return undefined;

    const { stocked } = feeder_state;
    const fill_color = stocked ? { r: 0.34, g: 0.74, b: 0.22, a: 0.11 } : { r: 0.72, g: 0.44, b: 0.16, a: 0.09 };
    const outline_color = stocked ? { r: 0.64, g: 0.92, b: 0.28, a: 0.95 } : { r: 0.92, g: 0.62, b: 0.24, a: 0.95 };
    const radius = feeders.protection_radius(feeder.name);
    const state: FeederState = { stocked, radius };

    return {
      shapes: [
        { method: "draw_circle", params: { color: fill_color, radius, filled: true, target: feeder } },
        { method: "draw_circle", params: { color: outline_color, radius, width: 2, filled: false, target: feeder } },
      ],
      state,
    };
  },
}) as FeederSelection;

export const current: (this: void, player: LuaPlayer | undefined) => LuaEntity | undefined = view.current;
export const clear: (this: void, player_index: uint32) => boolean = view.clear;
export const show: (
  this: void,
  player: LuaPlayer,
  entity: LuaEntity,
  tick: uint32,
) => FeederSelectionState | undefined = view.show;
export const refresh_all: (this: void, tick: uint32) => void = view.refresh_all;
export const clear_entity: (this: void, entity: LuaEntity) => void = view.clear_entity;
export const clear_all: (this: void) => void = view.clear_all;
export const state: (this: void, player_index: uint32) => FeederSelectionState | undefined = view.state;
