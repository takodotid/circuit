import { terramix } from "./terramix";

// Keeps `tenants.parts` and `tenants.rules` in the project when the list has no tenant.
const empty = { parts: {}, rules: { edge_acl: part("acl", []) } };

export const tenants = merge([empty, terramix]);
