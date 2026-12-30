import { cloudflare } from "./cloudflare";
import { google } from "./google";

// Keeps `members.parts` in the project when the list has no member.
const empty = { parts: {} };

export const members = merge([empty, cloudflare, google]);
