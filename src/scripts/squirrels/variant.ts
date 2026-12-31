import type { LuaEntity } from "factorio:runtime";
import * as constants from "../constants";
import type { SquirrelRecord } from "../storage";
import * as record_ops from "./record";
import * as render_ops from "./render";
import * as storage_ops from "./storage";
import * as target_ops from "./target";

function create_variant_entity(entity: LuaEntity, name: string, orientation: number): LuaEntity | undefined {
  const replacement = entity.surface.create_entity({
    name,
    position: entity.position,
    force: entity.force,
    create_build_effect_smoke: false,
    spawn_decorations: false,
  });
  if (!(replacement && replacement.valid)) return undefined;

  replacement.health = math.min(entity.health ?? replacement.max_health, replacement.max_health);
  replacement.orientation = orientation;
  return replacement;
}

/** Lets the pins of the players follow the squirrel. The game removes a pin when all its targets are gone. */
function hand_over_pins(entity: LuaEntity, replacement: LuaEntity): void {
  for (const [, player] of game.players) {
    for (const pin of player.get_pins()) {
      const { targets } = pin;
      if (targets.includes(entity)) {
        pin.targets = targets.map((target) => (target === entity ? replacement : target));
      }
    }
  }
}

/** Returns the entity that the squirrel has now. The old one is gone when the variant changed. */
export function ensure_entity_variant(
  record: SquirrelRecord | undefined,
  desired_name: string,
  direction?: defines.direction,
): LuaEntity | undefined {
  const entity = record && target_ops.resolve_entity_reference(record.entity);
  if (!(record && entity && entity.valid)) return undefined;

  if (entity.name === desired_name) {
    if (direction !== undefined) entity.orientation = render_ops.direction_to_orientation(direction);
    return entity;
  }

  render_ops.destroy_render(record);

  // The game always reports direction 0 for a unit, so only the orientation tells where the squirrel faces.
  const orientation = direction !== undefined ? render_ops.direction_to_orientation(direction) : entity.orientation;
  const replacement = create_variant_entity(entity, desired_name, orientation);
  if (!replacement) return entity;

  record_ops.replace_record_entity(record, replacement);
  hand_over_pins(entity, replacement);
  entity.destroy();
  render_ops.sync_render(record, replacement);
  return replacement;
}

export function normalize_entity_variants(): void {
  for (const [, record] of storage_ops.get_squirrel_store()) {
    const entity = target_ops.resolve_entity_reference(record.entity);
    if (entity && entity.valid && entity.name === constants.names.squirrel_panicked) {
      ensure_entity_variant(record, constants.names.squirrel);
    }
  }
}
