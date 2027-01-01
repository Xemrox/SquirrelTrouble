// Squirrels that sit on a belt in this save finish their visit without blocking a place. The game runs this file once per
// save.

import * as squirrels from "../scripts/squirrels/migrations";
import * as storage_lib from "../scripts/storage";

storage_lib.ensure();
squirrels.end_old_belt_rides();
