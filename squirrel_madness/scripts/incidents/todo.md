# incidents/ — cleanup TODOs

> Captured after mechanical extraction. None of these are required for the move to be correct; each is a follow-up improvement.

## Low value / nice-to-have

### 4. Move `force_has_technology` gate out of `module.relocate_selected_squirrel`
- **Where:** `src/scripts/incidents/module.ts`, `module.relocate_selected_squirrel`
- **Action:** Move the technology check into the runtime `on_custom_input` dispatcher in `src/scripts/runtime.ts` so `module.relocate_selected_squirrel` is a pure mechanic that callers can invoke without repeating the guard. Low priority.
- **Why:** The procedural gate mixed into a mechanic function makes the function harder to test in isolation and harder to call from future input paths.

### 5. No internal split needed
- **Where:** `src/scripts/incidents/module.ts`
- **Decision:** Below the split threshold. Do not introduce sub-files unless the module grows substantially (e.g. dedicated query/reporting functions added later).
