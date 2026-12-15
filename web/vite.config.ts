/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The bundle is loaded from disk (Tauri) or from the APK's assets (Android),
// never from a web origin. `base: "./"` keeps asset URLs relative to index.html.
export default defineConfig({
  plugins: [react()],
  base: "./",
  test: {
    // Workers are reused across files instead of one fresh worker (and
    // jsdom) per file: environment setup was ~65% of the suite's time.
    // The trade is shared module/global state between files in a worker,
    // so a test must clean up what it stubs (the suites already unstub
    // globals and unmount roots in afterEach). When a failure smells like
    // cross-file leakage, `npx vitest run --isolate` in web/ restores the
    // one-worker-per-file behaviour to check.
    isolate: false,
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    sourcemap: true,
  },
});
