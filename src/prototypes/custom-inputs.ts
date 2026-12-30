import type { CustomInputPrototype } from "factorio:prototype";

data.extend<CustomInputPrototype>([
  {
    type: "custom-input",
    name: "squirrel-madness-open-region-survey",
    key_sequence: "ALT + S",
    consuming: "none",
  },
  {
    type: "custom-input",
    name: "squirrel-madness-relocate-selected-squirrel",
    key_sequence: "ALT + R",
    consuming: "none",
  },
]);
