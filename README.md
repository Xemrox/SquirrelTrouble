# SquirrelTrouble

Factorio 2.1 mod workspace for `squirrel_madness`.

## Getting Started

This repo uses a split workflow:

- do coding, scripting, and test runs from **WSL**, from **Windows** without WSL, or from **Linux**
- do in-game debugging from **VS Code on the system where the game runs**: Windows for Windows and WSL, Linux for Linux

The tests run on all three systems, while the `factoriomod-debug` VS Code extension needs to launch the full game. On Windows without WSL, the Lua checks and the mutation tests of the Lua scripts run only on GitHub: see [docs/quality-gates.md](docs/quality-gates.md#setup).

### Prerequisites

Install these first:

- optional: **WSL** with this repo checked out on the Windows filesystem, typically at `C:\Code\SquirrelTrouble` and visible in WSL as `/mnt/c/Code/SquirrelTrouble`
- **Node.js 22.18 or newer, and pnpm** (see [below](#install-dependencies)), in WSL, on Windows, or on Linux, where you run the tests
- **Factorio 2.1** installed on Windows, or on Linux if you work there
- **VS Code** on the same system as the game
- the VS Code extensions `justarandomgeek.factoriomod-debug` and `tangzx.emmylua`

The repo already includes:

- `.vscode/launch.json` with Factorio debug launch entries, and `.vscode/tasks.json` with the build that they start
- `.vscode/settings.json.example` with Factorio version entries, to copy to your personal `.vscode/settings.json`
- `tooling/test-factorio.ts` to build the mod and run its Factorio tests on Windows, WSL, and Linux
- `scripts/factorio-debug-wrapper.sh` for Windows `factorio.exe` launch compatibility

### Contributor Workflow

- Use WSL, Windows, or Linux terminals for `git`, editing support tools, `pnpm install`, and `pnpm test`.
- Use the VS Code on the system where the game runs for live in-game debugging.
- If you open VS Code from WSL, the debugger path handling will break on Windows-vs-WSL path translation for `config.ini`, `modsPath`, and related debug arguments.

### Install Dependencies

Install pnpm once. This works on Windows, in WSL, and on Linux:

```bash
npm install --global pnpm
```

Then, in the repo root:

```bash
pnpm install
```

pnpm switches to the version that `package.json` names. If the folder `node_modules` comes from npm, delete it first. Do not use `npm install` in this repo, because it ignores `pnpm-lock.yaml`.

This installs the local Node dependencies. `factorio-test-cli` finds the local `factoriomod-debug` (fmtk) by itself; no patch is needed.

### Configure Factorio Test Runs

Create a local `.env.local` in the repo root with your Factorio path.

Typical WSL setup:

```bash
FACTORIO_PATH="/mnt/c/Program Files/Factorio/bin/x64/factorio.exe"
```

If your Windows install lives somewhere else, point `FACTORIO_PATH` at that `factorio.exe`. The lines for Windows without WSL and for Linux are in [docs/quality-gates.md](docs/quality-gates.md#setup).

Notes:

- `pnpm test` builds the mod, runs the Node tests, and then calls `tooling/test-factorio.ts`, which builds the mod in `dist/` and tests the built mod. Then it checks that no test of the Lua version is lost
- when `FACTORIO_PATH` points to a Windows `.exe` from WSL, the script starts the build and the tests with the Node.js of Windows, so install Node.js there too
- write the whole path into `.env.local`: the script does not replace variables such as `$HOME`
- the Factorio test scratch directory is `../.factorio-test`

Run the full suite with:

```bash
pnpm test
```

Useful variants:

```bash
pnpm run test:watch
pnpm run test:gui
```

### Get The Factorio Tests Running

1. Install Windows Factorio.
2. Install the Node.js dependencies with `pnpm install`.
3. Set `FACTORIO_PATH` in `.env.local`.
4. Run `pnpm test`.

If tests fail because the Factorio path is wrong, fix `FACTORIO_PATH` first. The test script already handles the WSL-to-Windows launch path once the executable path is correct.

### Quality Gates

The [dashboard](https://yulivee.github.io/SquirrelTrouble/metrics/) shows their state on `main`. Setup and use on Windows, WSL and Linux: [docs/quality-gates.md](docs/quality-gates.md).

### Get The Factorio Debugger Running

The debugger loads the built mod in `dist/squirrel_madness/`, and stops only in the Lua files there. It cannot use source maps, so for TypeScript code read [Debug TypeScript code](docs/typescript.md#debug-typescript-code) after the setup.

**Not tried with a game window yet:** the debugger of the game stopped at breakpoints in the headless Linux game, without VS Code. [Issue 38](https://github.com/Xemrox/SquirrelTrouble/issues/38) is the try with VS Code, and will name the system. Nobody has tried the built mod with the debugger on Windows.

The debugger needs the full game, because the headless game has no window to play in. Which VS Code to use depends on where the game runs:

| You work on | VS Code | Game |
|---|---|---|
| Windows | on Windows | `factorio.exe` |
| WSL | **on Windows, not through WSL**, because it starts `factorio.exe` and both must use Windows paths. Open the same checkout: `/mnt/c/Code/SquirrelTrouble` is `C:\Code\SquirrelTrouble` | `factorio.exe` |
| Linux | on Linux | `factorio` |

The game always starts with its default profile, which holds the config, mods, saves, and log. The extension does not pass `configPath` from `.vscode/settings.json` to the game, so the debugger does not use the test profile in `../.factorio-test`.

| Game | Default profile on Windows | Default profile on Linux |
|---|---|---|
| standalone (zip or tar.xz) | the game folder | the game folder |
| Steam or installer | `%AppData%\Factorio` | `~/.factorio` |

Prefer a standalone game: it keeps debug sessions away from your own saves and mods.

1. Open the repo in the VS Code from the first table, and install the recommended extensions. Disable `sumneko.lua` for this repo: EmmyLua replaces it.
2. Copy `.vscode/settings.json.example` to `.vscode/settings.json`, and follow the comments in it. Git ignores the copy. Done when `factorioPath` points to your game, and the Factorio extension has created `.luarc.json` in the repo root. That file gives EmmyLua the types of the Factorio API. If it is missing, select your game again in the status bar. The API docs are found next to the game, so `docsPath` and `protosPath` are only needed if yours are elsewhere.
3. Start that game once without the debugger. Done when the profile contains `config/config.ini`, which the extension needs.
4. Build the mod once with `pnpm run build`, in the repo root on any of the systems. Done when `dist/squirrel_madness/info.json` exists.
5. Link the built mod into the `mods` folder of the profile. Replace `<profile>`, and the repo path if yours is different. When `<profile>/mods/squirrel_madness` is a real folder and not a link, move it away first. A build changes the files in the folder and keeps the folder itself, so you create the link only once.

   Windows and WSL, in PowerShell on Windows. The second line removes only an older link, for example one to the Lua folder `squirrel_madness`. When there is none, it says that it cannot find the file:

   ```powershell
   New-Item -ItemType Directory -Force -Path "<profile>\mods"
   cmd /c rmdir "<profile>\mods\squirrel_madness"
   New-Item -ItemType Junction -Path "<profile>\mods\squirrel_madness" -Target "C:\Code\SquirrelTrouble\dist\squirrel_madness"
   ```

   Linux, in the root of the repo. This replaces an older link:

   ```bash
   mkdir -p "<profile>/mods"
   ln -sfn "$PWD/dist/squirrel_madness" "<profile>/mods/squirrel_madness"
   ```

   Done when `<profile>/mods/squirrel_madness` contains `scripts/util/position.lua`. Only the built mod has this file.
6. Select your game in the status bar, open `dist/squirrel_madness/data.lua` in the explorer of VS Code, and set a breakpoint on line 1. The quick search does not find files in `dist/`, because Git ignores them.
7. Start `Factorio Mod Debug` in the view `Run and Debug`. VS Code first runs the task `build mod`, with the Node.js of its own system: on Windows and for WSL that is Node.js for Windows, 22.18 or newer. Done when the terminal shows the task without an error, the game starts, and VS Code stops at line 1 of `dist/squirrel_madness/data.lua` while the game loads.

`.vscode/launch.json` has two more launch configs: `hook Debug Console` also hooks the debug console, and `trace DAP` writes the messages between VS Code and the game to `dap-trace.log` in the repo root.

If something else happens:

- **VS Code says that the task `build mod` failed:** its terminal shows the reason. When it does not find `node`, start VS Code from a terminal in which `node --version` works. Do not choose `Debug Anyway`, because the game then runs the old code.
- **The breakpoint stays grey, and the game does not stop:** check that the file is in `dist/`. A breakpoint in `squirrel_madness/` or `src/` never stops. Then look into `factorio-current.log` in the profile: it shows which profile the game used (`Write data path`) and which mods it loaded.
- **The game reports that a module of the mod is not found:** the link still leads to the Lua folder. Repeat step 5.

After a build while the game runs, start the debugger again. The open map keeps the old code, but a new game or a loaded save uses the new code with the old prototypes, and VS Code shows the new file. The commands that run tests also replace the build, with other Lua lines, so do not run them while you debug.

The entry `Factorio (WSL wrapper)` in the example starts `factorio.exe` from a VS Code that runs in WSL, through `scripts/factorio-debug-wrapper.sh`. It is not confirmed to work with the current extension, so use VS Code on Windows.

### Repository Paths

Most repo documentation assumes this layout:

- Windows repo path: `C:\Code\SquirrelTrouble`
- WSL repo path: `/mnt/c/Code/SquirrelTrouble`

## Verification

Run the integration suite with:

```bash
pnpm test
```
