import { defineConfig } from "tsup";

/**
 * Bundles the API for Node: `dist/index.js` is the serverless handler, `dist/server.js` the
 * long-running server. The shared package and the dataset JSON are bundled in; npm
 * dependencies stay external and are installed alongside.
 */
export default defineConfig({
  entry: { index: "src/index.ts", server: "src/server.ts" },
  format: ["esm"],
  platform: "node",
  target: "node22",
  outDir: "dist",
  clean: true,
  sourcemap: true,
  noExternal: ["@twiggy/shared"],
});
