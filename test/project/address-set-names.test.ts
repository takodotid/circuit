import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Project } from "../../src/project";

const folder = mkdtempSync(join(tmpdir(), "circuit-address-set-names-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

test("a device and a check get the addresses of the set that `management.allow` names", async () => {
    mkdirSync(join(folder, "sites", "home"), { recursive: true });
    writeFileSync(
        join(folder, "circuit.ts"),
        `export const as64500 = circuit({
    asn: 64500,
    sites: { home: { description: "Home" } },
    checks: { allowed: ({ devices }) => (devices[0].management.allow.includes("192.0.2.0/28") ? [] : [{ message: "no address" }]) },
});
`
    );
    writeFileSync(
        join(folder, "sites", "home", "r1.ts"),
        `import { as64500 } from "../../circuit";

export default as64500.device({
    name: "r1",
    site: "home",
    platform: "routeros",
    model: "RB5009UG+S+",
    connection: { host: "192.0.2.1", user: "admin" },
    system: { users: { admin: { role: "admin", password: secret("ADMIN") } } },
    management: { allow: "operators", ssh: {} },
    firewall: { address_sets: { operators: ["192.0.2.0/28", "2001:db8::/64"] } },
});
`
    );

    const [network] = (await Project.read(folder)).networks;
    expect(network?.devices.r1?.management?.allow).toEqual(["192.0.2.0/28", "2001:db8::/64"]);
});
