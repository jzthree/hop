import { defineConfig } from "tsup";

// hay-shared exists only in this workspace: it goes inside, so what npm ships
// runs without it. The other dependencies are hop's own (../../../package.json).
export default defineConfig({ entry: ["src/lib.ts", "src/index.ts"], format: "esm", dts: true, noExternal: ["hay-shared"] });
