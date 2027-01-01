// Gives the flight goal of each squirrel in this save its new name. The game runs this file once per save.

import * as squirrels from "../scripts/squirrels/migrations";
import * as storage_lib from "../scripts/storage";

storage_lib.ensure();
squirrels.rename_flee_goals();
