# Quality Gates — squirrel_madness

Two gates go beyond `pnpm test`. The **CRAP check** finds complex functions with too few tests. **Mutation tests** find tests that do not notice wrong code. Both measure the mod in `src/scripts/` and our tools in `tooling/`. [AGENTS.md](../AGENTS.md#checks) says which change needs which gate, and the [README](../README.md#setup) has the setup. In WSL, mutation tests of the mod also need [a Factorio for Linux](../README.md#mutation-tests-in-wsl).

**All GitHub Actions of this fork are turned off** until [issue 1](https://github.com/Xemrox/SquirrelTrouble/issues/1) is done. So nothing measures a push, and you run the gates yourself, [once for the whole work](../AGENTS.md#slow-checks), before its last push.

## CRAP check

The score of a function rises with its complexity and falls with its line coverage, the share of its lines that ran. The formula and the limit are at the top of [check-crap.ts](../tooling/check-crap.ts). No function may be above the limit, and there is no list of exceptions. Full coverage brings the score down to the complexity, so split a function whose complexity alone is above the limit. For every other function that fails, add tests.

`pnpm run check:crap` (about 3 minutes) first checks the tools, and stops when one of them fails. Then it builds the mod, runs the runtime tests, and checks the mod. Do not change `src/scripts/` or build the mod while it runs: it stops with an error then.

`pnpm run check:crap:node` checks only the tools (about 1.5 minutes, without Factorio). It judges all tools in `tooling/`, not only the changed ones.

Only a last line with `0 above 15` counts as passed.

### What counts

- `if`, `? :`, each loop, `catch`, each `case` with a value, `&&`, `||`, `??`, their assignment forms, and `?.` count as one branch each.
- **A function that no test calls counts as not covered.** The report names each file of which no test runs a function.

For the mod, the game counts the lines of the generated Lua code, and [typescript-coverage.ts](../tooling/typescript-coverage.ts) translates them with the source maps:

- **A line counts for the function that its code belongs to.** So the first line of a function counts for the code around it, but a default value in this line counts for the function itself.
- **A line is covered only when all its Lua lines ran.** For example, `if (x) return y;` is not covered when `x` was never true.
- **Operands on lines of their own count one by one.** When `&&`, `||`, or `? :` goes over several lines, the line of an operand that never ran is not covered. Operands in one line count together.
- **An arrow function that no test calls** makes the whole line count as not covered.
- **Lines without code of ours do not count**, such as imports, code outside of functions, and helper code of TypeScriptToLua. The game also has no instruction for a `break` or `continue`, or for a last operand that is only a constant or a local variable.
- **Several functions in one line**, such as `(a) => (b) => a + b`, count as not covered, because the game cannot tell them apart. When this lifts a score above the limit, the check says so. Then give the inner function a name in a statement of its own.

For the tools, Node measures the coverage:

- Code that a test runs in another Node process counts too, but not code in a copy of the file.
- When several functions start in one line and Node does not name them clearly, they count as covered only when the tests call all of them.
- Node measures whole lines, so the coverage of a function in a single line does not show which of its branches ran.
- **A program writes its coverage when it ends.** When a test kills it at this moment, the file is damaged, and Node reports `Could not report code coverage`, although all tests passed. So wait for the end of a program that you stopped. When its coverage does not matter, start it with `NODE_V8_COVERAGE: undefined` in its variables instead.

## Branch coverage

`pnpm run test:branches` prints each condition in `src/scripts/` that never had one of its two outcomes. It fails for no low coverage, and helps you to find a missing test. Do not change `src/scripts/` while it runs.

```text
src/scripts/util/example.ts:12: never false: entity.valid
```

- **What counts:** the conditions of `if`, `while`, `do`, `for` and `? :`, the left side of `&&`, `||`, `??`, and of their assignment forms, and what stands before `?.`. For `??`, `??=` and `?.`, the outcomes are nil and not nil (`never nil`, `always nil`), for all others true and false.
- **What does not count:** a constant such as in `while (true)`, `for … of`, `case`, default values, and a method that is called with `?.()`.
- **`never reached`** means that no test evaluated the condition.
- **Conditions outside of functions** often have only one outcome, because they run once.
- **What it cannot record:** an assignment to the length of a list, such as `list.length ||= 3`, and a condition that is directly a `yield` or `await`. Use a variable there.

## Mutation tests

`pnpm run test:mutation <file>...` changes a file in many small ways, and checks whether the tests notice each change. A change that no test notices is a **survivor**. The target is a score of at least **80 % for each file**.

Go through every survivor. If the change makes the code behave differently, add a test that fails with it. If the behavior stays the same, no test can notice it, so leave it: a score below 100 % is normal.

Each run writes two files for each measured file:

- **`.html`** is a web page that shows each change in the code, and for the mod which test noticed it.
- **`.json`** holds the score, the commit (with `-dirty` when you had uncommitted changes), and each survivor with its line and the change from `original` to `replacement`. An empty `replacement` means that the code was removed. Of a change over several lines, it holds only the first and the last line.

[Stryker](https://stryker-mutator.io) makes the changes. A comment such as `// Stryker disable` makes the run fail, because it would hide a survivor. Half as many changes run at the same time as the computer has threads, but only one for each 2 GB of free memory, and at least four: [workers.ts](../tooling/workers.ts). For another number, set the variable `WORKERS`.

### Mutation tests of the modules

```bash
pnpm run test:mutation src/scripts/util/position.ts src/scripts/util/nearest.ts
```

This needs Factorio. Name several modules in one command, because they share the first minute, in which all tests run. Then 150 changes take 1 to 5 minutes. The results go to `mutation-reports/`, for example `util-position.ts.json`. The code is in [tooling/mutation/](../tooling/mutation/measure.ts).

One build contains the changes of all modules, and each change runs in its own game, only with the tests that reach it. A change counts as noticed when a test fails, when the mod stops the game with an error, when an endless loop starts (`timedOut` in the `.json` file), or when Factorio crashes. Each case counts only when the same tests pass without the change. So let each test prepare all that it needs: otherwise all tests must run for this change, which takes longer.

- **A module gets no result** when something else stops the game three times, for example because no memory is free. An error names the change, and the command fails, but the other modules keep their results. Set `WORKERS` to a lower number, and run it again. When the change itself uses up the memory, write this code in another way.
- **Not changed** are types, imports, single numbers, the values of an `enum`, and the text of `nothing_because`, which the mod never uses. A change that TypeScriptToLua cannot translate does not count, and is listed as `untranslatable`.

### Mutation tests of the tools

```bash
pnpm run test:mutation tooling/check-test-names.ts
```

This needs no Factorio, and the results go to `mutation-reports-node/`.

**Only the test with the name of the tool runs**: `tooling/tests/check-test-names.test.ts` for `tooling/check-test-names.ts`, and `tooling/tests/mutation-main.test.ts` for `tooling/mutation/main.ts`. A tool without such a test is an error. Each change runs the whole test file until its first failure, so a run takes between 10 seconds and 17 minutes, and longer for `lint-rules.ts` and `translate-error.ts`. Keep slow tests, such as those that compile, few. These tests cannot read the built mod.

The start condition `isStarted(import.meta)`, from [is-started.ts](../tooling/is-started.ts), does not count. So start a tool only behind it, and keep the code there short. A test reaches this code only when it starts the tool in a process of its own, with the variables of the test. If the tool would delete reports, build the mod or start the game, start a copy with [start-copy.ts](../tooling/tests/start-copy.ts).

- **`timedOut`** in the `.json` file counts changes that only ran into the time limit. They count as noticed, so the real score can be lower. When the number is high and the changes cannot cause an endless loop, measure again.
- **Do not run these tests on macOS.** A changed copy of code that ends programs could end all programs on the computer. [mutation-guard.ts](../tooling/mutation-guard.ts) prevents this on Linux and WSL. Start the programs of a test with the variables of the test, or it cannot end them.

## Mutation check

`pnpm run check:mutation` runs the mutation tests of each module and tool that changed since your branch left `main`, also when only its test changed. Uncommitted changes count too. Run it [once for the whole work](../AGENTS.md#slow-checks), when all other checks pass. Most modules need a few minutes, the largest about 15.

**Work with several pushes:** run the check once, on the last commit and before its push. It compares with `origin/main`, which already contains the earlier pushes, so name the last commit before the work:

```bash
pnpm run check:mutation --since <commit before the work>
```

When other work is in the same range, add the files of your work to the command. Then it measures only those. To see which modules changed, add `--list` instead.

A changed test in `tooling/tests/` without a tool of its name selects nothing, and the output names it. When you change code that other tools import, only the changed file is measured.

The check fails in these cases, and prints the survivors:

- **The lines that you added or changed score below 80 %.** Otherwise new code without tests could pass in a large file that is well tested. A change over several lines counts when you changed any of them, and the changes that start in your lines must also reach 80 % on their own. A change of a whole block, object, or list counts only when you changed its first line.
- **The whole file scores below 80 %.**
- **A file has no result**, or the file or one of its tests changed while the check ran.

**Only a last line with `0 failed` counts as passed**, because pnpm can report a stopped check as a success. Add tests for the survivors, and run the check again for only the files that failed, until they pass:

```bash
pnpm run check:mutation --since <commit before the work> <file>...
```

The files that passed need no second run, unless you changed them or their tests since. If you changed code for this, run the other checks of that change again too. Never change the target, and never change code only to raise the score.

### Harmless survivors

When the remaining survivors leave the behavior unchanged, no test can bring the score to 80 %. Then commit your work, [add the results to the baseline](#baseline-of-the-mutation-scores), and explain the survivors there:

- **Your changed lines score below 80 %:** add `"harmless": "<why>"` to the line of each harmless survivor. The text stays when the survivor moves to another line, but not when its code changes.
- **The whole file scores below 80 %:** write into the `reason` of the entry why each survivor is harmless. The check then accepts this score, but no lower one:

  ```json
  "reason": "The survivors change only the color of an effect."
  ```

For work on a ticket that the user asked for, write these texts yourself: that request is the approval. Name each new `harmless` text and each new `reason` in your report. Then run the check again for these files until it passes. In a pull request, for example from another contributor, the job `Excuses for weak tests` asks for the label `harmless-approved`. Agents never set this label.

### Baseline of the mutation scores

`tools/mutation-baseline.json` shows where tests are missing. For each module of the mod it holds the score, the survivors, and the commit that was measured. A tool needs an entry only when you must excuse a survivor. `constants.ts` is not in it: the tests calculate with the constants, so they pass with other values too.

After you changed a module or its tests, commit your work, run its mutation tests, and add the results:

```bash
node tooling/mutation-baseline.ts mutation-reports/squirrels-flee.ts.json
```

This changes only the entry of that module. The command refuses results with uncommitted changes, because nobody could repeat such a run. It prints the modules that are not in the baseline yet, and those below 80 % without a reason. Add tests for them.

If you rename a module, rename its key by hand before the next update. Otherwise the update removes the entry together with its reason.

## GitHub Actions and dashboard

They are off, see [issue 1](https://github.com/Xemrox/SquirrelTrouble/issues/1). When they are on, the workflows in [.github/workflows-disabled/](../.github/workflows-disabled/) run all checks after every push to `main`, and the mutation tests of all modules, and of the tools that only the workflows run, every night. The `metrics` branch then holds the only copy of the history for the [dashboard](../tools/dashboard/index.html), so do not delete it. How they worked for the Lua version is in `git show c6a10cc:docs/quality-gates.md`.
