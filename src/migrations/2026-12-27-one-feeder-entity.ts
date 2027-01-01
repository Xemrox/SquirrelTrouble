// The JSON file with the same name renames the empty feeders, but not the names that the mod stores.

import * as squirrels from "../scripts/squirrels/migrations";
import * as storage_lib from "../scripts/storage";

storage_lib.ensure();
squirrels.rename_old_feeders();
