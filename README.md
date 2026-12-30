# SquirrelTrouble

`squirrel_madness` is a Factorio 2.1 mod about squirrels in the forests around a growing factory. It is written in TypeScript, and a build turns it into the Lua code that the game runs.

- [AGENTS.md](AGENTS.md): the layout of the repository, and which checks a change needs
- [docs/typescript.md](docs/typescript.md): all commands, and the rules for the code
- [docs/quality-gates.md](docs/quality-gates.md): the CRAP check and the mutation tests
- [docs/Roadmap.md](docs/Roadmap.md): where the mod is heading

## Setup

You can work on Windows, in WSL, and on Linux. **Tested so far: only Linux.** Nobody has tried the commands on Windows or in WSL since the mod is written in TypeScript.

| | Windows | WSL | Linux |
|---|---|---|---|
| Build, all tests, and the CRAP check | yes | yes | yes |
| Mutation tests of the tools | yes | yes | yes |
| Mutation tests of the mod | yes | needs [a second Factorio](#mutation-tests-in-wsl) | yes |
| [Debugger](#debugger) | yes | with VS Code on Windows | yes |

1. Install **Factorio 2.1**: the game for Windows, also when you work in WSL, or the game for Linux. For tests on Linux, the [headless server](https://factorio.com/download) is enough. `node tooling/install-factorio.ts <folder>` downloads the right version, and needs `curl`, `tar`, `xz` and Node.js, but no `pnpm install`. When the version changes, it moves the old installation to `factorio-old-*`, because it can hold saves.
2. Install **Node.js 22.18 or newer** on the system where you run the commands. In WSL, also install it on Windows, because the game for Windows needs it.
3. In WSL, check out the repository on the Windows file system, for example at `/mnt/c/Code/SquirrelTrouble`, which is `C:\Code\SquirrelTrouble` on Windows.
4. Install pnpm, and then the packages in the root of the repository:

   ```bash
   npm install --global pnpm
   pnpm install
   ```

   pnpm switches to the version that `package.json` names. If the folder `node_modules` comes from npm, delete it first. Do not use `npm install` in this repository, because it ignores `pnpm-lock.yaml`.

5. Create `.env.local` in the root of the repository with the whole path to Factorio, without variables such as `$HOME`. Use only the line for your system:

   ```bash
   # Windows, with forward slashes
   FACTORIO_PATH="C:/Program Files/Factorio/bin/x64/factorio.exe"
   # WSL
   FACTORIO_PATH="/mnt/c/Program Files/Factorio/bin/x64/factorio.exe"
   # Linux
   FACTORIO_PATH="/home/me/factorio/bin/x64/factorio"
   ```

   If you use one checkout on Windows and in WSL, leave `FACTORIO_PATH` out of this file, because both systems write paths differently. Set it as an environment variable in each system instead. Do not run the tests on both systems at the same time: they share the folder `../.factorio-test/`.

6. If `../.factorio-test/mods/` contains no `factorio-test_*.zip`, create the folder and copy the zip from `tools/factorio-test/` into it. The automatic download needs a Factorio login.
7. Run `pnpm test`. The setup is done when it ends without an error, and the output contains `Tests: <n> passed`.

### Mutation tests in WSL

They need a Factorio for Linux.

1. Download and unpack the headless server in the Linux file system, because `/mnt/c` is slow:

   ```bash
   mkdir -p ~/factorio-headless
   node tooling/install-factorio.ts ~/factorio-headless
   ```

2. Add a second path to `.env.local`, and leave `FACTORIO_PATH` on the Windows game:

   ```bash
   FACTORIO_LINUX_PATH="/home/me/factorio-headless/factorio/bin/x64/factorio"
   ```

3. Run `pnpm run test:mutation src/scripts/squirrels/cooldowns.ts`. The setup is done when the output contains `Mutation score:`.

## Debugger

The debugger loads the built mod in `dist/squirrel_madness/`, and stops only in the Lua files there. After the setup, read [Debug TypeScript code](docs/typescript.md#debug-typescript-code).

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

1. Install the VS Code from the first table, open the repo in it, and install the recommended extension `justarandomgeek.factoriomod-debug`.
2. Copy `.vscode/settings.json.example` to `.vscode/settings.json`, and follow the comments in it. Git ignores the copy. Done when `factorioPath` points to your game.
3. Start that game once without the debugger. Done when the profile contains `config/config.ini`, which the extension needs.
4. Build the mod once with `pnpm run build`, in the repo root on any of the systems. Done when `dist/squirrel_madness/info.json` exists.
5. Link the built mod into the `mods` folder of the profile. Replace `<profile>`, and the repo path if yours is different. When `<profile>/mods/squirrel_madness` is a real folder and not a link, move it away first. A build changes the files in the folder and keeps the folder itself, so you create the link only once.

   Windows and WSL, in PowerShell on Windows. The second line removes only an older link. When there is none, it says that it cannot find the file:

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
- **The breakpoint stays grey, and the game does not stop:** check that the file is in `dist/`. A breakpoint in `src/` never stops. Then look into `factorio-current.log` in the profile: it shows which profile the game used (`Write data path`) and which mods it loaded.
- **The game reports that a module of the mod is not found:** the link leads to another folder. Repeat step 5.

After a build while the game runs, start the debugger again. The open map keeps the old code, but a new game or a loaded save uses the new code with the old prototypes, and VS Code shows the new file. The commands that run tests also replace the build, with other Lua lines, so do not run them while you debug.
