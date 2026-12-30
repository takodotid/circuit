// VitePress makes one page from `[group].md` for each path here.

import { Fields } from "../../.vitepress/fields.ts";

export default {
    watch: ["../../../src/config/*.ts"],
    paths: () => Fields.pages(),
};
