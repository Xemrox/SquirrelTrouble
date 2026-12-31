// The placeholder: an invisible item on a belt. It lies under a squirrel that sits there, so nothing else fits into its
// place, and the game moves it like any other item.

import type {
  DetailedItemOnLine,
  LuaEntity,
  LuaInventory,
  LuaSurface,
  LuaTransportLine,
  MapPosition,
  uint32,
} from "factorio:runtime";
import * as constants from "../constants";
import { square_around } from "../util/position";
import * as target_ops from "./target";

// An item can go to a belt beside the last one within one tick. Splitters are two tiles wide.
const SEARCH_RADIUS = 1.5;
// Farther than a long-handed inserter reaches, and than the items of a destroyed belt usually fall.
const TAKE_BACK_RADIUS = 4;

type FoundItem = LuaMultiReturn<[line: LuaTransportLine | undefined, item: DetailedItemOnLine | undefined]>;

export function find_on_line(line: LuaTransportLine, id: uint32): DetailedItemOnLine | undefined {
  for (const item of line.get_detailed_contents()) {
    if (item.unique_id === id) return item;
  }
  return undefined;
}

/** Finds the first item near the position that is accepted. */
function find_item_near(
  surface: LuaSurface,
  position: MapPosition,
  accept: (item: DetailedItemOnLine) => boolean,
): FoundItem {
  const area = square_around(position, SEARCH_RADIUS);
  for (const belt of surface.find_entities_filtered({ area, type: target_ops.BELT_TYPE_LIST })) {
    for (const line_index of $range(1, belt.get_max_transport_line_index())) {
      const line = belt.get_transport_line(line_index);
      for (const item of line.get_detailed_contents()) {
        if (accept(item)) return $multi(line, item);
      }
    }
  }
  return $multi(undefined, undefined);
}

/** Finds the placeholder near the place where it was one tick ago. */
export function find_near(surface: LuaSurface, position: MapPosition, id: uint32): FoundItem {
  return find_item_near(surface, position, (item) => item.unique_id === id);
}

/**
 * Puts a placeholder at this distance to the end of the line, also when other items have moved up in the meantime.
 * The game can move it a little to where it fits, even onto the belt before or after.
 */
export function put(line: LuaTransportLine, remaining: number): FoundItem {
  const surface = line.owner.surface;
  const position = line.get_line_item_position(remaining);
  const others = new LuaSet<uint32>();
  find_item_near(surface, position, (item) => {
    others.add(item.unique_id);
    return false;
  });

  const stack = { name: constants.names.belt_placeholder, count: 1 };
  if (!line.insert_at(remaining, stack)) line.force_insert_at(remaining, stack);
  return find_item_near(
    surface,
    position,
    (item) => item.stack.name === constants.names.belt_placeholder && !others.has(item.unique_id),
  );
}

/**
 * An inserter or a player can pick up the placeholder like any other item, and a destroyed belt drops it on the ground.
 * Nobody must keep it.
 */
export function take_back(surface: LuaSurface, position: MapPosition): void {
  for (const inserter of surface.find_entities_filtered({
    type: "inserter",
    position,
    radius: TAKE_BACK_RADIUS,
  })) {
    const hand = inserter.held_stack;
    if (hand.valid_for_read && hand.name === constants.names.belt_placeholder) hand.clear();
  }

  for (const dropped of surface.find_entities_filtered({ type: "item-entity", position, radius: TAKE_BACK_RADIUS })) {
    if (dropped.stack.name === constants.names.belt_placeholder) dropped.destroy();
  }

  for (const player of game.connected_players) {
    const inventory = player.get_main_inventory();
    const count = inventory ? inventory.get_item_count(constants.names.belt_placeholder) : 0;
    if (inventory && count > 0) inventory.remove({ name: constants.names.belt_placeholder, count });
  }
}

/**
 * A mined belt gives its items to the player or the robot, but the placeholder must not go with them. The buffer holds the
 * items from the mined entity, and is empty for a ghost.
 */
export function remove_from_mined(buffer: LuaInventory | undefined): void {
  if (buffer && buffer.length > 0) buffer.remove({ name: constants.names.belt_placeholder, count: buffer.length });
}

/** The clone of a belt also has clones of its items, but no squirrel sits there. */
export function remove_from_clone(belt: LuaEntity): void {
  for (const line_index of $range(1, belt.get_max_transport_line_index())) {
    const line = belt.get_transport_line(line_index);
    const count = line.get_item_count(constants.names.belt_placeholder);
    if (count > 0) line.remove_item({ name: constants.names.belt_placeholder, count });
  }
}

/** The position is the one where it was one tick ago. */
export function remove(surface: LuaSurface, position: MapPosition, id: uint32): void {
  const [, item] = find_near(surface, position, id);
  if (item) {
    item.stack.clear();
  } else {
    take_back(surface, position);
  }
}
