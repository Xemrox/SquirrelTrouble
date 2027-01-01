// Everything that the mod stores. A new table or number needs its type, and one line in TABLES or NUMBERS.
// Otherwise it is a type error.
//
// The types describe the tables as they are in saves, so a change here needs a migration. Each table is plain data:
// a LuaMap or a LuaSet is only a table in Lua, without a metatable. The types of the data stay here, and the module
// that owns the data imports them.

import type {
  int32,
  LocalisedString,
  LuaCustomChartTag,
  LuaEntity,
  LuaPin,
  LuaRenderObject,
  MapPosition,
  uint32,
  uint64,
} from "factorio:runtime";
import { handle, type Handlers } from "./event_binding";
import type { QueueEntry } from "./util/due_queue";

// From scripts/regions/: factors, events, store, and queue.

/** What a stored region and its reports have in common. */
export interface RegionFactors {
  tree_count: number;
  sapling_count: number;
  nut_tree_count: number;
  harvested_nut_tree_count: number;
  feeder_count: number;
  stocked_feeders: number;
  empty_feeders: number;
  recent_tree_loss: number;
  recent_squirrel_deaths: number;
  recent_rough_handling: number;
  recent_relocations: number;
  instant_pollution: number;
  canopy_score: number;
  nut_tree_bonus: number;
  stocked_feeder_bonus: number;
  reforestation_bonus: number;
  relocation_bonus: number;
  empty_feeder_penalty: number;
  recent_tree_loss_penalty: number;
  squirrel_death_penalty: number;
  rough_handling_penalty: number;
  rolling_pollution_penalty: number;
  forest_health: number;
  forest_health_band: string;
  squirrel_unrest: number;
  squirrel_unrest_band: string;
  squirrel_trust: number;
  squirrel_trust_band: string;
  habitat_pressure: number;
  habitat_pressure_band: string;
  drivers: string[];
}

export interface RegionEvent {
  tick: uint32;
  amount: number;
}

/** A region as it is stored. */
export interface Region extends RegionFactors {
  surface_index: uint32;
  region_x: int32;
  region_y: int32;
  last_updated_tick: uint32;
  dirty: boolean;
  /** The reports call it rolling_pollution. */
  pollution: number;
  last_pollution_sample_tick?: uint32;
  pollution_samples: number[];
  tree_loss_events: RegionEvent[];
  squirrel_death_events: RegionEvent[];
  rough_handling_events: RegionEvent[];
  relocation_events: RegionEvent[];
}

export interface QueuedRegion {
  surface_index: uint32;
  region_x: int32;
  region_y: int32;
}

export interface PlayerRegionCenter {
  surface_index: uint32;
  x: int32;
  y: int32;
}

// From scripts/habitat/: lifecycle and tutorials.

/** A sapling or a harvested nut tree that becomes a nut tree. */
export interface TrackedTree {
  surface_index: uint32;
  position: MapPosition;
  mature_tick: uint32;
  /** The delayed task that lets it grow. */
  task_id: uint32;
}

export interface PendingReplacement {
  /** Its delayed task finds it with this id. */
  replacement_id: uint32;
  /** The delayed task that places the entity. */
  task_id: uint32;
  surface_index: uint32;
  position: MapPosition;
  name: string;
  due_tick: uint32;
}

/** The hints that a force has already seen. */
export interface ForceTutorials {
  deforestation_hint?: boolean;
  sapling_hint?: boolean;
  harvest_hint?: boolean;
  arboriculture_hint?: boolean;
  wildlife_diversion_hint?: boolean;
}

// From scripts/feeders/records.

export interface FeederRecord {
  surface_index: uint32;
  position: MapPosition;
  nut_count: uint32;
  stocked: boolean;
  nuts_drawing?: LuaRenderObject | undefined;
}

// From scripts/squirrels/: target, carrying, belt, state, intent, record, storage, and stash.

export type SquirrelTargetType = "belt" | "chest" | "feeder" | "stash";

export interface SquirrelTarget {
  target_type: SquirrelTargetType;
  /** It can be invalid. */
  entity: LuaEntity;
  unit_number?: uint64 | undefined;
  name: string;
  position: MapPosition;
  item_name?: string | undefined;
  count: uint32;
  /** The transport line of the item on a belt. */
  line_index?: uint32 | undefined;
}

/** The items that a squirrel carries: its loot, or the item that lay in its place on a belt. */
export interface CarriedItems {
  name: string;
  count: uint32;
  /** It is missing in a save of an older version, where the items are normal. */
  quality?: string;
  // Only an item from its place on a belt has these.
  health?: number;
  ammo?: number;
  durability?: number;
  spoil_percent?: number;
}

export interface BeltRide {
  /** The belt under the squirrel. */
  belt: SquirrelTarget;
  /** The transport line of this belt that carries the squirrel. */
  line_index: uint32;
  /** The distance to the end of this line. */
  remaining: number;
  /** The place of the squirrel on this line. */
  position: MapPosition;
  /** The item that blocks this place. It is missing when the squirrel blocks nothing. */
  placeholder_id?: uint32 | undefined;
  /** The squirrel only carries the item that lay in its place, and drops it when it leaves. */
  drops_item?: true | undefined;
}

export interface RegionActivity {
  last_theft_tick: uint32;
  grief_until_tick: uint32;
  last_spawn_tick: uint32;
}

export type SquirrelState = "calm" | "curious" | "mischievous" | "agitated" | "grieving";
export type SquirrelMode = "idle" | "roam" | "approach" | "inspect" | "blocking" | "retreat" | "flee";
export type SquirrelIntent = "feed" | "inspect" | "steal" | "deposit";

/** What each squirrel has, whatever it does. */
export interface SquirrelBase {
  squirrel_id: uint32;
  /** It can be invalid. */
  entity: LuaEntity;
  entity_unit_number?: uint64 | undefined;
  surface_index: uint32;
  region_x: int32;
  region_y: int32;
  home_position: MapPosition;
  /** A player relocated the squirrel, so it stays when no player is near. */
  relocated?: true;
  state: SquirrelState;
  carrying?: CarriedItems | undefined;
  next_decision_tick: uint32;
  action_due_tick: uint32;
  last_action_tick: uint32;
  last_loot_name?: string | undefined;
  stash_id?: uint32 | undefined;
  render_id?: LuaRenderObject | undefined;
  render_count_id?: LuaRenderObject | undefined;
  roam_step?: uint32;
}

/** The fear and the flight goal. They belong to no mode: they stay when the mode changes, and end with the fear. */
export interface SquirrelFear {
  feared_player_index?: uint32 | undefined;
  fear_until_tick?: uint32 | undefined;
  fear_position?: MapPosition | undefined;
  flight_goal_position?: MapPosition | undefined;
  /** The least distance to the goal so far. */
  flight_nearest_goal_distance?: number | undefined;
  /** When the squirrel reached that distance. */
  flight_nearest_goal_tick?: uint32 | undefined;
  /** How near the engineer can come to the goal. When it is missing, the default distance counts. */
  flight_goal_min_distance_squared?: number | undefined;
}

/**
 * The fields of all modes. A change of the mode leaves some of them behind, and older versions left more. So a record
 * can hold each of them in every mode, and only the type of its mode says which ones mean something.
 */
export interface SquirrelModeFields {
  intent?: SquirrelIntent | undefined;
  target?: SquirrelTarget | undefined;
  destination?: MapPosition | undefined;
  arrival_distance?: number | undefined;
  excursion_target?: SquirrelTarget | undefined;
  excursion_intent?: SquirrelIntent | undefined;
  blocking_until_tick?: uint32 | undefined;
  feeder_nibbles_remaining?: uint32 | undefined;
  belt_ride?: BeltRide | undefined;
  flee_last_progress_tick?: uint32;
  flee_last_progress_position?: MapPosition | undefined;
}

/** What the types of all modes share. */
export interface SquirrelInAnyMode extends SquirrelBase, SquirrelFear, SquirrelModeFields {
  mode: SquirrelMode;
}

export interface IdleSquirrel extends SquirrelInAnyMode {
  mode: "idle";
}

export interface RoamingSquirrel extends SquirrelInAnyMode {
  mode: "roam";
  destination: MapPosition;
  arrival_distance: number;
  /** A target that the squirrel saw from far away and roams towards. */
  excursion_target?: SquirrelTarget | undefined;
  excursion_intent?: SquirrelIntent | undefined;
}

export interface ApproachingSquirrel extends SquirrelInAnyMode {
  mode: "approach";
  intent?: SquirrelIntent | undefined;
  target: SquirrelTarget;
  destination: MapPosition;
  arrival_distance: number;
}

/** It looks at a chest without a theft. */
export interface InspectingSquirrel extends SquirrelInAnyMode {
  mode: "inspect";
  intent?: SquirrelIntent | undefined;
  target: SquirrelTarget;
}

/** It sits on a belt or eats at a feeder. */
export interface BlockingSquirrel extends SquirrelInAnyMode {
  mode: "blocking";
  /** When it is missing, it means "steal". */
  intent?: SquirrelIntent | undefined;
  target: SquirrelTarget;
  blocking_until_tick: uint32;
  /** Only on a belt. */
  belt_ride?: BeltRide | undefined;
  /** Only at a feeder. */
  feeder_nibbles_remaining?: uint32 | undefined;
}

export interface RetreatingSquirrel extends SquirrelInAnyMode {
  mode: "retreat";
  intent: "deposit";
  /** The stash. It is missing when no stash can take the loot. */
  target?: SquirrelTarget | undefined;
  destination: MapPosition;
  arrival_distance: number;
}

export interface FleeingSquirrel extends SquirrelInAnyMode {
  mode: "flee";
  /** It is missing while the squirrel rests at its flight goal or finds no way. */
  destination?: MapPosition | undefined;
  arrival_distance: number;
  flee_last_progress_tick: uint32;
  flee_last_progress_position?: MapPosition | undefined;
}

/** Everything that the mod stores about one squirrel. */
export type SquirrelRecord =
  | IdleSquirrel
  | RoamingSquirrel
  | ApproachingSquirrel
  | InspectingSquirrel
  | BlockingSquirrel
  | RetreatingSquirrel
  | FleeingSquirrel;

export interface RegionSquirrels {
  /** The squirrel ids. */
  ids: LuaMap<uint32, true>;
  count: uint32;
}

export interface RegionStashes {
  /** The stash ids. */
  ids: LuaMap<uint32, true>;
}

export interface ForestStash {
  stash_id: uint32;
  /** It can be invalid. */
  entity: LuaEntity;
  surface_index: uint32;
  region_x: int32;
  region_y: int32;
  position: MapPosition;
}

// From scripts/incidents/module, and from scripts/retaliation/: waves and feedback.

export type IncidentKind = "death" | "rough-handling" | "relocation";

export interface RevengeSource {
  name: string;
  position: MapPosition;
}

export interface Incident {
  incident_id: uint32;
  surface_index: uint32;
  player_index: uint32;
  kind: IncidentKind;
  tick: uint32;
  region_x: number;
  region_y: number;
  position: MapPosition;
  marker_position: MapPosition;
  message_key: string;
  /** A relocation has none. */
  severity?: number;
  /** Only a death has it. */
  retaliation_level?: number;
  /** Only a death has it. */
  revenge_source?: RevengeSource | undefined;
  destination_region_x?: number;
  destination_region_y?: number;
  destination_position?: MapPosition;
  destination_forest_health?: number;
  destination_squirrel_trust?: number;
  destination_habitat_pressure?: number;
  destination_tree_mass?: number;
  destination_score?: number;
}

export interface RetaliationIncident {
  incident_id: uint32;
  tick: uint32;
  severity: number;
  kind: IncidentKind;
}

export interface RetaliationWave {
  incident_id: uint32;
  trigger: IncidentKind;
  tick: uint32;
  severity: number;
  retaliation_level: number;
  target_position: MapPosition;
  source_position: MapPosition;
}

export interface PendingWave extends RetaliationWave {
  /** The delayed task that launches it. */
  task_id: uint32;
}

export interface LaunchedWave extends RetaliationWave {
  launched_tick: uint32;
  unit_name?: string;
  unit_count: uint32;
  unit_positions: MapPosition[];
  status: "no-source" | "no-units" | "launched";
}

/** The incidents of one player on one surface, and the waves that answer them. */
export interface RetaliationState {
  surface_index: uint32;
  player_index: uint32;
  recent_incidents: RetaliationIncident[];
  total_severity: number;
  pending_wave?: PendingWave | undefined;
  last_wave?: LaunchedWave | undefined;
}

/** A pin that a player sees until it expires, or an alert, which the game drops earlier. */
export interface RetaliationFeedback {
  kind: "death-site-pin" | "relocation-destination-pin" | "revenge-source-alert";
  player_index: uint32;
  incident_id: uint32;
  expires_tick: uint32;
  /** Only a pin has it, and its delayed task finds it with this id. */
  feedback_id?: uint32;
  /** Only a pin has it: the delayed task that removes it. */
  task_id?: uint32;
  /** Only a pin has it. */
  surface_index?: uint32;
  /** Only a pin has it. */
  tag?: LuaCustomChartTag | LuaPin;
  /** Only a death site has it. */
  tag_number?: uint32 | undefined;
  /** Only a pin has it. */
  position?: MapPosition | undefined;
  /** Only a death site has it. */
  text?: string;
  /** Only an alert has it. */
  entity?: LuaEntity;
  entity_unit_number?: uint64 | undefined;
  /** Only an alert has it. */
  message?: LocalisedString;
}

// From scripts/selection/: lifecycle, survey, feeder, and squirrel. And from scripts/relocation.

export interface SelectionPanel {
  caption: LocalisedString;
  width: uint32;
  labels: LocalisedString[];
}

export interface StoredSelectionContent {
  /** A kind of entity without a panel has none. */
  panel?: SelectionPanel;
  /** Each kind of entity has its own values. */
  state: object;
}

/** What a player sees while an entity is selected. */
export interface SelectionRecord {
  unit_number?: uint64 | undefined;
  surface_index: uint32;
  render_ids: uint64[];
  /** Overlays from before 2026-12-22 have none, until `on_configuration_changed` removes them. */
  content?: StoredSelectionContent;
}

interface RecordOf<Content extends StoredSelectionContent> extends SelectionRecord {
  content?: Content;
}

export interface SurveyState {
  powered?: boolean | undefined;
  region_count: uint32;
  member_regions: { region_x: number; region_y: number }[];
  exact_radius: number;
  tree_count: number;
  forest_health: number;
  squirrel_unrest: number;
  squirrel_trust: number;
  habitat_pressure: number;
}

export interface FeederState {
  stocked: boolean;
  radius: number;
}

export interface SquirrelPanelState {
  region_x: int32;
  region_y: int32;
  state: SquirrelState;
  habitat_pressure: number;
  habitat_pressure_band: string;
  relocation_available: boolean;
  relocation_locked: boolean;
  relocation_region_x?: int32;
  relocation_region_y?: int32;
  relocation_forest_health?: number;
  relocation_squirrel_trust?: number;
  relocation_habitat_pressure?: number;
  relocation_tree_mass?: number;
  relocation_candidate_count: uint32;
  local_radius?: number;
  belt_interest_radius?: number;
}

export interface RelocationCandidate {
  region_x: int32;
  region_y: int32;
  forest_health: number;
  squirrel_trust: number;
  habitat_pressure: number;
  tree_mass: number;
  score: number;
}

interface SurveySelectionContent extends StoredSelectionContent {
  state: SurveyState;
}

interface FeederSelectionContent extends StoredSelectionContent {
  state: FeederState;
}

export interface FoundRelocation {
  /** The region of the squirrel during the search. Searches from before 2026-12-31 have none. */
  origin?: { x: int32; y: int32 };
  destination?: RelocationCandidate | undefined;
  candidate_count: uint32;
}

interface SquirrelSelectionContent extends StoredSelectionContent {
  state: SquirrelPanelState;
  /** It is missing until the force has the technology for the relocation. */
  found?: FoundRelocation;
}

/** While a lock is there, the squirrel stays selected although the cursor has left it. */
export interface SquirrelSelectionLock {
  squirrel_id?: uint32 | undefined;
  squirrel_unit_number?: uint64 | undefined;
  surface_index: uint32;
  expires_tick: uint32;
  /** Locks from before 2026-05-16 have none. */
  next_refresh_tick?: uint32;
  clear_candidate_tick?: uint32 | undefined;
  skip_extend_until_tick?: uint32;
}

// From scripts/delayed_tasks.

/**
 * The data of each delayed task, by its name. It says which record the task belongs to, and `surface_index` lets the task go
 * together with its surface. Saves hold the names and the data, so a change needs a migration.
 */
export interface TaskData {
  "habitat.harvested_nut_tree": { surface_index: uint32; tree_id: uint32 };
  "habitat.replacement": { surface_index: uint32; replacement_id: uint32 };
  "habitat.sapling": { surface_index: uint32; tree_id: uint32 };
  "retaliation.pin": { surface_index: uint32; feedback_id: uint32 };
  "retaliation.wave": { surface_index: uint32; player_index: uint32 };
}

export type TaskName = keyof TaskData;

export interface DelayedTask {
  name: TaskName;
  data: TaskData[TaskName];
}

// The tables. A LuaMap<uint32, …> has gaps, and its keys are the same numbers in Lua. A list has no gaps.

/** The key is the surface index. */
type BySurface<Value> = LuaMap<uint32, Value>;
/** The key is `x,y` of a region or a chunk. */
type ByPlace<Value> = LuaMap<string, Value>;

type StoredTables = {
  /** A region of an old save has only some fields, until the store of the regions reads it and adds the others. */
  regions: BySurface<ByPlace<Partial<Region>>>;
  seeded_chunks: BySurface<LuaSet<string>>;
  /** By sapling id. */
  saplings: LuaMap<uint32, TrackedTree>;
  /** By the id of the harvested nut tree. */
  harvested_nut_trees: LuaMap<uint32, TrackedTree>;
  pending_entity_replacements: PendingReplacement[];
  /** By force index. */
  force_tutorials: LuaMap<uint32, ForceTutorials>;
  /** By unit number. */
  feeders: LuaMap<uint64, FeederRecord>;
  /** By squirrel id. */
  squirrels: LuaMap<uint32, SquirrelRecord>;
  /** The inner key is the stash id. */
  squirrel_stashes: BySurface<LuaMap<uint32, ForestStash>>;
  squirrel_region_activity: BySurface<ByPlace<RegionActivity>>;
  /** The last tick of the cooldown. The key is the unit number of the target as a text, or `surface:name:x:y`. */
  squirrel_target_cooldowns: LuaMap<string, uint32>;
  squirrel_region_index: BySurface<ByPlace<RegionSquirrels>>;
  /** The squirrel id by unit number. */
  squirrel_entity_index: LuaMap<uint64, uint32>;
  squirrel_stashes_by_region: BySurface<ByPlace<RegionStashes>>;
  /** How many squirrels are on their way to a stash, by stash id. */
  squirrel_stash_target_counts: LuaMap<uint32, uint32>;
  /**
   * The tick of the last rough handling. The key is `squirrel:id:player`, or `entity:unit number:player` for a squirrel
   * without a record. In old saves it is `unit number:player`, until such an entry expires.
   */
  squirrel_damage_attribution: LuaMap<string, uint32>;
  /** By incident id. */
  squirrel_incidents: LuaMap<uint32, Incident>;
  /** The key is `surface:player`. */
  squirrel_retaliation: LuaMap<string, RetaliationState>;
  squirrel_retaliation_feedback: RetaliationFeedback[];
  region_refresh_queue: QueuedRegion[];
  /** The key is `surface:x:y`. */
  region_refresh_enqueued: LuaMap<string, true>;
  /** The key is the player index, or `player:view` for the place that a player looks at in remote view. */
  player_region_centers: LuaMap<uint32 | string, PlayerRegionCenter>;
  /** By player index, like the next three. */
  survey_station_overlays: LuaMap<uint32, RecordOf<SurveySelectionContent>>;
  feeder_selection_overlays: LuaMap<uint32, RecordOf<FeederSelectionContent>>;
  squirrel_selection_overlays: LuaMap<uint32, RecordOf<SquirrelSelectionContent>>;
  squirrel_selection_locks: LuaMap<uint32, SquirrelSelectionLock>;
  /** The ids of the squirrels. */
  squirrel_active_belt_riders: LuaMap<uint32, true>;
  /** By task id. */
  delayed_tasks: LuaMap<uint32, DelayedTask>;
  /** When each task is due. A task that was cancelled still has its entry until then. */
  delayed_task_queue: QueueEntry[];
};

type StoredNumbers = {
  version: uint32;
  last_refresh_tick: uint32;
  next_sapling_id: uint32;
  next_harvested_nut_tree_id: uint32;
  next_entity_replacement_id: uint32;
  next_squirrel_id: uint32;
  next_squirrel_stash_id: uint32;
  next_squirrel_incident_id: uint32;
  next_squirrel_feedback_id: uint32;
  next_delayed_task_id: uint32;
};

declare global {
  const storage: StoredTables & StoredNumbers;
}

/** The storage of a save from before a key existed. The key is missing until `ensure()` runs. */
export type StorageBeforeEnsure = Partial<StoredTables & StoredNumbers>;

// What happens to the entries of a surface that is gone. A new surface can get the same index.

export type IsGone = (surface_index: uint32) => boolean;

/** The names of the tables with this type. */
type NameOf<Table> = {
  [Name in keyof StoredTables]: StoredTables[Name] extends Table ? Name : never;
}[keyof StoredTables];

/** The key is the surface index. */
function drop_by_key(name: NameOf<ReadonlyLuaMap<uint32, unknown>>, is_gone: IsGone): void {
  for (const [surface_index] of storage[name]) {
    if (is_gone(surface_index)) storage[name].delete(surface_index);
  }
}

/** The key starts with the surface index and a colon. A target cooldown can also have a unit number as its key. */
function drop_by_key_start(name: NameOf<ReadonlyLuaMap<string, unknown>>, is_gone: IsGone): void {
  for (const [key] of storage[name]) {
    const [start] = string.match(key, "^(%d+):");
    const surface_index = tonumber(start);
    if (surface_index !== undefined && is_gone(surface_index)) storage[name].delete(key);
  }
}

/** The key says nothing about the surface, and each entry has a surface_index. */
function drop_by_entry(name: "feeders" | "harvested_nut_trees" | "saplings", is_gone: IsGone): void {
  for (const [key, entry] of storage[name]) {
    if (is_gone(entry.surface_index)) storage[name].delete(key);
  }
}

/** The key says nothing about the surface, and the data of each entry has a surface_index. */
function drop_by_data(name: "delayed_tasks", is_gone: IsGone): void {
  for (const [key, { data }] of storage[name]) {
    if (is_gone(data.surface_index)) storage[name].delete(key);
  }
}

/** The table is a list, and each entry has a surface_index. */
function drop_from_list(name: NameOf<{ surface_index: uint32 }[]>, is_gone: IsGone): void {
  const lists: Record<typeof name, { surface_index: uint32 }[]> = storage;
  const kept: { surface_index: uint32 }[] = [];
  for (const entry of lists[name]) {
    if (!is_gone(entry.surface_index)) kept.push(entry);
  }
  lists[name] = kept;
}

// The cleanup of a surface leaves the entries of some tables alone. Each of these functions does nothing, and its name says why.

/** The entries belong to no surface. */
function has_no_surface(): void {}

/** Before this cleanup, `remove_data()` in surface_data.ts lets the squirrels package remove each squirrel, with these entries. */
function dropped_with_squirrels(): void {}

/** The entries go away without this cleanup. The comment beside the table says what removes them, and when. */
function leaves_later(): void {}

type DropEntries<Name> = (name: Name, is_gone: IsGone) => void;

const TABLES: { [Name in keyof StoredTables]: DropEntries<Name> } = {
  regions: drop_by_key,
  seeded_chunks: drop_by_key,
  saplings: drop_by_entry,
  harvested_nut_trees: drop_by_entry,
  pending_entity_replacements: drop_from_list,
  // No test can check this, but the type of the entries has no surface.
  force_tutorials: has_no_surface,
  feeders: drop_by_entry,
  squirrels: dropped_with_squirrels,
  squirrel_stashes: drop_by_key,
  squirrel_region_activity: drop_by_key,
  squirrel_target_cooldowns: drop_by_key_start,
  squirrel_region_index: drop_by_key,
  squirrel_entity_index: dropped_with_squirrels,
  squirrel_stashes_by_region: drop_by_key,
  squirrel_stash_target_counts: dropped_with_squirrels,
  // incidents.forget_expired_rough_handling(), in the first cleanup job after the cooldown of the entry.
  squirrel_damage_attribution: leaves_later,
  // incidents.forget_expired_incidents(), in the first cleanup job after the retaliation window. Only debug commands read them.
  squirrel_incidents: leaves_later,
  squirrel_retaliation: drop_by_key_start,
  // retaliation.forget_expired(), in the first cleanup job after the entry expires. The entries stay until then on purpose: the
  // game keeps some pins of such a surface, and only the entry can remove its pin.
  squirrel_retaliation_feedback: leaves_later,
  region_refresh_queue: drop_from_list,
  region_refresh_enqueued: drop_by_key_start,
  // regions.refresh_active_regions(), in the first tick in which the player is somewhere else. While the player stands on a
  // cleared surface, the entry stays, and is right.
  player_region_centers: leaves_later,
  // For all three overlays: selection.refresh_overlays(), at its next interval, because the selected entity is gone.
  survey_station_overlays: leaves_later,
  feeder_selection_overlays: leaves_later,
  squirrel_selection_overlays: leaves_later,
  // selection.refresh_locked_squirrel_selections(), within 30 ticks, because the squirrel is gone. Only the lock of a player who
  // was removed from the game stays. It does nothing.
  squirrel_selection_locks: leaves_later,
  squirrel_active_belt_riders: dropped_with_squirrels,
  delayed_tasks: drop_by_data,
  // delayed_tasks.run_due(), at the tick of the entry. Without its task, the entry does nothing.
  delayed_task_queue: leaves_later,
};

const NUMBERS: StoredNumbers = {
  version: 8,
  last_refresh_tick: 0,
  next_sapling_id: 1,
  next_harvested_nut_tree_id: 1,
  next_entity_replacement_id: 1,
  next_squirrel_id: 1,
  next_squirrel_stash_id: 1,
  next_squirrel_incident_id: 1,
  next_squirrel_feedback_id: 1,
  next_delayed_task_id: 1,
};

// Old saves still have these keys.
const REMOVED = [
  "squirrel_region_targets",
  "survey_station_panels",
  "squirrel_selection_panels",
  "squirrel_step_feedback",
  "squirrel_ignored_removals",
  "squirrel_belt_block_counts",
  "squirrel_last_cleanup_tick",
];

export function ensure(): void {
  // Before this function, any key can be missing, and a removed one can be there.
  const tables: { [Name in keyof StoredTables]?: object } = storage;
  for (const [name] of pairs(TABLES)) tables[name] = tables[name] ?? {};

  const numbers: Partial<StoredNumbers> = storage;
  for (const [name, first_value] of pairs(NUMBERS)) numbers[name] = numbers[name] ?? first_value;

  const old: Record<string, unknown> = storage;
  for (const name of REMOVED) old[name] = undefined;
}

// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- it ties the name to the function in TABLES
function drop_entries<Name extends keyof StoredTables>(name: Name, is_gone: IsGone): void {
  TABLES[name](name, is_gone);
}

/** These events can come before the first cleanup of an old save, so a key can still be missing. */
export const handlers: Handlers = {
  events: [
    handle<object>(
      [
        defines.events.on_chunk_generated,
        defines.events.on_surface_deleted,
        defines.events.on_surface_cleared,
        defines.events.on_research_finished,
      ],
      ensure,
    ),
  ],
};

export function drop_surfaces(is_gone: IsGone): void {
  for (const [name] of pairs(TABLES)) drop_entries(name, is_gone);
}
