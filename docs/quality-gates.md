# Quality Gates — squirrel_madness

`pnpm run lint:lua` runs luacheck and `pnpm run lint:rules`, our own [rules for Lua code](../scripts/check-lua-rules.js) that no other tool knows. Each finding says what to do instead. To add a rule, give it a message there, and a bad and a good example in [its test](../tools/tests/check-lua-rules.test.js).

The CRAP check, both kinds of coverage, and the mutation tests measure the mod in both languages: the Lua code in `squirrel_madness/scripts/` and the [TypeScript code](#typescript-code) in `src/scripts/`. They run the tests with the [built mod](typescript.md), like `pnpm test`, and build it themselves. Results always name the files in these two folders, not those in `dist/`. The numbers of the last Lua version are in a [record](typescript.md#record-of-the-lua-version).

Two gates go beyond `pnpm test`: the **CRAP check** finds complex functions with too few tests. **Mutation tests** find tests that do not notice wrong code. Both also measure our [tools](#crap-check-of-the-node-scripts): the Node scripts in `scripts/` and the TypeScript tools in `tooling/`. The [mutation check](#mutation-check) runs them for the scripts that you changed, on your computer and after every push to `main`. We push without pull requests, so run both before you push, because on GitHub they only report a problem that is already on `main`. Work with several pushes needs the mutation check [only once](#mutation-check).

**All GitHub Actions of this fork are turned off** until [issue 1](https://github.com/Xemrox/SquirrelTrouble/issues/1) is done. Until then, nothing that this page says about GitHub happens: no checks after a push, no nightly run, no new points on the dashboard, and no `gh workflow run`. So checks that run only on GitHub for your system need WSL or Linux for now.

## Setup

| | Windows without WSL | WSL | Linux |
|---|---|---|---|
| `pnpm test`, `pnpm run check:crap`, `pnpm run check:crap:node`, `pnpm run lint:rules` | yes | yes | yes |
| `pnpm run lint:lua`, `pnpm run check:types` | runs on GitHub after the push | yes | yes |
| `pnpm run test:mutation` and `pnpm run check:mutation` for [Node scripts](#mutation-tests-of-the-node-scripts) and [tools in `tooling/`](#mutation-tests-of-the-tools-in-tooling) | yes | yes | yes |
| `pnpm run test:mutation` and `pnpm run check:mutation` for Lua scripts | runs on GitHub, see [Mutation tests](#mutation-tests) | needs a Linux Factorio, see below | yes |
| `pnpm run test:mutation` and `pnpm run check:mutation` for [TypeScript modules](#mutation-tests-of-the-typescript-modules) | yes, but nobody tried it yet | needs a Linux Factorio, see below | yes |

1. Install Node.js 22.18 or newer and run `pnpm install` in the root of the repository. In WSL, `pnpm run lint:lua` also needs glibc 2.38 or newer, for example from Ubuntu 24.04. Ubuntu 22.04 is too old.
2. Create `.env.local` in the root of the repository with the path to Factorio 2.1. Use only the line for your system:

   ```bash
   # Windows without WSL, with forward slashes
   FACTORIO_PATH="C:/Program Files/Factorio/bin/x64/factorio.exe"
   # WSL
   FACTORIO_PATH="/mnt/c/Program Files/Factorio/bin/x64/factorio.exe"
   # Linux, where the headless server is enough
   FACTORIO_PATH="/home/me/factorio/bin/x64/factorio"
   ```

   On Linux, [install-factorio.ts](../tooling/install-factorio.ts) installs the headless server in the version that [factorio-version.sh](../tools/factorio-version.sh) names, here to `/home/me/factorio/`. It needs `curl`, `tar`, `xz` and Node.js 22.18 or newer, but no `pnpm install`:

   ```bash
   node tooling/install-factorio.ts /home/me
   ```

   A second run downloads nothing, until the version changes. Then it moves the old installation to a folder `factorio-old-*` beside the new one, because it can hold saves. It never replaces a folder `factorio` that it did not install itself.

   If you use one checkout on Windows and in WSL, leave `FACTORIO_PATH` out of this file, because both systems read it but write paths differently. Set it as an environment variable in each system instead. Do not run the tests on both systems at the same time: they share `../.factorio-test/`.

3. If `../.factorio-test/mods/` contains no `factorio-test_*.zip`, create the folder and copy the zip from `tools/factorio-test/` into it. The automatic download needs a Factorio login.
4. Run `pnpm run check:crap`. The setup is done when the output contains `Tests: <n> passed (<n> total)` with two equal numbers, and `CRAP check: <n> functions, 0 new or worse above 15` twice: first for the Node scripts and the tools, then for the mod.

### Linux Factorio for mutation tests in WSL

1. Install the headless Linux server with the script from the [setup](#setup). Choose a folder in the Linux file system, because `/mnt/c` is slow:

   ```bash
   node tooling/install-factorio.ts ~/factorio-headless
   ```

2. Add a second path to `.env.local`, and leave `FACTORIO_PATH` on the Windows game:

   ```bash
   FACTORIO_LINUX_PATH="/home/me/factorio-headless/factorio/bin/x64/factorio"
   ```

3. Run `pnpm run test:mutation src/scripts/squirrels/cooldowns.ts`. The setup is done when the output contains `Mutation score:`.

## Dashboard

<https://yulivee.github.io/SquirrelTrouble/metrics/> shows how the test count, the line and branch coverage, and the CRAP scores develop. Its heatmap leads from a module to its files and functions. It also shows which functions are both complex and badly tested. Every push to `main` that passes all checks adds one point, so after a failed run the page shows the last good merge. A merge that changes only documentation adds no point, because it is not measured.

The mutation scores are those of the Lua scripts, because a total of both languages would say nothing: the tools make [different changes](#mutation-tests-of-the-typescript-modules). They come from the [nightly run](#mutation-tests), so they can belong to an older commit than the other numbers. The page names that commit. Click a tile of the heatmap to see which changes no test notices in a file.

The dashboard shows only the Lua functions. The TypeScript functions are not on it yet.

- [collect-metrics.js](../scripts/collect-metrics.js) reads the numbers from the last `pnpm run check:crap` and `pnpm run test:branches`. The `metrics` artifact of the run on GitHub holds the result.
- [publish-metrics.sh](../scripts/publish-metrics.sh) adds the totals to `history.jsonl` on the `metrics` branch and keeps the functions of the newest merge in `latest.json`. For the mutation scores it does the same with `mutation-history.jsonl` and `mutation-latest.json`. This branch holds the only copy of the history, so do not delete it.
- [collect-mutation-metrics.js](../scripts/collect-mutation-metrics.js) joins the results of all Lua scripts. It fails when one is missing, so the page never shows an incomplete night.
- [tools/dashboard/index.html](../tools/dashboard/index.html) is the page. To preview it, put the four files from the `metrics` branch next to it and serve the folder, for example with `pnpm dlx http-server tools/dashboard`. Do not commit these files.
- The root of the site is free for a page that presents the mod. Each deployment replaces the whole site, so the `dashboard` jobs in [checks.yml](../.github/workflows-disabled/checks.yml) and [mutation.yml](../.github/workflows-disabled/mutation.yml) must both publish that page together with the dashboard.

On the dashboard, line coverage and [branch coverage](#branch-coverage) count only code inside functions. A function that no test calls counts as not covered.

## CRAP check

The score of a function rises with its complexity and falls with its line coverage, the share of its lines that ran. The formula and the limit are at the top of [check-crap.ts](../tooling/check-crap.ts). Full coverage brings the score down to the complexity, so split a function whose complexity alone is above the limit. For every other function that fails, add tests.

`pnpm run check:crap` checks both languages, with the same formula, limit, and report. First it checks the [Node scripts and the tools](#crap-check-of-the-node-scripts), and it stops there when one of their functions fails. Then it builds the mod, runs the runtime tests, and checks the code of the mod, in Lua and in TypeScript together. On GitHub, two jobs check the two languages, so a run always shows the results of both.

`tools/crap-baseline.json` holds the older Lua functions above the limit, each with the score it may have at most. TypeScript functions have no entries: none of them may be above the limit. Its key is the file path and the function name. Change it in two cases only:

- **You moved or renamed a listed function:** edit its key by hand and keep the score. Otherwise the check treats it as new.
- **You improved a listed function:** after `pnpm run check:crap`, run `node tooling/check-crap.ts --update-baseline`. It only lowers scores and removes entries. When any function is new or worse, it fails and changes nothing, so fix that function first.

### TypeScript code

The game counts the lines of the Lua code that TypeScriptToLua generates. [typescript-coverage.ts](../tooling/typescript-coverage.ts) translates them with the source maps, so the report names the TypeScript file, function, and line. [functions.ts](../tooling/functions.ts) counts the complexity in the TypeScript code, with the [same branches](#crap-check-of-the-node-scripts) as for the Node scripts.

One TypeScript line often becomes several Lua lines, and can hold code of several functions. These rules decide what counts:

- **A line counts for the function that its code belongs to.** So the first line of a function counts for the code around it, but a default value in this line counts for the function itself.
- **A line is covered only when all its Lua lines ran.** For example, `if (x) return y;` is not covered when `x` was never true, and `for (…; i++)` is not when no round came to its end.
- **Operands on lines of their own count one by one.** When `&&`, `||`, or `? :` goes over several lines, the line of an operand that never ran is not covered. The build prints such an operand in a Lua line of its own with [line-printer.ts](../tooling/line-printer.ts), also for a release. Operands in one line count together, as in Lua: only the branch coverage tells them apart.
- **An arrow function that no test calls is not covered**, also when the code around it in the same line ran. The whole line then counts as not covered.
- **Lines without code of ours do not count**, such as imports, code outside of functions, and helper code that TypeScriptToLua adds. The game also has no instruction for the line of a `break` or `continue`, or for a last operand that is only a constant or a local variable, so such a line does not count when the function ran.
- **A function that no test calls counts as not covered.** The report names each module of which no test runs a function.

Several functions in the same line of the generated Lua code count as not covered, also when tests call them, because the game cannot tell them apart. An example is `(a) => (b) => a + b`. When this lifts a score above the limit, the check says so. Then give the inner function a name in a statement of its own.

Do not change `src/scripts/` or build the mod while `pnpm run check:crap` runs: it stops with an error then, because the coverage does not fit the code. `node tooling/check-crap.ts` alone also stops when the code is newer than the last coverage run.

### CRAP check of the Node scripts

`pnpm run check:crap:node` checks only our tools: the Node scripts in `scripts/`, and the TypeScript files in `tooling/`. It takes about 1.5 minutes and needs no Factorio. On GitHub, the job `Node tests and luacheck` runs it after every push.

[check-crap-node.ts](../tooling/check-crap-node.ts) builds the mod, because [some tests read it](typescript.md#node-tests-of-the-built-mod). Then it runs the tests in `tools/tests/` and `tooling/tests/` together with the coverage of Node, and fails when one of them fails. These differences to the Lua code matter:

- There is no baseline: no function of a script may be above the limit. For a tool in `tooling/`, this counts as soon as the tool or [its own test](#mutation-tests-of-the-tools-in-tooling) changed since `origin/main`, committed or not. The check only lists the functions above the limit in the other tools, because they are older than this check.
- A script that no test loads counts as not covered, and the report names it.
- Code that a test runs in another Node process counts too, but not code in a copy of the file. Node also does not count a TypeScript file that only a `.js` or `.cjs` file loads with `require`.
- A function that no test calls counts as not covered. When several functions start in the same line and Node does not name them clearly, they count as covered only when the tests call all of them.
- Node measures whole lines, so the coverage of a function in a single line does not show which of its branches ran. Only [mutation tests](#mutation-tests-of-the-node-scripts) show that.
- `if`, `? :`, each loop, `catch`, each `case` with a value, `&&`, `||`, `??`, their assignment forms, and `?.` count as one branch each.

## Branch coverage

`pnpm run test:branches` measures the share of outcomes that happened, for both languages in one run. It builds a mod of its own in which every condition records its outcomes, and runs the tests with it. The results are in `../.factorio-test/script-output/branches.info`. No low coverage fails the command.

In Lua, each condition of `if`, `elseif`, `while`, and `repeat`, and each left side of `and` and `or`, has two outcomes: true and false. `for` loops do not count. [branch-coverage.js](../scripts/branch-coverage.js) changes the Lua code.

### Branches of TypeScript code

For TypeScript, the command also prints each outcome that never happened, with the line and the code of the condition:

```text
src/scripts/util/example.ts:12: never false: entity.valid
```

- **What counts:** the conditions of `if`, `while`, `do`, `for` and `? :`, and the left side of `&&`, `||`, `??`, and of their assignment forms such as `??=`. What stands before `?.` counts too, because it replaces the `entity and entity.valid` of Lua. For `??`, `??=` and `?.`, the outcomes are nil and not nil (`never nil`, `always nil`), for all others true and false.
- **What does not count:** a constant such as in `while (true)`, `for … of`, `case`, default values, and a method that is called with `?.()`, for example `a.b?.()`.
- **What the command cannot record:** an assignment to the length of a list, such as `list.length ||= 3`, stops the build, and a condition that is directly a `yield` or `await` stops the command before the tests. Use a variable there.
- **`never reached`** means that no test evaluated the condition. The list of conditions comes from the TypeScript code, so a function that no test calls is in the report too.
- **Conditions outside of functions** are in the report. They often have only one outcome, because they run once.

[branch-recorder.ts](../tooling/branch-recorder.ts) is a plugin of TypeScriptToLua. It changes the generated Lua code and not the TypeScript code, because a changed condition would hide from the compiler that a type was checked, and it would then write other Lua code.

The command stops with an error when the built mod does not record a condition, when the game recorded nothing for one of the languages, and when `src/scripts/` changed during the run.

## Mutation tests

`pnpm run test:mutation <file>` changes one file in many small ways, and checks whether the tests notice each change. The [Node scripts](#mutation-tests-of-the-node-scripts) and the [TypeScript modules](#mutation-tests-of-the-typescript-modules) use another tool, so their sections say what is different. For a Lua script, it works like this:

For each change it runs the tests of that file, then all fast tests, and then the slow tests in several games at the same time. It stops at the first failure. A change that no test notices is a **survivor**. A file without its own test file takes much longer, because each change needs a run of all fast tests.

The script builds the mod only once, in a temporary folder. The tests of each change run in a copy of this built mod that contains the changed Lua file. When the build fails, the script stops.

Slow tests are groups that simulate a long time in the game. They have a tag directly before their `describe`, for example `tags("slow_belts")`. All groups with the same tag run one after the other in one game. Every test without such a tag counts as fast, so give a new group that needs more than a second the tag `slow_other`. Before the first change, the script runs the full suite and all parts once. It stops when they do not contain the same tests.

- **Local:** `pnpm run test:mutation <lua file>` writes the results to `mutation-reports/`. Two runs at the same time do not disturb each other, unless they test the same file: then the last one to finish overwrites the results of the other.
- **GitHub:** push your branch, then run `gh workflow run mutation.yml --ref <branch> -f file=<lua file>`. Without `--ref` it tests `main`. The artifact of the run holds the results. With `file=all` it tests every Lua script and TypeScript module, each in its own job, and all [Node scripts](#mutation-tests-of-the-node-scripts) in one job, see [Baseline of the mutation scores](#baseline-of-the-mutation-scores).
- **Every night:** the same workflow tests every script on `main` and publishes the scores of the Lua scripts on the [dashboard](#dashboard). It skips the night when `main` has no new commit. When the job of a Lua script or a TypeScript module fails, the dashboard keeps the last complete night: repeat the failed jobs with `gh run rerun <run id> --failed`. To update the dashboard at once, run `gh workflow run mutation.yml -f file=all`.

Each run writes two files with the name of the script, for example `squirrels-flee`:

- **`.html`** is a web page that shows each change in the code.
- **`.json`** holds the same results as data, to compare two runs: the file, the commit (with `-dirty` when you had uncommitted changes), the score, the number of changes, how many of them the tests noticed, and each survivor. `timedOut` says how many of the noticed changes only made the tests run into the time limit. Test the script again when this number is high and the change cannot cause an endless loop. A survivor has its line and column, the code of that line, and the change from `original` to `replacement`. An empty `replacement` means that the code was removed. [mutation-results.js](../scripts/mutation-results.js) creates this file.

The score in the `.json` file and in the output leaves out changes of `nil` to `nil`, because no test can notice them. The web page still counts them, so its score can be lower.

Go through every survivor. If the change makes the mod behave differently, add a test that fails with it. If the behavior stays the same, no test can notice it, so leave it: a score below 100 % is normal.

The target is a score of at least **80 % for each script**.

### Mutation tests of the Node scripts

The same command measures the tests of the Node scripts in `scripts/`. It needs no Factorio, and `pnpm install` is the only setup step:

```bash
pnpm run test:mutation scripts/check-lua-rules.js
pnpm run test:mutation scripts
```

The second line measures all Node scripts together, which takes a few minutes. The [mutation check](#mutation-check) uses the same scores.

The [nightly run](#mutation-tests) on GitHub measures all Node scripts, but not the tools in `tooling/`, in the job `Node scripts`, without Factorio. The summary of the run shows the score of each script, and the artifact `node-mutation` holds the results. The dashboard does not show them. To start this job only, run `gh workflow run mutation.yml -f file=node`, with `--ref <branch>` for a branch. When the job fails in a scheduled run, the run still counts as successful, so that the next night does not repeat all Lua scripts. So look at the jobs of the run, or start the job by hand.

[Stryker](https://stryker-mutator.io) makes the changes. For each change it runs only the test files in `tools/tests/` that reach the changed code. The tests run in a copy that also contains the built mod, so the script builds the mod first, and stops when the build fails. Stryker uses 4 processes at the same time. To use fewer, set the variable `WORKERS`.

The results go to `mutation-reports-node/`, with one `.json` file for each script. They have the same format as [those of a Lua script](#mutation-tests), and the target is the same. The web page has the name of the script, or `index.html` after a run with all scripts. These differences matter when you read the results:

- A change that no test reaches is a survivor too. The web page shows it as "no coverage".
- Of a change over several lines, the `.json` file holds only the first and the last line, and a number that changes with the text between them.
- On Linux and WSL, `process.kill` in a test reaches only programs that the test started. Otherwise, a changed copy of code that ends programs could end all programs on the computer. [mutation-guard.ts](../tooling/mutation-guard.ts) does this. It does not work on macOS, so do not run the mutation tests there. Start the programs of a test with the variables of the test, or it cannot end them.
- The condition `require.main === module` does not count. With a change there, each test that loads the script would start it, and with it Factorio or Stryker. So start a script only behind this condition, and keep the code there short: no test reaches it.
- No changed script can start the game: the copy has no `.env.local`, and `FACTORIO_PATH` names a file that does not exist.
- A comment such as `// Stryker disable` in a script makes the run fail, because it would hide a survivor.
- `asset-paths.test.js` does not run, because it needs an installed Factorio. It tests no script.

### Mutation tests of the tools in tooling

The same command measures one TypeScript tool, also without Factorio:

```bash
pnpm run test:mutation tooling/check-test-names.ts
```

It works as for the [Node scripts](#mutation-tests-of-the-node-scripts), with the same target. These things are different:

- **Only the test with the name of the tool runs**: `tooling/tests/check-test-names.test.ts` for `tooling/check-test-names.ts`, and `tooling/tests/mutation-main.test.ts` for `tooling/mutation/main.ts`. All tests of the tools together need more than a minute, too long for each change. A tool without such a test is an error that names the missing file.
- **Each change runs the whole test file**, until its first failure. Many tools do their work in another process, and Stryker does not see which changes a test reaches there. So the report never says "no coverage".
- The start condition that does not count is `import.meta.main ?? process.argv[1] === import.meta.filename`. Start a tool only behind this condition.
- The command does not build the mod, and the tests cannot read the built mod.
- The results have names such as `mutation-reports-node/tooling-mutation-main.json`.

A run takes between 10 seconds and 17 minutes with 4 CPUs, and longer for `lint-rules.ts` and `translate-error.ts`. The time grows with the time of the test file, so keep slow tests, such as those that compile, few.

### Mutation tests of the TypeScript modules

The same command measures the tests of ported modules. Name several modules in one command, because they share the first run of all tests, which takes most of the time of a small module:

```bash
pnpm run test:mutation src/scripts/util/position.ts src/scripts/util/nearest.ts
```

It needs Factorio, but no other setup. The code is in [tooling/mutation/](../tooling/mutation/measure.ts), and works like this:

1. [Stryker](https://stryker-mutator.io) finds the changes. One build of the mod, in a temporary folder, contains those of all modules, and a [switch](../tooling/mutation/switch.lua) turns on one at a time.
2. All tests run once on the normal build and once on this build, while no change is on. Both runs must pass the same tests. This run also shows which tests reach which change. When a test fails on the normal build, the command stops. When only the build with the changes is broken, each half of the modules gets a build and a run of its own, and so on. In the end, the command names each module that is broken alone, and measures all others.
3. Each change runs in its own game, 4 at the same time for all modules together. To use fewer, set the variable `WORKERS`. Only the tests that reach the change run: first those of the module, then the other fast ones, then those that need more than a second. The first failure ends the game.

The first two steps take about 1 minute, also for a small module and for many modules together. With 150 changes, the third one takes 1 to 5 minutes more, and longer when a change starts an endless loop.

A change counts as noticed in these cases:

- **A test fails, or the mod stops the game with an error**, also directly after the tests.
- **An endless loop starts.** The switch counts the work of Lua, also while the mod loads and inside `pcall`. When a tick needs 10 times more work than without a change, the same tests run again with a limit of 100 times more, which is at least some seconds. When this run ends, its tests decide. Code that needs even more work counts as an endless loop, also when it would end at some time.
- **Factorio itself crashes, or does not end in time**, three times with the change and not without it.

Each of these cases counts only when the same tests pass without the change. The command checks this once for each list of tests. When they do not pass, they need a test that did not run, so all tests run for this change. This takes longer, so let each test prepare all that it needs.

When something else stops the game three times, for example the system because no memory is free, the module gets no result, and an error names the change. This proves nothing about the tests. Set `WORKERS` to a lower number, and run it again. A change that itself uses up all memory causes this error each time. Then write this code in another way, so that the change cannot do this.

A run first deletes the old results of its modules. When one of them gets no result, the command fails, but the others keep theirs. The new ones go to `mutation-reports/`, for example `util-position.ts.json` and `util-position.ts.html`. They have the same format as [those of a Lua script](#mutation-tests), and the target is the same. As for the [Node scripts](#mutation-tests-of-the-node-scripts), a change that no test reaches is a survivor, the `.json` file shortens a change over several lines, and a comment such as `// Stryker disable` makes the run fail. These differences matter when you read the results:

- The `.json` file counts an endless loop in `timedOut`. The second run already checked it with 100 times the work, so a new measurement gives the same.
- The web page shows for each change which test noticed it. An error in the module itself names a line of the build with the changes, not of your file.
- Stryker does not change types, imports, single numbers, and the values of an `enum`.
- When TypeScriptToLua cannot translate a change, the change does not count. The output, `untranslatable` in the `.json` file, and the web page ("compile error") list it with the reason. The mutation check prints how many there are, and their lines.

The [mutation check](#mutation-check) and the [baseline](#baseline-of-the-mutation-scores) use these results in the same way as those of a Lua script.

### Mutation check

Run `pnpm run check:mutation` when your change is finished and all other checks pass. It runs the mutation tests of each Lua script, TypeScript module, Node script, and tool in `tooling/` that changed since your branch left `main`, also when only its test file changed. This also counts when you deleted the test file, or renamed the script or its test file. Uncommitted changes count too. After a [port](typescript.md#port-a-module), all lines of the new module count as changed. Most scripts need a few minutes, the largest about 15. All TypeScript modules run together, because they share the first run of all tests. When other mutation tests run on the same computer, they share its CPUs, and the check can take much longer.

**Work with several pushes:** when a package or a spec takes more than one push, run the check once, on the last commit and before its push. It then has to cover all commits of the work, but it compares with `origin/main`, which already contains the earlier ones. So name the last commit before the work. All changes after it count, also the pushed and the uncommitted ones:

```bash
pnpm run check:mutation --since <commit before the work>
```

When other work is in the same range, add the scripts of your work to the command. Then it measures only those, and still judges their changed lines. To see which scripts of the mod changed, add `--list` instead. A commit that does not exist, or that is not part of the history of `HEAD`, is an error.

The check measures all Node scripts when a `.js` file in `scripts/` or any file in `tools/tests/` changed. This also counts when you deleted or renamed the file. The check does not select single scripts, because the name of a Node test does not always say which scripts it tests. All of them together need a few minutes. A change to `package.json` or `pnpm-lock.yaml` alone does not start them: when a new version of a package lowers a score, the [nightly run](#mutation-tests-of-the-node-scripts) shows it.

Of the tools in `tooling/`, the check measures each one that changed itself, or whose [own test](#mutation-tests-of-the-tools-in-tooling) changed. A changed test without a tool of its name, such as `stages.test.ts`, and a deleted tool select nothing, and the output names them. When you change code that other tools import, only the changed file is measured.

The check fails in two cases:

- The lines that you added or changed score below 80 %. Then it prints the survivors in these lines. In a TypeScript module, a Node script or a tool, a change over several lines counts when you changed any of them, for example one line of a long condition. The changes that start in your lines must also reach 80 % on their own, so that the rest of a long expression cannot hide a new line without tests. A change of a whole block, object, or list counts only when you changed its first line, because it would otherwise count for every line of a function. Without this rule, new code without tests could pass in a large script that is otherwise well tested.
- The whole script scores below 80 %. Then it prints all survivors of the script.

It also fails when a script has no result, or when the script or one of its tests changed while the check ran. The results of the other scripts still appear.

When something stops the check, for example Ctrl+C, it also ends its games, and its last line is `Mutation check: stopped, no result`. pnpm can report this as a success, so only a last line with `0 failed` counts as passed.

Add tests for the survivors, and run the check again until it passes. To repeat it for one script only, use `pnpm run check:mutation <script>`, for example with `scripts/check-lua-rules.js`.

When the remaining survivors leave the behavior of the mod, of the Node script or of the tool unchanged, no test can bring the score to 80 %. Then commit your work, [add the results to the baseline](#baseline-of-the-mutation-scores), and explain the survivors there:

- **Your changed lines score below 80 %:** add `"harmless": "<why>"` to the line of each harmless survivor. The check then leaves it out of the score of your changed lines. The text stays when the survivor moves to another line, but not when its code changes, also inside a change over several lines.
- **The whole script scores below 80 %:** write into the `reason` of the entry why each survivor is harmless. The check then accepts the score in the baseline, but no lower one.

Commit the baseline, and run the check again until it passes.

A person must approve each new `harmless` text and each new `reason`. We push without pull requests, so ask for this approval before you commit the text. Only for a pull request, for example from another contributor, GitHub asks too: the job `Excuses for weak tests` lists them in a comment on the pull request and blocks the merge. After you checked that every reason is true, add the label `harmless-approved`. When the reasons change later, or a `reason` covers a lower score, the job removes the label. Agents never set this label.

Every push to `main` runs the same check on GitHub. Each changed Lua script and TypeScript module has its own job. The job `Mutation tests of the Node scripts` measures all Node scripts and the changed tools, without Factorio, and runs only when the change needs them, by the rules above. The job `Mutation check` fails when one of these jobs fails, and the log of the failed job prints the survivors. Most jobs need a few minutes, the longest about 20.

On Windows without WSL the check cannot measure Lua scripts, because it needs a Linux Factorio. It reports each changed Lua script as `ERROR no result` and fails, but it still judges the TypeScript modules, the Node scripts and the tools. For the Lua scripts, use the check on GitHub after the push.

### Baseline of the mutation scores

`tools/mutation-baseline.json` shows where tests are missing. For each Lua script and each TypeScript module it holds the score, the survivors, the commit that was measured, and in `timedOut` how many changes only ran into the time limit, or for a TypeScript module, started an endless loop. `constants.ts` is not in it: the tests calculate with the constants, so they pass with other values too. The [mutation check](#mutation-check) uses only the entries with a `reason`. [mutation-baseline.js](../scripts/mutation-baseline.js) writes the results of new runs into it. The commands below work on Windows, WSL, and Linux.

**After you changed a script or its tests:** commit your work, run the mutation tests of the script, and add the results:

```bash
node scripts/mutation-baseline.js mutation-reports/squirrels-flee.json
```

This changes only the entry of that script. A Node script or a tool in `tooling/` needs an entry only when you must excuse a survivor. Its results are in `mutation-reports-node/`. The command refuses results with uncommitted changes, because nobody could repeat such a run. To use a run on GitHub, download its results into a new folder with `gh run download <run id> -D <folder> -p "mutation-*"`, and give the command that folder.

**To measure every script on the same commit:**

1. Start one run for all scripts. GitHub runs at most 20 jobs at a time, so checks of new commits may wait until it ends.

   ```bash
   gh workflow run mutation.yml --ref <branch> -f file=all
   ```

2. Find the id of the run with `gh run list --workflow mutation.yml`, and wait until the run ends. If jobs failed, repeat only those with `gh run rerun <run id> --failed`. They use the same commit again. GitHub stops a job after 350 minutes, and then it stores no results. Only as an exception, measure such a script on your own machine, on the same commit. Then write this into the `reason` of its entry by hand, because the entry does not show where the score comes from.
3. Download the results of the Lua scripts and TypeScript modules into a new folder, and update the baseline. The pattern leaves out the results of the Node scripts, which need no entry:

   ```bash
   gh run download <run id> -D mutation-reports/all -p "mutation-*"
   node scripts/mutation-baseline.js mutation-reports/all
   ```

The command prints the scripts that are not in the baseline yet, and the scripts below 80 % without a reason. Add tests for those scripts.

It also prints each Lua script with changes that only ran into the time limit, the highest share first. These changes count as noticed, but they do not prove that a test noticed them. So the command shows the range of the score: the lower value counts them as survivors. When the lower value is below 80 % and the changes cannot cause an endless loop, measure the script again before you trust its score.

If useful tests cannot bring a script to 80 %, write the reason into its entry by hand:

```json
"reason": "The survivors change only the color of an effect."
```

Later updates keep the reason until the script reaches 80 %. If you rename a script, rename its key by hand before the next update. Otherwise the update removes the entry together with its reason.
