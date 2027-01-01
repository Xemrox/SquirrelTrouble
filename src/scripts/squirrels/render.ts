import type { SquirrelRecord } from "../storage";
import * as target_ops from "./target";

export function direction_to_orientation(direction: defines.direction): number {
  if (direction === defines.direction.east) return 0.25;
  if (direction === defines.direction.south) return 0.5;
  if (direction === defines.direction.west) return 0.75;
  return 0;
}

export function destroy_render(record: SquirrelRecord): void {
  if (record.render_id) record.render_id.destroy();
  if (record.render_count_id) record.render_count_id.destroy();

  record.render_id = undefined;
  record.render_count_id = undefined;
}

export function sync_render(record: SquirrelRecord): void {
  destroy_render(record);

  const entity = target_ops.resolve_entity_reference(record.entity);
  if (!(record.carrying && entity)) return;

  record.render_id = rendering.draw_sprite({
    sprite: `item/${record.carrying.name}`,
    target: { entity, offset: [0, -0.9] },
    surface: entity.surface,
    x_scale: 0.55,
    y_scale: 0.55,
    render_layer: "higher-object-under",
  });

  record.render_count_id = rendering.draw_text({
    text: tostring(record.carrying.count),
    target: { entity, offset: [0.45, -0.95] },
    surface: entity.surface,
    color: { r: 1, g: 1, b: 1, a: 1 },
    scale: 1.0,
    alignment: "center",
    vertical_alignment: "middle",
    use_rich_text: false,
  });
}
