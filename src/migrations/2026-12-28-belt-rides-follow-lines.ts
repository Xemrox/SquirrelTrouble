// Squirrels that ride on a belt in this save follow the lines of the belt from now on. The game runs this
// file once per save.

import * as belt_ops from "../scripts/squirrels/belt";
import * as storage_lib from "../scripts/storage";

storage_lib.ensure();
belt_ops.convert_old_rides();
