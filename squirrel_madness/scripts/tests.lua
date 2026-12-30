-- Test coordinator: require all FactorioTest files here.

-- First, so that it sees all tests.
require("tests.coverage")

require("tests.surface_data_test")
require("tests.squirrels.decisions_test")
require("tests.squirrels.module_test")
require("tests.squirrels.population_test")
require("tests.squirrels.debug_test")
