// Gives each growing tree, and each picked nut tree that is about to be placed, in this save its delayed task. The game runs
// this file once per save.

import * as habitat from "../scripts/habitat/module";
import * as storage_lib from "../scripts/storage";

storage_lib.ensure();
habitat.schedule_old_trees();
