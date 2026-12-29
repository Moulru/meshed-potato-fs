import react from "@vitejs/plugin-react";
import { writeFileSync } from "node:fs";
import { defineConfig } from "vite";

export default defineConfig({
  build: { license: { fileName: "licenses.md" } },
  plugins: [
    react(),
    // The build empties dist, but Go needs the folder to exist in a fresh clone.
    { name: "keep-dist", closeBundle: () => writeFileSync("dist/.gitkeep", "") },
  ],
});
