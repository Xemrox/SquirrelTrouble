# Release Checklist — squirrel_madness

Follow these steps in order. `<version>` is the new version, and `<last>` is the tag of the previous release. For the first release, skip everything that needs a previous one.

1. Raise `version` in `squirrel_madness/info.json`.
2. Compare the prototype names with the previous release: `git diff <last> -- squirrel_madness/prototypes src/prototypes squirrel_madness/scripts/constants.lua src/scripts/constants.ts`. The two paths in `squirrel_madness/` exist only in versions from before the port to TypeScript, and git accepts them without a file. Every renamed prototype needs a JSON file in `squirrel_madness/migrations/`. Give each migration file a new name, because saves remember the applied ones by name. Done when each removed name is either in a migration or removed on purpose.
3. Add a section for the version to `squirrel_madness/changelog.txt`:
   - a line of exactly 99 dashes, then `Version: <version>`, then `Date: ` and a date
   - categories with two spaces in front and a colon at the end, such as `  Features:`
   - entries with four spaces in front, such as `    - Squirrels ride belts.`, and six spaces for further lines of an entry
   - no tabs and no spaces at the end of a line
4. Run `pnpm test` and `pnpm run test:tooling`. Done when all tests pass. The second command also checks that the zip has all files that the mod uses, and no others except those that the test lists with a reason.
5. Run the other checks that [AGENTS.md](../AGENTS.md) asks for. Then commit and push to `main`. The checks on GitHub are off until [issue 1](https://github.com/Xemrox/SquirrelTrouble/issues/1) is done. When they are on, wait until they pass.
6. Run `pnpm run package`. It builds the mod without the option for tests, and packs it with FMTK, which leaves out the files listed under `package.ignore` in `squirrel_madness/info.json`. Done when the command prints `Created` and the path of `squirrel_madness_<version>.zip` in `dist/`. Without this line, do not use a zip that is there: it can be an older one. Git ignores `dist/`.
7. Ask the user to check the zip in the game, installed in place of the working folder: start a new game, load a save from the previous release, and open the changelog in the mod list. Then read `factorio-current.log`. Done when the user confirms all three and the log has no error about the mod or its changelog.
8. Ask the user before you publish. Then tag the commit with `v<version>` and push the tag. The user uploads the zip to the mod portal.
