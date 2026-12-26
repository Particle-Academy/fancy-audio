import { defineConfig } from "tsup";

// `clean` is done by the build script, not here: these two configs run in
// parallel, and one cleaning `dist` would delete the other's output.
export default defineConfig([
  {
    entry: {
      index: "src/index.ts",
      analysis: "src/analysis/index.ts",
      modulate: "src/modulate/index.ts",
      react: "src/react/index.ts",
      styles: "src/styles.css",
    },
    format: ["esm", "cjs"],
    dts: {
      entry: {
        index: "src/index.ts",
        analysis: "src/analysis/index.ts",
        modulate: "src/modulate/index.ts",
        react: "src/react/index.ts",
      },
    },
    external: ["react", "react/jsx-runtime"],
    treeshake: true,
    sourcemap: true,
  },
  {
    // The worklet is one self-contained file. A bundler that copies it as an
    // asset copies only this file, so an import of a shared chunk would 404.
    entry: { worklet: "src/live/worklet.ts" },
    format: ["esm"],
    dts: false,
    splitting: false,
    minify: true,
    sourcemap: false,
  },
]);
