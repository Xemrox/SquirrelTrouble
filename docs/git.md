# Git Usage — squirrel_madness

## Commit message format

Use conventional commits:

```
type: short imperative summary (≤72 chars)

- bullet list of meaningful details
- one line per logical change
```

Valid types: `feat`, `fix`, `refactor`, `chore`, `docs`, `test`.

Write the commit message to a temp file, then commit with `-F`:

```bash
printf 'type: short summary\n\n- bullet detail\n' > /tmp/commit_msg.txt
git commit -F /tmp/commit_msg.txt
```

## What to stage

Stage only files directly related to the change. Always review `git status` before staging and explicitly name each file or directory — do not use `git add -A` or `git add .`.

**Never stage without checking first:**
- `mod-list.json` — records which mods are enabled in the local Factorio install; not part of mod source
- `mod-settings.dat` — binary; local Factorio settings
- `.env`, credentials, or any secrets

## Working directory

Run git commands from the repository root, without a `cd` prefix.

## Auto-commit after substantial changes

Commit automatically after each substantial change without waiting for the user to ask. Work directly on `main`, and do not open pull requests. Before you push, run the checks that [AGENTS.md](../AGENTS.md#testing) asks for. If `main` on GitHub has new commits, run `git pull --rebase` first. A change is substantial if it:

- Creates or deletes a file
- Completes a self-contained piece of work (new feature, refactor, fix, docs update)

Do not commit after every tiny edit. Batch related edits (e.g. file + its locale entry + AGENTS.md update) into one commit. When in doubt, commit.

## Several agents at the same time

Each agent that changes files gets a worktree of its own:

```bash
pnpm run worktree agent/fix-120              # a new branch at origin/main
pnpm run worktree agent/next agent/fix-120   # one that builds on another branch
```

It creates `../<checkout>-worktrees/agent-fix-120/repo` with the settings, the packages and the mod for the tests, and runs a small test there. Keep logs and trial saves of the work in its parent folder. When the branch is on `main`, run `git worktree remove <folder>` and delete the parent folder.

## What not to do

- Never use `--no-verify` (bypass hooks)
- Never force-push to `main`
- Never amend a published commit — create a new one instead
- Never use `git add -A` or `git add .`
- Never combine git commands with `cd`
