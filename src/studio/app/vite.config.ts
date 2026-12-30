import vue from "@vitejs/plugin-vue";
import { join } from "node:path";
import { defineConfig } from "vite";
import { FieldDocsReader } from "../field-docs.ts";

export default defineConfig({
    root: import.meta.dirname,
    plugins: [vue()],
    define: { __FIELD_DOCS__: JSON.stringify(FieldDocsReader.pack(FieldDocsReader.read(join(import.meta.dirname, "..", "..", "config")))) },
    logLevel: "warn",
    build: {
        outDir: join(import.meta.dirname, "..", "..", "..", "dist", "studio"),
        emptyOutDir: true,
        chunkSizeWarningLimit: 1500,
    },
});
