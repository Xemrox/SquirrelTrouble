# retaliation/ — cleanup TODOs

> Captured during the mechanical extraction from runtime.lua. None of these are required for the move to be correct; each is a follow-up improvement.

## High value

### 1. Avoid runtime `require()` — Factorio forbids it
- **Where:** any future edit to `src/scripts/retaliation/module.ts` or its sub-modules (`waves.ts`, `feedback.ts`)
- **Action:** Put cross-module requires at the top of the file, not inside function bodies. If a cycle would form, restructure ownership (move the called function into the caller's module) rather than using a lazy require.
- **Why:** Factorio crashes on the first invocation of a function that contains an inline `require()` with "Require can't be used outside of control.lua parsing."

## Medium value

### 4. Annotate `connected_force_players` as intentionally private
- **Where:** `src/scripts/retaliation/feedback.ts`, `connected_force_players`
- **Action:** Add a comment: `// private: only retaliation uses this; promote to a shared util if a second consumer appears`.
- **Why:** Makes the "leave it here for now" decision visible to the next developer, preventing accidental promotion before it is actually needed.

## Low value / nice-to-have

### 5. Remove `module.storage_feedback()` once the debug remote has a reporting function
- **Where:** `src/scripts/retaliation/feedback.ts`, called by `debug_get_retaliation_feedback` in `src/scripts/debug/module.ts`
- **Action:** `module.storage()` is already removed. `module.storage_feedback()` stays because the debug remote reads the raw feedback entries. Give the debug remote a reporting function instead, then delete the accessor.
- **Why:** Raw storage exports bypass encapsulation; they exist only to serve the debug interface and should not outlive that need.
