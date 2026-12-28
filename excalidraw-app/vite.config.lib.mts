import { resolve } from "node:path";
import { defineConfig } from "vite";
import { DiagnosticCategory } from "typescript";
import dts from "vite-plugin-dts";
import packageJson from "./package.json";
import config from "./vite.config.core.mjs";

// https://vitejs.dev/config/
export default defineConfig({
  ...config,

  build: {
    ...config.build,
    outDir: "dist",
    lib: {
      entry: { App: resolve("./App.tsx"), editor: resolve("./editor.tsx") },
      name: "App",
      formats: ["es", "cjs"],
      fileName: (format, entryName) =>
        `${entryName}.${format === "cjs" ? "cjs" : "mjs"}`,
    },
    rollupOptions: {
      ...config.build.rollupOptions,
      output: {
        ...config.build.rollupOptions.output,
        exports: "named",
        globals: {
          react: "React",
          "react-dom": "ReactDOM",
        },
      },
      // make sure to externalize deps that shouldn't be bundled
      // into your library
      external: (id) =>
        Object.keys(packageJson.peerDependencies).some(
          (dep) => id === dep || id.startsWith(`${dep}/`),
        ),
    },
  },
  plugins: [
    ...config.plugins,
    dts({
      tsconfigPath: resolve("../tsconfig.json"),
      entryRoot: resolve(".."),
      include: [
        resolve("App.tsx"),
        resolve("editor.tsx"),
        resolve("boardTypes.ts"),
        resolve("*.d.ts"),
      ],
      afterDiagnostic(diagnostics) {
        if (
          diagnostics.some(
            ({ category }) => category === DiagnosticCategory.Error,
          )
        ) {
          throw new Error("Failed to generate public library declarations");
        }
      },
    }),
  ],
});
