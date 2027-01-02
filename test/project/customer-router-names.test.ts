import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Checks } from "../../src/checks";
import { ProjectError, Project } from "../../src/project";

const folder = mkdtempSync(join(tmpdir(), "circuit-customer-router-"));
let stopped: string[] = [];

const router = (tables: string[]) => ({
    name: "cpe-01",
    site: "home",
    platform: "routeros",
    model: "RB5009UG+S+",
    connection: { host: "192.168.77.1", user: "admin" },
    system: { users: { admin: { role: "admin", password: { secret: "PASSWORD" } } } },
    interfaces: {
        ethernet: {
            "rj45-2": { dhcp_client: { default_routes: [{ routing_table: "biznet" }, { routing_table: "biznet2", distance: 200 }] } },
        },
        loopback: { loopback: { addresses: ["192.0.2.1/32"] } },
        wireguard: { wg1: { listen_port: 51811, routing_table: "biznet2", private_key: { secret: "WG" } } },
    },
    routing: { tables: Object.fromEntries(tables.map((table) => [table, {}])) },
    services: { upnp: { internal: ["lan9"], external: "loopback" } },
});

beforeAll(async () => {
    writeFileSync(join(folder, "circuit.ts"), `export const net = circuit({ sites: { home: { description: "home" } } });\n`);
    mkdirSync(join(folder, "sites", "home"), { recursive: true });
    writeFileSync(
        join(folder, "sites", "home", "cpe-01.ts"),
        `import { net } from "../../circuit";\n\nexport default net.device(${JSON.stringify(router(["biznet"]), null, 4)});\n`
    );
    stopped = await Project.read(folder).then(
        () => [],
        (error: unknown) => (error instanceof ProjectError ? error.lines : [String(error)])
    );
});

afterAll(() => rmSync(folder, { recursive: true, force: true }));

test("the error shows a table or an interface that the device does not declare", () => {
    expect(stopped).toEqual([
        "sites/home/cpe-01.ts:24: cpe-01: interfaces.ethernet.rj45-2.dhcp_client.default_routes[1].routing_table: the device has no table biznet2. The nearest name is biznet.",
        "sites/home/cpe-01.ts:46: cpe-01: interfaces.wireguard.wg1.routing_table: the device has no table biznet2. The nearest name is biznet.",
        "cpe-01: services.upnp.internal: the device has no interface lan9.",
    ]);
});

test("a table that only a DHCP client fills is not empty", () => {
    const device = { ...router(["biznet"]), interfaces: { ethernet: router(["biznet"]).interfaces.ethernet } };
    const findings = Checks.run([JSON.parse(JSON.stringify(device))], undefined).map((finding) => finding.message);
    expect(findings.filter((message) => message.includes("the table gets no routes"))).toEqual([]);
});
