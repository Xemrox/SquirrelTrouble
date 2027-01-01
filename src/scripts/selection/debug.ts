// What only the debug commands and tests need of the selection: each of its three views alone, and the update
// that follows a new selection. Gameplay code uses scripts/selection/module.ts and must not import this file.

import { update_for_player } from "./all_views";
import * as feeder from "./feeder";
import * as squirrel from "./squirrel";
import * as survey from "./survey";

export { feeder, squirrel, survey, update_for_player };
