import type { LuaEntity, MapPosition } from "factorio:runtime";

/**
 * With a target, the squirrel walks up to its edge. The game cannot find a way to a position inside a solid entity such
 * as a chest: the squirrel would wander off at once. The radius says how near the way must lead to the destination or to
 * the edge of the target.
 */
export function move_entity(
  entity: LuaEntity | undefined,
  destination: MapPosition,
  target?: LuaEntity,
  radius?: number,
): boolean {
  if (!(entity && entity.valid)) return false;

  const commandable = entity.commandable;
  if (!commandable) error(string.format("Expected squirrel entity '%s' to be commandable", entity.name));

  commandable.set_command({
    type: defines.command.go_to_location,
    destination,
    destination_entity: target,
    radius: radius ?? 0.8,
    distraction: defines.distraction.none,
  });

  return true;
}

export function stop_entity(entity: LuaEntity | undefined): void {
  if (!(entity && entity.valid)) return;

  const commandable = entity.commandable;
  if (!commandable) error(string.format("Expected squirrel entity '%s' to be commandable", entity.name));

  commandable.set_command({
    type: defines.command.stop,
    distraction: defines.distraction.none,
  });
}
