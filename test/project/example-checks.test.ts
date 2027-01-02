import { afterAll, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Project } from "../../src/project";

const READ_PROJECT_MS = 30_000;

const examples = join(import.meta.dir, "..", "..", "examples");
const scratch = mkdtempSync(join(tmpdir(), "circuit-example-checks-"));

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const problemsAfter = async (example: string, file: string, before: string, after: string): Promise<string> => {
    const folder = join(scratch, example);
    cpSync(join(examples, example), folder, { recursive: true });
    const text = readFileSync(join(folder, file), "utf8");
    expect(text).toContain(before);
    writeFileSync(join(folder, file), text.replace(before, after));

    return Project.read(folder).then(
        () => "",
        (error: Error) => error.message
    );
};

test(
    "the example `single-site` rejects a management VLAN on an access port",
    async () => {
        const problems = await problemsAfter("single-site", "sites/home/switch.ts", 'access_vlan: "guests"', 'access_vlan: "mgmt"');
        expect(problems).toContain("interfaces.ethernet.sfp-4: gives management to each device that a person connects.");
    },
    READ_PROJECT_MS
);

test(
    "the example `edge-router` rejects a BGP neighbor without an import policy",
    async () => {
        const problems = await problemsAfter("edge-router", "sites/pop-1/edge-01.ts", 'import_policy: "transit-import",', "");
        expect(problems).toContain("routing.bgp.neighbors.hurricane-electric: has no import_policy");
    },
    READ_PROJECT_MS
);

test(
    "the example `colocation` rejects two networks that overlap on one device",
    async () => {
        const problems = await problemsAfter("colocation", "tenants/terramix.ts", '"198.51.100.9/29"', '"198.51.100.9/24"');
        expect(problems).toContain("Give a different block to each.");
    },
    READ_PROJECT_MS
);

test(
    "the example `internet-exchange` rejects a member port without a description",
    async () => {
        const problems = await problemsAfter("internet-exchange", "members/google.ts", ', description: "Google, AS15169"', "");
        expect(problems).toContain("interfaces.ethernet.qsfp-1: is on the peering LAN, but has no name of a member.");
    },
    READ_PROJECT_MS
);
