// The modules that are still Lua, as far as TypeScript code uses them. A module leaves this file when it is ported.

declare module "scripts.constants" {
  export const chunk_size: number;
  export const names: {
    feeder: string;
    steel_feeder: string;
  };
  export const technologies: { wildlife_relocation: string };
}

declare module "scripts.regions.math" {
  export function clamp(value: number, minimum: number, maximum: number): number;
}
