import type { CustomInputEvent, LuaPlayer, OnSelectedEntityChangedEvent, uint32 } from "factorio:runtime";
import * as constants from "../constants";
import { handlers_of } from "../entity_kinds";
import { handle, type Handlers } from "../event_binding";
import * as feeder from "./feeder";
import type { SelectionView } from "./lifecycle";
import * as squirrel from "./squirrel";
import * as survey from "./survey";

export { feeder, squirrel, survey };

const views: SelectionView[] = [survey, feeder, squirrel];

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
  if (tick % constants.survey_overlay_refresh_interval !== 0) return;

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
