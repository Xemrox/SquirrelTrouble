# Factorio Rules — squirrel_madness

Rules for the Factorio 2.1 API that no tool checks. Many of these mistakes raise no error when the mod loads: they lose data silently, or crash only when the code runs. `pnpm run check:ts` finds the others, and each finding says what is wrong. The rules for the code itself are in [typescript.md](typescript.md).

## Stages

Before you write code that runs while the game starts or a save loads, or registers an event only under a condition, read `auxiliary/data-lifecycle.html` in the [local docs](#looking-up-the-api). It says what exists at each step and what causes desyncs.

| Stage | Files in `src/` | Its globals |
|---|---|---|
| settings | `settings*.ts` | `data`, `mods` |
| data | `data*.ts` and `prototypes/` | `data`, `mods`, `settings.startup` |
| runtime | everything else, such as `control.ts`, `scripts/` and `migrations/` | `game`, `script`, `storage` (once `global`), `prototypes`, `settings`, `remote`, `rendering`, `commands`, `rcon` |

A module that several stages load, such as [constants.ts](../src/scripts/constants.ts), uses none of these globals.

## Events

- Before you handle an event that the mod does not use yet, look it up in `events.html`, which also names its filter.
- Prefer event-driven bookkeeping and scheduled region updates over broad scans on every tick.
- For a new reaction, add a handler to the `handlers` that your package exports, with `handle()` from [event_binding.ts](../src/scripts/event_binding.ts). A custom input goes to `inputs`, by its name. When the package is new, also add it to the list in [runtime.ts](../src/scripts/runtime.ts), or its events never arrive. Importing a file registers nothing.
- Several packages can handle the same event. Their handlers run in the order of the list in `runtime.ts`. When the order matters, write the reason beside the package there.
- Repeated work is a job in the ordered list `jobs` in `runtime.ts`: `every(interval, run)` from [repeating_jobs.ts](../src/scripts/repeating_jobs.ts). It runs in each tick that is a multiple of the interval. So a package never handles `on_tick` or `on_nth_tick`, and never compares the tick with an interval to start such work. When the order matters, write the reason beside the job, and add each new job to the test of the order in [runtime_test.ts](../src/tests/runtime_test.ts). Jobs are not saved, so a changed interval needs no migration. A time that belongs to one record or player, such as the lock of the selected squirrel, stays with it.
- Work for a fixed moment is a [delayed task](#delayed-tasks), and not a job that searches for what is due.
- `handle_entities()` also takes filters, by the name or the type of the entity. A handler gets only what its own filters allow, and the binding builds the filter of the event from all handlers. So a filter saves time only when each handler of the event has one.
- What happens when an entity is built, removed, cloned or moved stands in the [description of its kind](#kinds-of-entities), and the filters come from it. `on_entity_damaged` arrives only for calm and sitting squirrels.
- The steps of `on_init` and `on_configuration_changed` are in `runtime.ts`, because their order goes back and forth between the packages.
- A handler must be the same for all players, or a joining player desyncs. So never choose handlers by the state of the game. [ADR 0001](adr/0001-own-event-binding.md) has the reasons for our own binding.

### Delayed tasks

A delayed task runs a named handler once, at a tick. Saves keep it. [delayed_tasks.ts](../src/scripts/delayed_tasks.ts) has the functions, and the example is the revenge wave in [waves.ts](../src/scripts/retaliation/waves.ts). For the task of an entity that can move, be cloned, or go away, the example is the growing tree in [lifecycle.ts](../src/scripts/habitat/lifecycle.ts). For a new task:

1. Add its name and the type of its data to `TaskData` in [storage.ts](../src/scripts/storage.ts). The data only says which record the task belongs to. It needs a `surface_index`, because the tasks of a deleted or cleared surface go away. When the record outlives its surface, as the pin in [feedback.ts](../src/scripts/retaliation/feedback.ts) does, let the cleanup remove it.
2. Write the handler with `on_due(name, run)`, and export it in the `tasks` of the package. When the package is new there, add its `tasks` to the list in `runtime.ts`. A task without a handler is logged and dropped.
3. Create the task with `run_at(tick, name, data)` or `run_after(delay, name, data)`, and store the id that it returns in the record. The tick must be a whole number after the current one. When the work can be overdue already, use `not_too_early(tick)`.
4. When the record goes away or gets another tick, call `cancel(id)`. The handler must also do nothing when the record is gone.
5. For the records in old saves, add a [migration](old-saves.md) that creates their tasks.

Tasks for the same tick run in the order in which they were created. They all run at one place in the list of the jobs: first, so that the regions count a tree that grew in the same tick.

### Kinds of entities

Each kind of entity that the mod reacts to has one description, an `EntityKind` from [entity_kinds.ts](../src/scripts/entity_kinds.ts). It says which names or types match, and what happens when such an entity is `built`, `removed`, `cloned` and `moved`. A missing answer is a type error. When nothing happens, the answer is `{ nothing_because: "<reason>" }`, and the game does not raise the event for this kind.

- The description stands in the package that owns the entity, for example in [feeders/module.ts](../src/scripts/feeders/module.ts), and the package adds `handlers_of(kind)` to its `handlers`. Only the description of the squirrels stands outside, in [squirrel_kind.ts](../src/scripts/squirrel_kind.ts), because other packages react too and import the package of the squirrels.
- No entity may match two kinds, or both react.
- A new name of a known kind, such as another feeder, goes into the list of names in [constants.ts](../src/scripts/constants.ts), which the description and the lookups use.
- Add a new kind to the test of the reasons in [runtime_test.ts](../src/tests/runtime_test.ts), and its names or types to the expected filters there.

## Entities, players and surfaces

- `surface.create_entity` ignores collisions and can place an entity on top of another. Call `surface.can_place_entity` first.
- `entity.destroy()` raises no event. Do the cleanup yourself, or pass `{ raise_destroy: true }` so that this mod and other mods receive `script_raised_destroy`.
- In remote view, `player.position` and `player.surface` are those of the map view. For the engineer, use `player.physical_position` and `player.physical_surface`.
- To keep something active around players, use [player_places.ts](../src/scripts/util/player_places.ts). It returns the place of the engineer and, in remote view, also the map view.
- For the other end of an underground belt, read `underground_belt_neighbour`. `belt_neighbours` does not contain that end.
- `surface.request_to_generate_chunks(position, radius)` and then `surface.force_generate_chunk_requests()` generate chunks at once, also in `on_init`.
- `inventory.get_item_count(name)` counts only items of normal quality. For all qualities, add up `count` over the entries of `get_contents()`.
- The inventories of crafting machines and labs are in [prototype-guidelines.md](prototype-guidelines.md#crafting-machines).

## Stored data

- Before you store a new kind of value, read `auxiliary/storage.html`. [Types of the storage](typescript.md#types-of-the-storage) says where a new key goes.
- Before you change the shape of stored data, or remove a key, read [old-saves.md](old-saves.md).

## Localised strings

A localised string takes at most **20 parameters**, without the key. For more, nest lists: each one counts as one parameter, up to 20 levels deep.

## Other mods

- Guard Space Age content with `mods["space-age"] !== undefined` in the data stage and `script.active_mods["space-age"] !== undefined` at runtime. Players need not load Space Age, but the mod may require that they own it: [ADR 0002](adr/0002-own-space-age-but-do-not-load-it.md).
- Guard changes to prototypes of optional dependencies as described in [prototype-guidelines.md](prototype-guidelines.md#data-stage).
- Before a remote call, check that `remote.interfaces["ModName"]?.["function_name"]` exists.

## Looking up the API

Before you call an API that the mod does not call yet, or one that the changelog lists as changed, look it up in this order. [api-online.md](api-online.md) has the addresses for a machine without Factorio, and links that also help with one.

1. Context7, to find the API and what it does: `pnpm dlx ctx7 docs /websites/lua-api_factorio_stable "<query>"`. Its snippets are partly rewritten summaries, so exact types and signatures can be wrong.
2. The local HTML docs in `doc-html/`, for exact types and signatures, e.g. `classes/LuaEntity.html`. They always match the installed version. The types of `typed-factorio` in the editor can belong to another version.
3. The local changelog, sections `Scripting` and `Modding`, to find what changed between versions: `data/changelog.txt`.
4. The local base game code, for a working example of a prototype: `data/base/prototypes/`.

The local paths start in the folder of the game:

| System | Standalone | Steam |
|---|---|---|
| Windows | `C:/Program Files/Factorio/` | `C:/Program Files (x86)/Steam/steamapps/common/Factorio/` |
| WSL | `/mnt/c/Program Files/Factorio/` | `/mnt/c/Program Files (x86)/Steam/steamapps/common/Factorio/` |
| Linux | where it was unpacked, e.g. `~/factorio/` | `~/.local/share/Steam/steamapps/common/Factorio/` |

If none of them exists, ask for the folder. If it has no `doc-html/`, like the headless server, take the API docs from [api-online.md](api-online.md).
