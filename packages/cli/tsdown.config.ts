import { defineConfig } from "tsdown";

export default defineConfig([
  {
    entry: { index: "src/index.ts" },
    format: "esm",
    platform: "neutral",
    dts: true,
  },
  {
    entry: { bin: "src/bin.ts" },
    format: "esm",
    platform: "node",
    dts: false,
  },
]);
