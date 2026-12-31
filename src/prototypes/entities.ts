// constants.ts is pure data with no runtime references, so the data stage can share it rather than
// duplicating tuning numbers. Keep it that way.
import type {
  Animation,
  BoundingBox,
  Color,
  ContainerPrototype,
  CorpsePrototype,
  EntityPrototypeFlags,
  MinableProperties,
  RadarPrototype,
  RadiusVisualisationSpecification,
  RotatedAnimation,
  Sprite,
  SpritePrototype,
  TreePrototype,
  TreeVariation,
  UnitPrototype,
} from "factorio:prototype";
import * as constants from "../scripts/constants";

// Shows the feeder's protection radius while the item is in the cursor and while a placed feeder is
// selected, so belt coverage can be planned before committing to a position.
function feeder_radius_visualisation(): RadiusVisualisationSpecification {
  return {
    sprite: {
      filename: "__base__/graphics/entity/electric-mining-drill/electric-mining-drill-radius-visualization.png",
      width: 10,
      height: 10,
    },
    distance: constants.squirrel_feeder_protection_radius,
    offset: [0, 0],
    draw_in_cursor: true,
    draw_on_selection: true,
  };
}

function clone_container(source_name: string, name: string): ContainerPrototype {
  const source = data.raw.container[source_name];
  if (!source) {
    error("Expected base container prototype " + source_name + " to exist");
  }

  const prototype = table.deepcopy(source);
  prototype.name = name;
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- mining_time is required, but without a minable of the source there is no value to copy
  prototype.minable = prototype.minable ?? ({} as MinableProperties);
  prototype.minable.result = name;
  return prototype;
}

function remove_flag(flags: EntityPrototypeFlags | undefined, flag_name: string): EntityPrototypeFlags {
  if (!flags) {
    return [];
  }

  const filtered: EntityPrototypeFlags[number][] = [];

  for (const flag of flags) {
    if (flag !== flag_name) {
      filtered.push(flag);
    }
  }

  return filtered;
}

function make_feeder_repairable(prototype: ContainerPrototype, max_health: number): ContainerPrototype {
  prototype.flags = remove_flag(prototype.flags, "not-repairable");
  prototype.max_health = max_health;
  return prototype;
}

function feeder_picture(
  filename: string,
  shadow_filename: string,
  width: number,
  height: number,
  shadow_width: number,
  shadow_height: number,
  shadow_shift_x: number,
  shadow_shift_y: number,
): Sprite {
  return {
    layers: [
      {
        filename: filename,
        priority: "extra-high",
        width: width,
        height: height,
        shift: util.by_pixel(0.5, -2),
        scale: 0.5,
      },
      {
        filename: shadow_filename,
        priority: "extra-high",
        width: shadow_width,
        height: shadow_height,
        shift: util.by_pixel(shadow_shift_x, shadow_shift_y),
        draw_as_shadow: true,
        scale: 0.5,
      },
    ],
  };
}

function stash_picture(filename: string): Sprite {
  return {
    filename: filename,
    priority: "extra-high",
    width: 1024,
    height: 1024,
    shift: util.by_pixel(0, 6),
    scale: 0.0625,
  };
}

const squirrel_scale = 0.581818;
const squirrel_shift_x = 0.714844;
const squirrel_shift_y = -0.246094;
const squirrel_corpse_scale = squirrel_scale * 0.5;
const squirrel_shadow_tint: Color = { r: 0, g: 0, b: 0, a: 1 };
const squirrel_corpse_name = "squirrel-corpse";

function squirrel_animation_layer(
  filename: string,
  animation_speed: number,
  draw_as_shadow: boolean,
): RotatedAnimation {
  const layer: RotatedAnimation = {
    width: 132,
    height: 78,
    frame_count: 5,
    direction_count: 16,
    animation_speed: animation_speed,
    shift: util.by_pixel_hr(squirrel_shift_x, squirrel_shift_y),
    scale: squirrel_scale,
    stripes: [
      {
        filename: filename,
        width_in_frames: 8,
        height_in_frames: 10,
      },
    ],
  };

  if (draw_as_shadow) {
    layer.draw_as_shadow = true;
    layer.tint = squirrel_shadow_tint;
  }

  return layer;
}

function squirrel_animation(animation_speed: number): RotatedAnimation {
  return {
    layers: [
      squirrel_animation_layer("__squirrel_madness__/graphics/entities/squirrel/sq.png", animation_speed, false),
      squirrel_animation_layer("__squirrel_madness__/graphics/entities/squirrel/sq_shadow.png", animation_speed, true),
    ],
  };
}

function squirrel_run_animation(): RotatedAnimation {
  return squirrel_animation(0.3);
}

function squirrel_sitting_animation(): RotatedAnimation {
  return squirrel_animation(0.01);
}

function squirrel_corpse_animation(): RotatedAnimation {
  return {
    layers: [
      {
        filename: "__squirrel_madness__/graphics/entities/squirrel/sq_dead.png",
        priority: "extra-high",
        width: 137,
        height: 78,
        frame_count: 1,
        direction_count: 1,
        shift: util.by_pixel_hr(squirrel_shift_x, squirrel_shift_y),
        scale: squirrel_corpse_scale,
      },
      {
        filename: "__squirrel_madness__/graphics/entities/squirrel/sq_dead_shadow.png",
        priority: "extra-high",
        width: 119,
        height: 74,
        frame_count: 1,
        direction_count: 1,
        shift: util.by_pixel_hr(squirrel_shift_x, squirrel_shift_y),
        draw_as_shadow: true,
        tint: squirrel_shadow_tint,
        scale: squirrel_corpse_scale,
      },
    ],
  };
}

function configure_squirrel(prototype: UnitPrototype, animation: RotatedAnimation): UnitPrototype {
  prototype.icon = "__squirrel_madness__/graphics/icons/squirrel.png";
  prototype.icon_size = 64;
  prototype.flags = ["placeable-player", "placeable-off-grid", "not-repairable", "breaths-air"];
  prototype.subgroup = "capsule";
  remove_field(prototype, "factoriopedia_simulation");
  prototype.max_health = 30;
  prototype.healing_per_tick = 0;
  prototype.vision_distance = 15;
  prototype.movement_speed = 0.11;
  prototype.distance_per_frame = 0.11;
  prototype.collision_box = [
    [-0.15, -0.15],
    [0.15, 0.15],
  ];
  prototype.selection_box = [
    [-0.75, -0.75],
    [0.75, 0.75],
  ];
  prototype.hit_visualization_box = [
    [-0.15, -0.15],
    [0.15, 0.15],
  ];
  prototype.sticker_box = [
    [-0.15, -0.15],
    [0.15, 0.15],
  ];
  prototype.selectable_in_game = true;
  prototype.distraction_cooldown = 30;
  remove_field(prototype, "damaged_trigger_effect");
  remove_field(prototype, "absorptions_to_join_attack");
  remove_field(prototype, "working_sound");
  remove_field(prototype, "walking_sound");
  remove_field(prototype, "running_sound_animation_positions");
  remove_field(prototype, "water_reflection");
  prototype.ai_settings = prototype.ai_settings ?? {};
  prototype.ai_settings.destroy_when_commands_fail = false;
  prototype.run_animation = animation;
  prototype.attack_parameters = prototype.attack_parameters ?? {};
  remove_field(prototype.attack_parameters, "sound");
  prototype.attack_parameters.range = 0.01;
  prototype.attack_parameters.animation = table.deepcopy(animation);
  remove_field(prototype, "corpse");
  remove_field(prototype, "dying_explosion");
  remove_field(prototype, "dying_sound");

  // Each of them can also be a list. Then the field is missing, and the damage stays.
  const attack_action = prototype.attack_parameters.ammo_type?.action;
  const attack_delivery =
    attack_action && "action_delivery" in attack_action ? attack_action.action_delivery : undefined;
  const squirrel_attack_effects =
    attack_delivery && "target_effects" in attack_delivery ? attack_delivery.target_effects : undefined;

  if (squirrel_attack_effects && "damage" in squirrel_attack_effects) {
    squirrel_attack_effects.damage.amount = 0;
  }

  return prototype;
}

const survey_station_frame_count = 20;

// All layers need the same number of directions, but the shadow is one image.
function repeated_filename(filename: string, count: number): string[] {
  const filenames: string[] = [];
  for (let index = 0; index < count; index++) {
    filenames[index] = filename;
  }

  return filenames;
}

function create_survey_station(): RadarPrototype {
  const source = data.raw.radar?.["radar"];
  if (!source) {
    error("Expected base radar prototype to exist");
  }

  const prototype = table.deepcopy(source);

  prototype.name = "forest-survey-station";
  prototype.icon = "__squirrel_madness__/graphics/icons/forest-survey-station.png";
  prototype.icon_size = 64;
  remove_field(prototype, "icons");
  prototype.minable = { mining_time: 0.2, result: "forest-survey-station" };
  remove_field(prototype, "fast_replaceable_group");
  prototype.localised_name = ["entity-name.forest-survey-station"];
  prototype.localised_description = ["entity-description.forest-survey-station"];
  prototype.energy_usage = "60kW";
  prototype.energy_per_sector = "1J";
  prototype.energy_per_nearby_scan = "1J";
  prototype.max_distance_of_sector_revealed = 0;
  prototype.max_distance_of_nearby_sector_revealed = 0;
  prototype.radius_minimap_visualisation_color = [0, 0, 0, 0];
  remove_field(prototype, "working_sound");
  remove_field(prototype, "open_sound");
  remove_field(prototype, "close_sound");
  remove_field(prototype, "integration_patch");
  // A radar shows its pictures by rotation, not as an animation. Each
  // frame is one direction, so a full turn plays the animation once.
  prototype.rotation_speed = 0.01;
  prototype.pictures = {
    layers: [
      {
        filename:
          "__squirrel_madness__/graphics/entities/structures/forest-survey-station/radio-station-hr-animation-1.png",
        priority: "low",
        width: 160,
        height: 290,
        direction_count: survey_station_frame_count,
        line_length: 8,
        apply_projection: false,
        shift: util.by_pixel(0, -36),
        scale: 0.5,
      },
      {
        filename:
          "__squirrel_madness__/graphics/entities/structures/forest-survey-station/radio-station-hr-emission-1.png",
        priority: "low",
        width: 160,
        height: 290,
        direction_count: survey_station_frame_count,
        line_length: 8,
        apply_projection: false,
        shift: util.by_pixel(0, -36),
        scale: 0.5,
        draw_as_glow: true,
        blend_mode: "additive",
      },
      {
        filenames: repeated_filename(
          "__squirrel_madness__/graphics/entities/structures/forest-survey-station/radio-station-hr-shadow.png",
          survey_station_frame_count,
        ),
        lines_per_file: 1,
        line_length: 1,
        priority: "low",
        width: 400,
        height: 350,
        direction_count: survey_station_frame_count,
        apply_projection: false,
        shift: util.by_pixel(1, -34),
        draw_as_shadow: true,
        scale: 0.5,
      },
    ],
  };

  return prototype;
}

function clone_tree(source_name: string, new_name: string): TreePrototype {
  const source = data.raw.tree?.[source_name];
  if (!source) {
    error("Expected base tree prototype " + source_name + " to exist");
  }

  const prototype = table.deepcopy(source);
  prototype.name = new_name;
  prototype.localised_name = ["entity-name." + new_name];
  prototype.localised_description = ["entity-description." + new_name];
  remove_field(prototype, "autoplace");
  prototype.order = "a[tree]-z[" + new_name + "]";
  return prototype;
}

function clone_corpse(source_name: string, new_name: string): CorpsePrototype {
  const source = data.raw.corpse?.[source_name];
  if (!source) {
    error("Expected base corpse prototype " + source_name + " to exist");
  }

  const prototype = table.deepcopy(source);
  prototype.name = new_name;
  prototype.localised_name = ["entity-name." + new_name];
  prototype.localised_description = ["entity-description." + new_name];
  return prototype;
}

function clone_unit(source_name: string, new_name: string): UnitPrototype {
  const source = data.raw.unit?.[source_name];
  if (!source) {
    error("Expected base unit prototype " + source_name + " to exist");
  }

  const prototype = table.deepcopy(source);
  prototype.name = new_name;
  prototype.localised_name = ["entity-name." + new_name];
  prototype.localised_description = ["entity-description." + new_name];
  remove_field(prototype, "autoplace");
  prototype.order = "b[animal]-a[" + new_name + "]";
  return prototype;
}

const feeder = clone_container("wooden-chest", "squirrel-feeder");
feeder.radius_visualisation_specification = feeder_radius_visualisation();
make_feeder_repairable(feeder, 150);
feeder.icon = "__squirrel_madness__/graphics/icons/wooden-feeder-icon.png";
feeder.icon_size = 64;
feeder.inventory_size = 1;
remove_field(feeder, "fast_replaceable_group");
feeder.icon_draw_specification = { scale: 0, scale_for_many: 0 };
feeder.localised_description = ["entity-description.squirrel-feeder"];
feeder.picture = feeder_picture(
  "__squirrel_madness__/graphics/entities/structures/empty-wooden-feeder.png",
  "__squirrel_madness__/graphics/entities/structures/wooden-feeder-shadow.png",
  62,
  72,
  104,
  40,
  10,
  6.5,
);

const steel_feeder = clone_container("steel-chest", "steel-squirrel-feeder");
steel_feeder.radius_visualisation_specification = feeder_radius_visualisation();
make_feeder_repairable(steel_feeder, 400);
steel_feeder.icon = "__squirrel_madness__/graphics/icons/steel-feeder-icon.png";
steel_feeder.icon_size = 64;
steel_feeder.inventory_size = 2;
remove_field(steel_feeder, "fast_replaceable_group");
steel_feeder.icon_draw_specification = { scale: 0, scale_for_many: 0 };
steel_feeder.localised_description = ["entity-description.steel-squirrel-feeder"];
steel_feeder.picture = feeder_picture(
  "__squirrel_madness__/graphics/entities/structures/empty-steel-feeder.png",
  "__squirrel_madness__/graphics/entities/structures/steel-feeder-shadow.png",
  64,
  80,
  110,
  46,
  12,
  7,
);

// The nuts that scripts/feeders/nut_overlay.ts draws on a feeder. They have the canvas of the feeder, so shift
// and scale are those of feeder_picture.
function feeder_nuts(name: string, filename: string, width: number, height: number): SpritePrototype {
  return {
    type: "sprite",
    name: name,
    filename: filename,
    priority: "extra-high",
    width: width,
    height: height,
    shift: util.by_pixel(0.5, -2),
    scale: 0.5,
  };
}

const survey = create_survey_station();

const stash = clone_container("wooden-chest", "forest-stash");
stash.icon = "__base__/graphics/icons/wooden-chest.png";
stash.icon_size = 64;
stash.inventory_size = 8;
stash.icon_draw_specification = { scale: 0, scale_for_many: 0 };
remove_field(stash, "minable");
stash.max_health = 1000000;
stash.resistances = [
  { type: "physical", percent: 100 },
  { type: "impact", percent: 100 },
  { type: "explosion", percent: 100 },
  { type: "fire", percent: 100 },
  { type: "laser", percent: 100 },
  { type: "acid", percent: 100 },
  { type: "poison", percent: 100 },
  { type: "electric", percent: 100 },
];
remove_field(stash, "corpse");
remove_field(stash, "dying_explosion");
stash.localised_description = ["entity-description.forest-stash"];
stash.picture = stash_picture("__squirrel_madness__/graphics/entities/structures/stash.png");

const squirrel_corpse = clone_corpse("small-biter-corpse", squirrel_corpse_name);
squirrel_corpse.icon = "__squirrel_madness__/graphics/icons/squirrel.png";
squirrel_corpse.icon_size = 64;
squirrel_corpse.localised_name = ["entity-name.squirrel"];
squirrel_corpse.localised_description = ["entity-description.squirrel"];
squirrel_corpse.animation = squirrel_corpse_animation();
remove_field(squirrel_corpse, "decay_animation");
remove_field(squirrel_corpse, "direction_shuffle");

const squirrel = configure_squirrel(clone_unit("small-biter", "squirrel"), squirrel_run_animation());
squirrel.corpse = squirrel_corpse_name;
const panicked_squirrel = configure_squirrel(clone_unit("small-biter", "squirrel-panicked"), squirrel_run_animation());
panicked_squirrel.corpse = squirrel_corpse_name;
const sitting_squirrel = configure_squirrel(
  clone_unit("small-biter", "squirrel-sitting"),
  squirrel_sitting_animation(),
);
sitting_squirrel.corpse = squirrel_corpse_name;
panicked_squirrel.movement_speed = 0.22;
panicked_squirrel.distance_per_frame = 0.22;
panicked_squirrel.localised_name = ["entity-name.squirrel"];
panicked_squirrel.localised_description = ["entity-description.squirrel"];
panicked_squirrel.hidden = true;
sitting_squirrel.movement_speed = 0.01;
sitting_squirrel.distance_per_frame = 0.01;
sitting_squirrel.localised_name = ["entity-name.squirrel"];
sitting_squirrel.localised_description = ["entity-description.squirrel"];
sitting_squirrel.hidden = true;

const nut_tree_visual_scale = 1.5;

function scale_sprite(sprite: Animation | undefined, multiplier: number): void {
  if (sprite) {
    sprite.scale = (sprite.scale ?? 1) * multiplier;
  }
}

function scale_box(box: BoundingBox, multiplier: number): BoundingBox {
  // The type also allows names (left_top, x), but the trees of the base game use lists.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the type does not say which form a prototype uses
  const [left_top, right_bottom] = box as readonly [readonly [number, number], readonly [number, number]];
  const center_x = (left_top[0] + right_bottom[0]) / 2;
  const center_y = (left_top[1] + right_bottom[1]) / 2;
  const half_width = ((right_bottom[0] - left_top[0]) * multiplier) / 2;
  const half_height = ((right_bottom[1] - left_top[1]) * multiplier) / 2;

  return [
    [center_x - half_width, center_y - half_height],
    [center_x + half_width, center_y + half_height],
  ];
}

function nut_tree_variation(): TreeVariation {
  const source_tree = data.raw.tree?.["tree-05"];
  if (!source_tree || !source_tree.variations || !source_tree.variations[9]) {
    error("Expected base tree-05 variation j to exist");
  }

  const variation = table.deepcopy(source_tree.variations[9]);
  variation.trunk.filename = "__squirrel_madness__/graphics/entities/tree/nut-tree/nut-tree-trunk.png";
  variation.leaves.filename = "__squirrel_madness__/graphics/entities/tree/nut-tree/nut-tree-leaves_2.png";

  if (variation.normal) {
    variation.normal.filename = "__squirrel_madness__/graphics/entities/tree/nut-tree/nut-tree-normal.png";
  }

  if (variation.shadow) {
    variation.shadow.filename = "__squirrel_madness__/graphics/entities/tree/nut-tree/nut-tree-shadow.png";
  }

  scale_sprite(variation.trunk, nut_tree_visual_scale);
  scale_sprite(variation.leaves, nut_tree_visual_scale);
  scale_sprite(variation.normal, nut_tree_visual_scale);
  scale_sprite(variation.shadow, nut_tree_visual_scale);

  return variation;
}

const nut_tree_stump = clone_corpse("tree-01-stump", "nut-tree-stump");
nut_tree_stump.order = "d[remnants]-a[tree]-z[nut-tree-stump]";
nut_tree_stump.animation = [
  {
    filename: "__squirrel_madness__/graphics/entities/tree/nut-tree/nut-tree-stump.png",
    width: 56,
    height: 62,
    direction_count: 1,
    shift: util.by_pixel(1, -4),
    scale: 0.5,
  },
];

const nut_tree = clone_tree("tree-05", "nut-tree");
nut_tree.icon = "__base__/graphics/icons/tree-05.png";
nut_tree.icon_size = 64;
nut_tree.corpse = "nut-tree-stump";
nut_tree.remains_when_mined = "nut-tree-stump";
nut_tree.variations = [nut_tree_variation()];
nut_tree.variation_weights = [1];
if (nut_tree.collision_box) nut_tree.collision_box = scale_box(nut_tree.collision_box, nut_tree_visual_scale);
if (nut_tree.selection_box) nut_tree.selection_box = scale_box(nut_tree.selection_box, nut_tree_visual_scale);
nut_tree.emissions_per_second = { pollution: -0.003 };
// 10 nuts per harvest: two harvests stock a feeder past stocked_feeder_threshold. The old yield of 5
// made the mod's core mitigation cost four harvests per feeder and forty to fill a steel one.
nut_tree.minable = {
  mining_particle: "wooden-particle",
  mining_time: 0.55,
  result: "nut",
  count: 10,
};

const harvested_nut_tree = clone_tree("dry-tree", "nut-tree-harvested");
harvested_nut_tree.icon = "__base__/graphics/icons/dry-tree.png";
harvested_nut_tree.icon_size = 64;
harvested_nut_tree.emissions_per_second = { pollution: -0.0015 };
// Felling a picked nut tree yields the same wood as any vanilla tree. Harvesting is renewable and
// free; taking the wood is the permanent choice and carries the deforestation penalty.
harvested_nut_tree.minable = {
  mining_particle: "wooden-particle",
  mining_time: 0.35,
  result: "wood",
  count: 4,
};
harvested_nut_tree.localised_description = ["entity-description.nut-tree-harvested"];

const nut_sapling = clone_tree("dry-tree", "nut-sapling");
nut_sapling.icon = "__base__/graphics/icons/tree-04.png";
nut_sapling.icon_size = 64;
nut_sapling.emissions_per_second = { pollution: -0.0005 };
nut_sapling.minable = {
  mining_particle: "wooden-particle",
  mining_time: 0.2,
  result: "nut-sapling",
  count: 1,
};
nut_sapling.localised_description = ["entity-description.nut-sapling"];

// The condition that Space Age gives to the chests of the base game: no feeders on space platforms.
// Without Space Age, the game refuses to load a prototype with surface conditions.
if (mods["space-age"] !== undefined) {
  for (const prototype of [feeder, steel_feeder]) {
    prototype.surface_conditions = [{ property: "gravity", min: 0.1 }];
  }
}

data.extend<CorpsePrototype | UnitPrototype | TreePrototype | ContainerPrototype | SpritePrototype | RadarPrototype>([
  squirrel_corpse,
  squirrel,
  panicked_squirrel,
  sitting_squirrel,
  nut_tree_stump,
  nut_tree,
  harvested_nut_tree,
  nut_sapling,
  feeder,
  steel_feeder,
  feeder_nuts("wooden-feeder-nuts", "__squirrel_madness__/graphics/entities/structures/wooden-feeder-nuts.png", 62, 72),
  feeder_nuts("steel-feeder-nuts", "__squirrel_madness__/graphics/entities/structures/steel-feeder-nuts.png", 64, 80),
  survey,
  stash,
]);
