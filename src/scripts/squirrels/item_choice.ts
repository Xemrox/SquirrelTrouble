// How desirable an item is for a squirrel, and which item it takes from a belt, chest, or feeder.

import type { LuaEntity } from "factorio:runtime";
import * as constants from "../constants";
import * as feeders from "../feeders/module";
import type { SquirrelTarget, SquirrelTargetType } from "../storage";
import * as target_ops from "./target";

const CHEST_TYPES: Record<string, true> = {
  container: true,
  "logistic-container": true,
};

/** An item gets the bonus of each row that has a word in the item name. */
const NAME_BONUSES: { bonus: number; words: string[] }[] = [
  { bonus: 60, words: ["science-pack"] },
  { bonus: 45, words: ["circuit", "module"] },
  { bonus: 25, words: ["steel", "iron", "copper"] },
  { bonus: 20, words: ["wood", "gear", "stick", "coal"] },
];

// The types of Lua say that string.find always returns a number first, but it returns nothing for a text without the word.
const find: (
  this: void,
  text: string,
  word: string,
  init: number,
  plain: boolean,
) => LuaMultiReturn<(number | string | undefined)[]> = string.find;

function contains_any(text: string, words: string[]): boolean {
  for (const word of words) {
    const [start] = find(text, word, 1, true);
    if (start !== undefined) return true;
  }

  return false;
}

export function item_desirability(item_name: string): number {
  const prototype = prototypes.item[item_name];
  if (!prototype) return 0;

  const lower_name = string.lower(item_name);
  let score = 5;

  if (item_name === constants.names.nut || item_name === "raw-fish") score += 75;

  for (const row of NAME_BONUSES) {
    if (contains_any(lower_name, row.words)) score += row.bonus;
  }

  if (prototype.fuel_value > 0) score += 15;

  if (prototype.subgroup.name === "science-pack") score += 30;

  score += math.min(prototype.stack_size / 20, 10);
  return score;
}

/** A squirrel likes an item more when it is the preferred one, for example the one it stole last. */
function item_score(item_name: string, preferred_item_name: string | undefined): number {
  let score = item_desirability(item_name);
  if (item_name === preferred_item_name) score += constants.squirrel_repeat_item_bonus;

  return score;
}

export function choose_belt_item(
  entity: LuaEntity,
  preferred_item_name?: string,
  allow_empty?: boolean,
  quality?: string,
): SquirrelTarget | undefined {
  if (!target_ops.BELT_TYPES[entity.type]) return undefined;

  let best: SquirrelTarget | undefined;
  let best_score = 0;
  const max_line_index = math.min(entity.get_max_transport_line_index(), constants.squirrel_transport_line_scan_limit);

  for (const line_index of $range(1, max_line_index)) {
    const line = entity.get_transport_line(line_index);

    if (line.valid) {
      for (const detail of line.get_detailed_contents()) {
        // Another squirrel sits on a placeholder.
        const is_item = detail.stack.valid_for_read && detail.stack.name !== constants.names.belt_placeholder;
        if (is_item && (quality === undefined || detail.stack.quality.name === quality)) {
          const item_name = detail.stack.name;
          const score = item_score(item_name, preferred_item_name);

          if (!best || score > best_score) {
            best = target_ops.target_of(entity, "belt", item_name, 1);
            best.line_index = line_index;
            best_score = score;
          }
        }
      }
    }
  }

  if (!best && allow_empty) {
    best = target_ops.target_of(entity, "belt", undefined, 1);
    best.line_index = 1;
  }

  return best;
}

/**
 * Feeders and forest stashes are containers too, but a squirrel eats from a feeder and keeps its loot
 * in a stash. It steals from neither.
 */
function is_theft_chest(entity: LuaEntity): boolean | undefined {
  return CHEST_TYPES[entity.type] && !constants.is_feeder_name[entity.name] && entity.name !== constants.names.stash;
}

function choose_chest_item(entity: LuaEntity, preferred_item_name: string | undefined): SquirrelTarget | undefined {
  if (!is_theft_chest(entity)) return undefined;

  const inventory = entity.get_inventory(defines.inventory.chest);
  if (!(inventory && inventory.valid && !inventory.is_empty())) return undefined;

  let best: SquirrelTarget | undefined;
  let best_score = 0;
  for (const item of inventory.get_contents()) {
    const score = item_score(item.name, preferred_item_name);

    if (!best || score > best_score) {
      const prototype = prototypes.item[item.name];
      const stack_size = (prototype && prototype.stack_size) ?? 1;
      best = target_ops.serialize_target(entity, "chest", item.name, math.min(item.count, stack_size));
      best_score = score;
    }
  }

  return best;
}

function choose_feeder_item(entity: LuaEntity): SquirrelTarget | undefined {
  if (!feeders.is_feeder_entity(entity) || feeders.nut_count(entity) <= 0) return undefined;

  return target_ops.serialize_target(entity, "feeder", constants.names.nut, 1);
}

/**
 * The most desirable item that the squirrel can take from the entity, as a target, or nil.
 * With allow_empty_belt, an empty belt is a target without an item: a squirrel can still sit on it.
 */
export function choose_item(
  entity: LuaEntity,
  target_type: SquirrelTargetType,
  preferred_item_name?: string,
  allow_empty_belt?: boolean,
): SquirrelTarget | undefined {
  if (target_type === "belt") return choose_belt_item(entity, preferred_item_name, allow_empty_belt);
  if (target_type === "chest") return choose_chest_item(entity, preferred_item_name);
  if (target_type === "feeder") return choose_feeder_item(entity);

  return undefined;
}
