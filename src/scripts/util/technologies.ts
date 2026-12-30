import type { LuaForce } from "factorio:runtime";

export function force_has_technology(force: LuaForce | undefined, technology_name: string): boolean | undefined {
  if (!(force && force.valid && force.technologies !== undefined)) return false;

  const technology = force.technologies[technology_name];
  return technology && technology.valid && technology.researched;
}
