import type { LocalisedString, LuaEntity, LuaPlayer, PlayerIndex, uint32 } from "factorio:runtime";
import * as constants from "../constants";
import * as regions from "../regions/module";
import * as relocation from "../relocation";
import * as squirrels from "../squirrels/module";
import type {
  FoundRelocation,
  RelocationCandidate,
  SelectionPanel,
  SquirrelPanelState,
  SquirrelSelectionLock,
  StorageBeforeEnsure,
} from "../storage";
import * as technologies from "../util/technologies";
import * as lifecycle from "./lifecycle";
import type { DescribedSelection, SelectionContent, SelectionShape, SelectionState, SelectionView } from "./lifecycle";

const LOCK_REFRESH_INTERVAL_TICKS = 10;
const LOCK_CLEAR_GRACE_TICKS = 20;

interface SquirrelContent extends SelectionContent {
  found?: FoundRelocation | undefined;
}

type DescribedSquirrel = DescribedSelection & SquirrelContent;

type SquirrelOverlayState = NonNullable<ReturnType<typeof squirrels.selection_overlay_state>>;

export interface SquirrelSelectionState extends SelectionState, SquirrelPanelState {}

function get_locks(): LuaMap<uint32, SquirrelSelectionLock> {
  const stored: StorageBeforeEnsure = storage;
  stored.squirrel_selection_locks ??= new LuaMap();
  return stored.squirrel_selection_locks;
}

function localized_squirrel_state(state: SquirrelPanelState["state"] | undefined): LocalisedString {
  return [`gui.squirrel-madness-squirrel-state-${state ?? "unknown"}`];
}

/** The search reads up to 168 regions, so it keeps the previous result while the squirrel stays in the same region. */
function find_relocation(
  player: LuaPlayer,
  squirrel: LuaEntity,
  tick: uint32 | undefined,
  previous: FoundRelocation | undefined,
): FoundRelocation | undefined {
  const origin = regions.position_to_region_coord(squirrel.position);
  const searched = previous && previous.origin;
  if (searched && searched.x === origin.x && searched.y === origin.y) return previous;

  if (!technologies.force_has_technology(player.force, constants.technologies.wildlife_relocation)) return undefined;

  const [destination, candidates] = relocation.find_destination(squirrel.surface, squirrel.position, tick ?? game.tick);
  return { origin, destination, candidate_count: candidates.length };
}

function add_relocation_labels(labels: LocalisedString[], found: FoundRelocation | undefined): void {
  const destination = found && found.destination;

  if (!found) {
    labels.push(["gui.squirrel-madness-squirrel-panel-relocation-locked"]);
  } else if (!destination) {
    labels.push(["gui.squirrel-madness-squirrel-panel-relocation-none"]);
  } else {
    labels.push(["gui.squirrel-madness-squirrel-panel-relocation-ready", destination.region_x, destination.region_y]);
    labels.push([
      "gui.squirrel-madness-squirrel-panel-relocation-destination",
      destination.forest_health,
      destination.squirrel_trust,
      destination.habitat_pressure,
      destination.tree_mass,
    ]);
    labels.push(["gui.squirrel-madness-squirrel-panel-relocation-candidates", found.candidate_count]);
  }
}

function add_relocation_state(state: SquirrelPanelState, destination: RelocationCandidate): void {
  state.relocation_available = true;
  state.relocation_region_x = destination.region_x;
  state.relocation_region_y = destination.region_y;
  state.relocation_forest_health = destination.forest_health;
  state.relocation_squirrel_trust = destination.squirrel_trust;
  state.relocation_habitat_pressure = destination.habitat_pressure;
  state.relocation_tree_mass = destination.tree_mass;
}

function describe_panel(
  squirrel: LuaEntity,
  view_state: SquirrelOverlayState,
  found: FoundRelocation | undefined,
  tick: uint32 | undefined,
): LuaMultiReturn<[SelectionPanel, SquirrelPanelState]> {
  const report = regions.get_region_report_by_coord(squirrel.surface, view_state.region_x, view_state.region_y, {
    fresh: true,
    tick,
  });
  const labels: LocalisedString[] = [
    ["gui.squirrel-madness-squirrel-panel-state", localized_squirrel_state(view_state.state)],
    ["gui.squirrel-madness-squirrel-panel-home", view_state.region_x, view_state.region_y],
    [
      "gui.squirrel-madness-squirrel-panel-pressure",
      report.habitat_pressure,
      [`message.squirrel-madness-band-${report.habitat_pressure_band}`],
    ],
  ];
  add_relocation_labels(labels, found);

  const state: SquirrelPanelState = {
    region_x: view_state.region_x,
    region_y: view_state.region_y,
    state: view_state.state,
    habitat_pressure: report.habitat_pressure,
    habitat_pressure_band: report.habitat_pressure_band,
    relocation_available: false,
    relocation_locked: found === undefined,
    relocation_candidate_count: found ? found.candidate_count : 0,
  };
  if (found && found.destination) add_relocation_state(state, found.destination);

  return $multi({ caption: ["entity-name.squirrel"], width: 300, labels }, state);
}

function debug_shapes(squirrel: LuaEntity, view_state: SquirrelOverlayState): SelectionShape[] {
  if (!constants.debug_squirrel_selection_overlay) return [];

  return [
    {
      method: "draw_circle",
      params: {
        color: { r: 0.95, g: 0.49, b: 0.12, a: 0.11 },
        radius: view_state.local_radius,
        filled: true,
        target: squirrel,
      },
    },
    {
      method: "draw_circle",
      params: {
        color: { r: 0.95, g: 0.18, b: 0.12, a: 0.95 },
        radius: view_state.belt_interest_radius,
        width: 2,
        filled: false,
        target: squirrel,
      },
    },
  ];
}

interface SquirrelSelection extends SelectionView {
  state: (this: void, player_index: uint32) => SquirrelSelectionState | undefined;
  show: (this: void, player: LuaPlayer, entity: LuaEntity, tick: uint32) => SquirrelSelectionState | undefined;
}

// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- describe() returns the values of SquirrelPanelState
const view = lifecycle.new({
  storage_key: "squirrel_selection_overlays",
  panel_name: "squirrel_madness_selected_squirrel_panel",
  matches: squirrels.is_squirrel_entity,
  describe(player, squirrel, tick, previous: SquirrelContent | undefined): DescribedSquirrel | undefined {
    const view_state = squirrels.selection_overlay_state(squirrel, tick);
    if (!view_state) return undefined;

    const found = find_relocation(player, squirrel, tick, previous && previous.found);
    const [panel, panel_state] = describe_panel(squirrel, view_state, found, tick);
    panel_state.local_radius = view_state.local_radius;
    panel_state.belt_interest_radius = view_state.belt_interest_radius;

    return { shapes: debug_shapes(squirrel, view_state), panel, state: panel_state, found };
  },
}) as SquirrelSelection;

export const current: (this: void, player: LuaPlayer | undefined) => LuaEntity | undefined = view.current;
export const clear: (this: void, player_index: uint32) => boolean = view.clear;
export const show: (
  this: void,
  player: LuaPlayer,
  entity: LuaEntity,
  tick: uint32,
) => SquirrelSelectionState | undefined = view.show;
export const refresh_all: (this: void, tick: uint32) => void = view.refresh_all;
export const clear_entity: (this: void, entity: LuaEntity) => void = view.clear_entity;
export const clear_all: (this: void) => void = view.clear_all;
export const state: (this: void, player_index: uint32) => SquirrelSelectionState | undefined = view.state;

/**
 * What the player has opened, but only if it is an entity. For an open armor item, player.opened is an equipment grid, and
 * reading its name or unit_number is an error.
 */
function opened_entity(player: LuaPlayer): LuaEntity | undefined {
  const opened = player.opened;
  return opened && opened.object_name === "LuaEntity" ? opened : undefined;
}

export function clear_lock(player_index: uint32): void {
  get_locks().delete(player_index);
}

export function reset(): void {
  clear_all();
  storage.squirrel_selection_locks = new LuaMap();
}

export function clear_player(player: LuaPlayer | undefined): void {
  if (!(player && player.valid)) return;

  clear_lock(player.index);
  clear(player.index);

  if (squirrels.is_squirrel_entity(opened_entity(player))) player.opened = undefined;
  if (squirrels.is_squirrel_entity(player.selected)) remove_field(player, "selected");
}

/** Starts the hold time again, except when this module selected the squirrel and not the player. */
function hold_selected(
  player: LuaPlayer,
  squirrel: LuaEntity,
  tick: uint32,
  from_lock_refresh: boolean | undefined,
): void {
  const lock = get_locks().get(player.index);
  const squirrel_id = squirrels.squirrel_id_for_entity(squirrel);

  if (
    lock &&
    (from_lock_refresh || (lock.skip_extend_until_tick !== undefined && tick <= lock.skip_extend_until_tick)) &&
    lock.squirrel_id === squirrel_id &&
    lock.squirrel_unit_number === squirrel.unit_number &&
    lock.surface_index === squirrel.surface.index
  ) {
    lock.clear_candidate_tick = undefined;
    return;
  }

  get_locks().set(player.index, {
    squirrel_id,
    squirrel_unit_number: squirrel.unit_number,
    surface_index: squirrel.surface.index,
    expires_tick: tick + constants.squirrel_selection_hold_ticks,
    next_refresh_tick: (lock && lock.next_refresh_tick) ?? tick,
    clear_candidate_tick: undefined,
  });
}

/** The lock ends with the hold time, or when the player points at the entity that they have opened. */
function lock_goes_on(player: LuaPlayer, lock: SquirrelSelectionLock, tick: uint32): boolean {
  if (tick > lock.expires_tick) return false;

  const selected = player.selected;
  const opened = opened_entity(player);
  return !(
    selected &&
    selected.valid &&
    opened &&
    opened.valid &&
    opened.unit_number !== undefined &&
    opened.unit_number === selected.unit_number
  );
}

function locked_squirrel(lock: SquirrelSelectionLock): LuaEntity | undefined {
  const locked = squirrels.entity_for_squirrel_id(lock.squirrel_id);
  return locked && locked.valid && squirrels.is_squirrel_entity(locked) && locked.surface.index === lock.surface_index
    ? locked
    : undefined;
}

function select_again(
  player: LuaPlayer,
  lock: SquirrelSelectionLock,
  locked: LuaEntity,
  tick: uint32,
): LuaEntity | undefined {
  lock.skip_extend_until_tick = tick + 1;
  player.update_selected_entity(locked.position);

  const refreshed = current(player);
  return refreshed && refreshed.unit_number === locked.unit_number ? refreshed : undefined;
}

export function refresh(
  player: LuaPlayer | undefined,
  tick: uint32,
  from_lock_refresh?: boolean,
): LuaEntity | undefined {
  if (!(player && player.valid)) return undefined;

  const squirrel = current(player);
  if (squirrel) {
    hold_selected(player, squirrel, tick, from_lock_refresh);
    return squirrel;
  }

  const lock = get_locks().get(player.index);
  if (!lock) return undefined;

  const selected = player.selected;
  if (selected && selected.valid) {
    lock.clear_candidate_tick = undefined;
  } else if (!squirrels.is_squirrel_entity(opened_entity(player))) {
    lock.clear_candidate_tick ??= tick;
    if (tick >= lock.clear_candidate_tick + LOCK_CLEAR_GRACE_TICKS) clear_lock(player.index);
    return undefined;
  }

  const locked = lock_goes_on(player, lock, tick) ? locked_squirrel(lock) : undefined;
  if (!locked) {
    clear_lock(player.index);
    return undefined;
  }

  return select_again(player, lock, locked, tick);
}

export function refresh_locked(tick: uint32): void {
  for (const [player_index, lock] of get_locks()) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the keys in the storage are plain numbers
    const player = game.get_player(player_index as PlayerIndex);
    if (player && player.valid) {
      const selected = current(player);
      const is_selected =
        selected && selected.unit_number === lock.squirrel_unit_number && selected.surface.index === lock.surface_index;
      // Keep lock stable while directly selected, but do not force reselection every tick.
      if (!is_selected && tick >= (lock.next_refresh_tick ?? 0)) {
        refresh(player, tick, true);
        const refreshed_lock = get_locks().get(player_index);
        if (refreshed_lock) refreshed_lock.next_refresh_tick = tick + LOCK_REFRESH_INTERVAL_TICKS;
      }
    }
  }
}

export function lock_state(player_index: uint32): SquirrelSelectionLock | undefined {
  return get_locks().get(player_index);
}
