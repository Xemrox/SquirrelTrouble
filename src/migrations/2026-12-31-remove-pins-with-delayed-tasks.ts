// Gives each map pin of an incident in this save the delayed task that removes it. The game runs this file once per save.

import * as retaliation from "../scripts/retaliation/module";
import * as storage_lib from "../scripts/storage";

storage_lib.ensure();
retaliation.schedule_old_pins();
