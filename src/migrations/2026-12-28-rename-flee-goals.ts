// Gives the flight goal of each squirrel in this save its new name. The game runs this file once per save.

import * as flee from "../scripts/squirrels/flee";
import * as storage_lib from "../scripts/storage";

storage_lib.ensure();
flee.rename_flee_goals();
