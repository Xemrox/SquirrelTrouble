import type { TipsAndTricksItem, TipsAndTricksItemCategory } from "factorio:prototype";

data.extend<TipsAndTricksItemCategory | TipsAndTricksItem>([
  {
    type: "tips-and-tricks-item-category",
    name: "squirrel-madness",
    order: "z-[squirrel-madness]",
  },
  {
    type: "tips-and-tricks-item",
    name: "squirrels-avoid-tunnels",
    tag: "[entity=squirrel]",
    category: "squirrel-madness",
    order: "a",
    // This technology unlocks the underground belt.
    trigger: {
      type: "research",
      technology: "logistics",
    },
  },
]);
