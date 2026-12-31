// What a player sees while an entity is selected: shapes on the ground and, for some kinds, a panel at the left. This
// module draws, updates and removes both. A kind (survey station, feeder, squirrel) only says what to show.

import type {
  Color,
  LuaEntity,
  LuaGuiElement,
  LuaPlayer,
  LuaRenderObject,
  LuaSurface,
  MapPosition,
  PlayerIndex,
  uint32,
  uint64,
} from "factorio:runtime";
import type { SelectionPanel, SelectionRecord, StoredSelectionContent } from "../storage";

export type CircleParams = {
  color: Color;
  radius: number;
  width?: number;
  filled: boolean;
  target: LuaEntity;
  /** This module sets the last three. */
  surface?: LuaSurface;
  players?: PlayerIndex[];
  draw_on_ground?: boolean;
};

export type RectangleParams = {
  color: Color;
  width?: number;
  filled: boolean;
  left_top: MapPosition;
  right_bottom: MapPosition;
  /** This module sets the last three. */
  surface?: LuaSurface;
  players?: PlayerIndex[];
  draw_on_ground?: boolean;
};

/** The parameters of the method in LuaRendering. */
export type SelectionShape =
  | { method: "draw_circle"; params: CircleParams }
  | { method: "draw_rectangle"; params: RectangleParams };

/**
 * What a kind shows: `state` has the values that tests and debug tools read. A kind can add other values that it needs
 * again as `previous`.
 */
export interface SelectionContent extends StoredSelectionContent {
  /** It is missing after they are drawn. */
  shapes?: SelectionShape[] | undefined;
}

/** What a kind returns to show. */
export type DescribedSelection = SelectionContent & { shapes: SelectionShape[] };

export interface SelectionKind {
  /** The key in `storage` for what each player sees now. */
  storage_key: "survey_station_overlays" | "feeder_selection_overlays" | "squirrel_selection_overlays";
  /** The name of the GUI frame. A kind without a name shows no panel. */
  panel_name?: string;
  matches: (this: void, entity: LuaEntity) => boolean | undefined;
  /**
   * Returns nil to show nothing. `previous` is the last result (without shapes) while the same entity stays selected,
   * and nil for a new selection.
   */
  describe: (
    this: void,
    player: LuaPlayer,
    entity: LuaEntity,
    tick: uint32,
    previous: SelectionContent | undefined,
  ) => DescribedSelection | undefined;
}

/** What every kind has in its state. Each kind adds its own values. */
export interface SelectionState {
  unit_number?: uint64 | undefined;
  surface_index: uint32;
  render_ids: uint64[];
  render_count: uint32;
}

export interface SelectionView {
  current: (this: void, player: LuaPlayer | undefined) => LuaEntity | undefined;
  clear: (this: void, player_index: uint32) => boolean;
  show: (this: void, player: LuaPlayer, entity: LuaEntity, tick: uint32) => SelectionState | undefined;
  refresh_all: (this: void, tick: uint32) => void;
  /** Call this before the entity goes away. */
  clear_entity: (this: void, entity: LuaEntity) => void;
  clear_all: (this: void) => void;
  /** What the player sees now, or nil. */
  state: (this: void, player_index: uint32) => SelectionState | undefined;
}

function destroy_shapes(record: SelectionRecord): void {
  for (const render_id of record.render_ids) {
    const render_object = rendering.get_object_by_id(render_id);
    if (render_object && render_object.valid) render_object.destroy();
  }
}

function draw_shapes(player: LuaPlayer, entity: LuaEntity, shapes: SelectionShape[]): uint64[] {
  const render_ids: uint64[] = [];

  for (const { method, params } of shapes) {
    params.surface = entity.surface;
    params.players = [player.index];
    params.draw_on_ground = true;
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- each shape has the parameters of its method
    const draw = rendering[method] as (this: void, params: CircleParams | RectangleParams) => LuaRenderObject;
    render_ids.push(draw(params).id);
  }

  return render_ids;
}

function find_player(player_index: uint32): LuaPlayer | undefined {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the keys in the storage and Lua code are plain numbers
  return game.get_player(player_index as PlayerIndex);
}

/** What each player sees now. */
type Shown = LuaMap<uint32, SelectionRecord>;
type ShownByKind = Record<SelectionKind["storage_key"], Shown>;

function create(kind: SelectionKind): SelectionView {
  function get_shown(): Shown {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- each kind stores only content of its own
    const tables = storage as Partial<ShownByKind>;
    const known = tables[kind.storage_key];
    if (known) return known;

    // A save from before this table existed lacks it until ensure() runs.
    const created: Shown = new LuaMap();
    tables[kind.storage_key] = created;
    return created;
  }

  function find_frame(player: LuaPlayer): LuaGuiElement | undefined {
    const frame = kind.panel_name !== undefined ? player.gui.left[kind.panel_name] : undefined;
    return frame && frame.valid ? frame : undefined;
  }

  function draw_panel(player: LuaPlayer, name: string, panel: SelectionPanel): void {
    let frame = find_frame(player);
    if (frame) {
      frame.clear();
    } else {
      frame = player.gui.left.add({
        type: "frame",
        name,
        direction: "vertical",
        caption: panel.caption,
      });
      frame.style.minimal_width = panel.width;
    }

    const content = frame.add({ type: "flow", direction: "vertical" });
    content.style.vertical_spacing = 2;
    for (const caption of panel.labels) content.add({ type: "label", caption });
  }

  const view: SelectionView = {
    current(player) {
      const selected = player && player.valid ? player.selected : undefined;
      return selected && selected.valid && kind.matches(selected) ? selected : undefined;
    },

    clear(player_index) {
      const shown = get_shown();
      const record = shown.get(player_index);
      if (record) {
        destroy_shapes(record);
        shown.delete(player_index);
      }

      const player = find_player(player_index);
      const frame = player && player.valid ? find_frame(player) : undefined;
      if (frame) frame.destroy();

      return record !== undefined;
    },

    show(player, entity, tick) {
      const record = get_shown().get(player.index);
      const same_entity =
        record && record.unit_number === entity.unit_number && record.surface_index === entity.surface.index;
      const previous = same_entity ? record.content : undefined;
      const described = kind.describe(player, entity, tick, previous);

      if (!described) {
        view.clear(player.index);
        return undefined;
      }

      if (record) destroy_shapes(record);
      const render_ids = draw_shapes(player, entity, described.shapes);
      const content: SelectionContent = described;
      content.shapes = undefined;
      if (content.panel && kind.panel_name !== undefined) draw_panel(player, kind.panel_name, content.panel);

      get_shown().set(player.index, {
        unit_number: entity.unit_number,
        surface_index: entity.surface.index,
        render_ids,
        content,
      });

      return view.state(player.index);
    },

    refresh_all(tick) {
      const player_indices: uint32[] = [];
      for (const [player_index] of get_shown()) player_indices.push(player_index);

      for (const player_index of player_indices) {
        const player = find_player(player_index);
        const entity = view.current(player);
        if (player && entity) view.show(player, entity, tick);
        else view.clear(player_index);
      }
    },

    clear_entity(entity) {
      const player_indices: uint32[] = [];
      for (const [player_index, record] of get_shown()) {
        if (record.unit_number === entity.unit_number && record.surface_index === entity.surface.index)
          player_indices.push(player_index);
      }

      for (const player_index of player_indices) view.clear(player_index);
    },

    clear_all() {
      for (const [, player] of game.players) view.clear(player.index);
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- an empty table fits each kind
      (storage as ShownByKind)[kind.storage_key] = new LuaMap();
    },

    state(player_index) {
      const record = get_shown().get(player_index);
      if (!(record && record.content)) return undefined;

      const state: SelectionState = {
        unit_number: record.unit_number,
        surface_index: record.surface_index,
        render_ids: record.render_ids,
        render_count: record.render_ids.length,
      };
      for (const [key, value] of pairs(record.content.state)) state[key] = value;
      return state;
    },
  };

  return view;
}

// Lua code calls `lifecycle.new(kind)`, but a function in TypeScript cannot have this name.
export { create as new };
