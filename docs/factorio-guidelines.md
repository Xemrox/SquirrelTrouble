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
- [runtime.ts](../src/scripts/runtime.ts) registers each event, custom input and `on_nth_tick` interval once. A handler there is a dispatcher: it validates the event, filters by entity, input or context, and calls the package. Extend the existing dispatcher for a new reaction.
- Extend the event filter too. For example, `on_entity_damaged` fires only for calm and sitting squirrels, so a reaction to damage on another entity never runs until that entity is in the filter.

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

- Guard Space Age content with `mods["space-age"] !== undefined` in the data stage and `script.active_mods["space-age"] !== undefined` at runtime.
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
