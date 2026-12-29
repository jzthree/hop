import { defineConfig } from "tsup";

// hay-shared goes inside, as in ../server/tsup.config.ts.
export default defineConfig({ entry: ["src/index.ts"], format: "esm", noExternal: ["hay-shared"] });
