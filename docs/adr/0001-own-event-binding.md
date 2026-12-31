# 0001: Our own event binding, repeating jobs and delayed tasks

Accepted by the maintainer on 2026-12-31, in [#112](https://github.com/Xemrox/SquirrelTrouble/issues/112). All three parts are built: the event binding, the repeating jobs ([#114](https://github.com/Xemrox/SquirrelTrouble/issues/114)) and the delayed tasks ([#115](https://github.com/Xemrox/SquirrelTrouble/issues/115)).

## Problem

A mod has one handler for each event, and a second registration silently replaces the first one, also its filter. So one file called all packages, and repeated their entities in filters by hand. Five mechanisms decided when repeated work runs, and work for a fixed moment was found by searching through all entries.

## Decision

We build three parts in our own code:

1. **Event binding:** each package exports its handlers, and `src/scripts/runtime.ts` lists the packages in a fixed order. Only `src/scripts/event_binding.ts` registers with the game. It registers each event once, runs the handlers in the order of the list, and derives the filter from the handlers.
2. **Repeating jobs:** one ordered list in `src/scripts/runtime.ts` says which job runs at which interval. It is not saved.
3. **Delayed tasks:** a saved task runs a named handler at a tick.

## Reasons

- **All filters of an event are combined.** If only the filter of the first handler counted, the others would miss events, and nothing would report it.
- **The order comes from an explicit list.** If it came from the imports, moving an import would change the behavior.
- **Repeating jobs are not saved.** They are fixed in the code, so a changed interval needs no migration.
- **A delayed task stores the name of its handler,** because a save cannot hold a function.
- **A delayed task only names its record.** The record stays the single truth, so nothing can contradict it.

## Consequences

- A package that is missing in the list of `runtime.ts` gets no events. The runtime tests raise the real events, so they notice it.
- Handlers cannot change while the game runs. Nothing needs it, and all players must have the same handlers.
- A new name for a delayed task needs a migration. Otherwise, the game logs the old name and drops the task.
- The binding understands only filters by the name and the type of an entity, because it checks them itself when several handlers share an event.
