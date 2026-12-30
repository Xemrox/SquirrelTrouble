// The JSON file with the same name renames the empty feeders, but not the names that the mod stores.

import * as storage_lib from "../scripts/storage";
import * as target_ops from "../scripts/squirrels/target";

storage_lib.ensure();
target_ops.rename_old_feeders();
