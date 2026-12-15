// An address set whose members are written outside Circuit can't say who reaches the device: Circuit doesn't know them.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectError, Project } from "../../src/project";

const folder = mkdtempSync(join(tmpdir(), "circuit-external-sets-"));
let stopped: string[];

const router = {
    name: "edge-01",
    site: "test",
    platform: "routeros",
    model: "CCR2216-1G-12XS-2XQ",
    connection: { host: "10.0.10.1", user: "admin" },
    system: { users: { admin: { role: "admin", password: { secret: "PASSWORD" } } } },
    management: { allow: "ddos-targets", ssh: {} },
    firewall: { address_sets: { "ddos-targets": "external" } },
};

beforeAll(async () => {
    writeFileSync(join(folder, "circuit.ts"), `export const net = circuit({ asn: 64500, sites: { test: { description: "test" } } });\n`);
    mkdirSync(join(folder, "sites", "test"), { recursive: true });
    writeFileSync(
        join(folder, "sites", "test", "edge-01.ts"),
        `import { net } from "../../circuit";\n\nexport default net.device(${JSON.stringify(router, null, 4)});\n`
    );
    stopped = await Project.read(folder).then(
        () => [],
        (error: unknown) => (error instanceof ProjectError ? error.lines : [String(error)])
    );
});

afterAll(() => rmSync(folder, { recursive: true, force: true }));

test("management.allow may not name a set written outside Circuit", () => {
    expect(stopped).toEqual([
        "edge-01: management.allow: ddos-targets's members are written outside Circuit, so Circuit can't write who reaches the device. List the addresses, or a set of them.",
    ]);
});
