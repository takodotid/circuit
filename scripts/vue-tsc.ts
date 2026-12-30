import { run } from "vue-tsc";

// TypeScript 7 does not have the JavaScript API that `vue-tsc` uses.
run(require.resolve("typescript-6/lib/tsc"));
