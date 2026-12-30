// Older versions kept the data of deleted surfaces. The game runs this file once per save.
// When a new surface already has the index of a deleted one, the old data cannot be told apart and stays.

import * as storage_lib from "../scripts/storage";
import * as surface_data from "../scripts/surface_data";

storage_lib.ensure();
surface_data.remove_of_missing_surfaces();
