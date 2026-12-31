// Draws the nuts on a feeder. The feeder itself is one entity, whether it is empty or filled.

import type { LuaEntity } from "factorio:runtime";
import * as constants from "../constants";
import type { FeederRecord } from "../storage";

const SPRITE_BY_NAME: Record<string, string> = {
  [constants.names.feeder]: "wooden-feeder-nuts",
  [constants.names.steel_feeder]: "steel-feeder-nuts",
};

export function remove(record: FeederRecord | undefined): void {
  if (record && record.nuts_drawing) {
    record.nuts_drawing.destroy();
    record.nuts_drawing = undefined;
  }
}

/** Returns whether the drawing changed. */
export function sync(record: FeederRecord, entity: LuaEntity, has_nuts: boolean): boolean {
  const shown = record.nuts_drawing !== undefined && record.nuts_drawing.valid;
  if (shown === has_nuts) return false;

  remove(record);
  if (has_nuts) {
    const sprite = SPRITE_BY_NAME[entity.name];
    if (sprite === undefined) error(`No picture of the nuts for ${entity.name}`);

    record.nuts_drawing = rendering.draw_sprite({
      sprite,
      // No offset: the sprite has the shift of the feeder picture, and an offset would change the sorting.
      target: entity,
      surface: entity.surface,
      // The layer of the feeder. What stands south of the feeder covers the nuts like it covers the feeder.
      render_layer: "object",
    });
  }
  return true;
}
