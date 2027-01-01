// What only the debug commands and tests need of the selection: each of its three views alone. Gameplay code uses
// scripts/selection/module.ts and must not import this file.

import * as feeder from "./feeder";
import * as squirrel from "./squirrel";
import * as survey from "./survey";

export { feeder, squirrel, survey };
