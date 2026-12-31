import type { DebugCommands } from "../scripts/debug/module";

// Gives the result of a `remote.call` to our interface the type that the command in scripts/debug/module.ts has. A call that
// does not fit any command still compiles, because typed-factorio accepts every call, but its result is `any`.
declare module "factorio:runtime" {
  interface LuaRemote {
    call<Name extends keyof DebugCommands>(
      this: void,
      _interface: "squirrel_madness",
      _function: Name,
      ...args: Parameters<DebugCommands[Name]>
    ): ReturnType<DebugCommands[Name]>;
  }
}
