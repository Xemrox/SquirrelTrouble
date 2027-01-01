import type { CustomInputEvent, LuaEntity, LuaPlayer, OnSelectedEntityChangedEvent, uint32 } from "factorio:runtime";
import * as constants from "../constants";
import { handlers_of } from "../entity_kinds";
import { handle, type Handlers } from "../event_binding";
import * as feeder from "./feeder";
import type { SelectionView } from "./lifecycle";
import * as squirrel from "./squirrel";
import * as survey from "./survey";

const views: SelectionView[] = [survey, feeder, squirrel];

// The functions themselves, so that a call through this module costs nothing more.
export const selected_squirrel: (this: void, player: LuaPlayer | undefined) => LuaEntity | undefined = squirrel.current;
/** Ends the selection of a squirrel with its panel and its lock. The overlays of stations and feeders stay. */
export const clear_squirrel_of_player: (this: void, player: LuaPlayer | undefined) => void = squirrel.clear_player;
/** Takes the squirrel from all players who see its panel. Call this before the entity goes away. */
export const clear_squirrel: (this: void, entity: LuaEntity) => void = squirrel.clear_entity;

export function reset(): void {
  survey.clear_all();
  feeder.clear_all();
  squirrel.reset();
}

export function update_for_player(player: LuaPlayer | undefined, tick: uint32): void {
  if (!(player && player.valid)) return;

  squirrel.refresh(player, tick);

  for (const view of views) {
    const entity = view.current(player);
    if (entity) view.show(player, entity, tick);
    else view.clear(player.index);
  }
}

export function refresh_locked_squirrel_selections(tick: uint32): void {
  squirrel.refresh_locked(tick);
}

export function refresh_overlays(tick: uint32): void {
  for (const view of views) view.refresh_all(tick);
}

function on_selected_entity_changed(event: OnSelectedEntityChangedEvent): void {
  update_for_player(game.get_player(event.player_index), event.tick);
}

function on_survey_input(event: CustomInputEvent): void {
  const player = game.get_player(event.player_index);
  if (player) survey.run_for_player(player);
}

export const handlers: Handlers = {
  events: [
    handle([defines.events.on_selected_entity_changed], on_selected_entity_changed),
    ...handlers_of(survey.kind),
  ],
  inputs: { [constants.names.survey_input]: on_survey_input },
};
