// What happens when a squirrel is removed, cloned or hurt. The description of this kind stands outside of the package of the
// squirrels, because the selection and the incidents import that package, and imports must not form a circle.

import type { LuaEntity, LuaPlayer, OnEntityDamagedEvent } from "factorio:runtime";
import { names, squirrel_entity_name_list } from "./constants";
import { handlers_of, named, type EntityKind } from "./entity_kinds";
import { handle_entities, type Handlers } from "./event_binding";
import * as incidents from "./incidents/module";
import * as selection from "./selection/module";
import * as squirrels from "./squirrels/module";

function player_from_actor(actor: LuaEntity | undefined): LuaPlayer | undefined {
  if (!(actor && actor.valid)) return undefined;

  if (actor.type === "character" && actor.player) return game.get_player(actor.player.index);

  return undefined;
}

export const kind: EntityKind = {
  matches: named(squirrel_entity_name_list),
  built: { nothing_because: "Only the mod creates squirrels, and it adds the record itself." },
  removed(squirrel, event) {
    selection.squirrel.clear_entity(squirrel);

    if (event.name === defines.events.on_entity_died) {
      const player = player_from_actor(event.cause);
      if (player) incidents.report_death(squirrel.surface, squirrel.position, player, game.tick);
    }

    squirrels.on_squirrel_removed(squirrel, game.tick);
  },
  cloned(clone) {
    // The population refills itself. Without raise_destroy, no incident, no grief and no loot follows.
    clone.destroy();
  },
  moved: {
    nothing_because:
      "The record holds the entity, so the squirrel goes on from there, and later walks back to its home. " +
      "The game cannot move a squirrel to another surface.",
  },
};

function on_squirrel_damaged(event: OnEntityDamagedEvent): void {
  const { entity } = event;
  if (!squirrels.is_squirrel_entity(entity)) return;

  const player = player_from_actor(event.cause) ?? player_from_actor(event.source);
  if (!player) return;

  if (event.final_health <= 0) return;

  incidents.report_rough_handling(entity, player, event.tick);
}

// Only old saves have panicked squirrels, until the mod gives them another variant.
const hurt_names = squirrel_entity_name_list.filter((name) => name !== names.squirrel_panicked);

export const handlers: Handlers = {
  events: [
    ...handlers_of(kind),
    handle_entities([defines.events.on_entity_damaged], named(hurt_names), on_squirrel_damaged),
  ],
};
