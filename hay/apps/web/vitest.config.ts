import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    setupFiles: "./src/setupTests.ts",
    globals: true,
    // Node 25's own localStorage hides jsdom's and throws. Use jsdom's
    // everywhere, so a run here behaves like one on CI's older Node.
    execArgv: ["--no-experimental-webstorage"],
    exclude: ["playwright/**"]
  }
});
