import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Checks } from "../../src/checks";
import { Project } from "../../src/project";
import type { ProjectRead } from "../../src/project";

const folder = mkdtempSync(join(tmpdir(), "circuit-rule-families-"));
let read: ProjectRead;

const router = {
    name: "r1",
    site: "test",
    platform: "routeros",
    model: "CCR2216-1G-12XS-2XQ",
    connection: { host: "10.0.10.1", user: "admin" },
    system: { users: { admin: { role: "admin", password: { secret: "PASSWORD" } } } },
    firewall: {
        filter: {
            forward: {
                rules: [
                    { description: "operators", if: { src: "10.0.20.0/24", dst: ["192.0.2.2/32", "2001:db8::2/128"] }, then: "accept" },
                    { description: "nothing else", if: { dst: ["192.0.2.2/32", "2001:db8::2/128"] }, then: "drop" },
                    { description: "never", if: { src: "10.0.20.0/24", dst: "2001:db8::2/128" }, then: "accept" },
                ],
            },
        },
    },
};

beforeAll(async () => {
    writeFileSync(join(folder, "circuit.ts"), `export const net = circuit({ asn: 64500, sites: { test: { description: "test" } } });\n`);
    mkdirSync(join(folder, "sites", "test"), { recursive: true });
    writeFileSync(
        join(folder, "sites", "test", "r1.ts"),
        `import { net } from "../../circuit";\n\nexport default net.device(${JSON.stringify(router, null, 4)});\n`
    );
    read = await Project.read(folder);
});

afterAll(() => rmSync(folder, { recursive: true, force: true }));

test("Circuit ignores a src and a dst of different families, and gives a warning for a rule that has no other match", () => {
    const device = read.networks[0]?.devices.r1;
    expect(device?.firewall?.filter?.forward?.rules).toEqual([
        { description: "operators", if: { src: "10.0.20.0/24", dst: "192.0.2.2/32" }, then: "accept" },
        { description: "nothing else", if: { dst: "192.0.2.2/32" }, then: "drop" },
        { description: "nothing else", if: { dst: "2001:db8::2/128" }, then: "drop" },
        { description: "never", if: { src: "10.0.20.0/24", dst: "2001:db8::2/128" }, then: "accept" },
    ]);

    const messages = device ? Checks.run([device], undefined).map((finding) => finding.message) : [];
    expect(messages).toContain(
        "firewall.filter.forward.rules (never): src and dst are of different families, thus no packet can match the rule. Write two IPv4 prefixes or two IPv6 prefixes."
    );
    expect(messages.filter((message) => message.includes("are of different families"))).toHaveLength(1);
});
