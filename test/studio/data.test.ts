import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProjectRead } from "../../src/project";
import { StudioDataReader } from "../../src/studio/data";
import type { StudioError } from "../../src/studio/types";

const device = (name: string, more: object) => ({
    name,
    site: "dc-1",
    platform: "routeros",
    model: "CCR2216-1G-12XS-2XQ",
    connection: { host: "192.0.2.254", user: "operator" },
    ...more,
});
const network = (name: string, prefixes: object, devices: { name: string }[]) => ({
    name,
    settings: { prefixes },
    devices: Object.fromEntries(devices.map((one) => [one.name, one])),
    files: {},
});
const build = (...networks: object[]) => StudioDataReader.build("project", { networks, warnings: [] } as unknown as ProjectRead);

describe("the data of a project", () => {
    test("a session is complete only if the other device has a session of the same family", () => {
        const router = (name: string, host: number, neighbors: object) =>
            device(name, {
                interfaces: { ethernet: { "sfp-1": { addresses: [`203.0.113.${host}/30`, `2001:db8::${host}/64`] } } },
                routing: { bgp: { asn: 64500, router_id: `203.0.113.${host}`, neighbors } },
            });
        const { sessions } = build(
            network("one", {}, [
                router("edge-01", 1, {
                    v4: { address: "203.0.113.2", remote_as: 64500 },
                    v6: { address: "2001:db8::2", remote_as: 64500 },
                    external: { address: "198.51.100.1", remote_as: 64501 },
                }),
                router("edge-02", 2, { v4: { address: "203.0.113.1", remote_as: 64500 } }),
            ])
        );
        expect(sessions.map(({ device: owner, name, far, oneSided }) => [owner, name, far, oneSided])).toEqual([
            ["edge-01", "v4", "edge-02", undefined],
            ["edge-01", "v6", "edge-02", true],
            ["edge-01", "external", "AS64501", undefined],
            ["edge-02", "v4", "edge-01", undefined],
        ]);
    });

    test("a cable is in the list one time, and shows if the other end has no link", () => {
        const linked = (name: string, ethernet: Record<string, object>) => device(name, { interfaces: { ethernet } });
        const { cables } = build(
            network("one", {}, [
                linked("edge-01", {
                    "sfp-1": { link: { device: "edge-02", port: "sfp-1" } },
                    "sfp-2": { link: { device: "edge-02", port: "sfp-2" } },
                }),
                linked("edge-02", { "sfp-1": { link: { device: "edge-01", port: "sfp-1" } } }),
            ])
        );
        expect(cables.map(({ port, farPort, oneSided }) => [port, farPort, oneSided])).toEqual([
            ["sfp-1", "sfp-1", undefined],
            ["sfp-2", "sfp-2", true],
        ]);
    });

    test("a cable to external equipment goes to its name, and the cables of one LAG are one line", () => {
        const { cables, graph } = build(
            network("one", {}, [
                device("edge-01", {
                    switching: { vlans: { office: { id: 10 } } },
                    interfaces: {
                        ethernet: {
                            "sfp-1": { description: "Circuit 1", link: { outside: "Example ISP" } },
                            "sfp-2": { in_lag: "to-server", link: { outside: "server-01" } },
                            "sfp-3": { in_lag: "to-server", link: { outside: "server-01" } },
                        },
                        lag: { "to-server": { mode: "lacp", trunk_vlans: ["office"] } },
                    },
                }),
            ])
        );
        expect(cables.map(({ port, farDevice, farPort, oneSided }) => [port, farDevice, farPort, oneSided])).toEqual([
            ["sfp-1", "Example ISP", undefined, undefined],
            ["sfp-2", "server-01", undefined, undefined],
            ["sfp-3", "server-01", undefined, undefined],
        ]);
        expect(graph.nodes.filter(({ kind }) => kind === "outside").map(({ label }) => label)).toEqual(["Example ISP", "server-01"]);
        expect(graph.edges.map(({ layer, to, label }) => [layer, to, label])).toEqual([
            ["l1", "outside:Example ISP", "sfp-1"],
            ["l1", "outside:server-01", "to-server, 2 cables"],
            ["l2", "outside:server-01", "office"],
        ]);
    });

    test("a prefix group shows its network only if the project has more than one network", () => {
        const owners = (...networks: object[]) => build(...networks).addressSpace.spaces.map(({ owner }) => owner);
        const [one, two] = [network("one", { ours: { v4: "192.0.2.0/24" } }, []), network("two", { ours: { v4: "198.51.100.0/24" } }, [])];
        expect(owners(one)[0]).toContain("ours.v4");
        expect(owners(one)[0]).not.toContain("one.");
        expect(owners(one, two).map((owner) => /(one|two)\.ours\.v4/.exec(owner)?.[1])).toEqual(["one", "two"]);
    });

    test("a feature that is not tested on a real device is a warning, without an option that Studio does not have", () => {
        const firewall = device("fw-01", {
            platform: "fortios",
            model: "FG-3700D",
            firewall: {
                flood_limits: [{ if: { in_interface: "sfp-5" }, limits: { tcp_syn: { pps: 3000, then: "syn_proxy" } } }],
            },
        });
        const findings = build(network("one", {}, [firewall])).findings.filter(({ message }) => message.includes("not tested"));

        expect(findings).toEqual([
            {
                level: "warning",
                device: "fw-01",
                message:
                    "firewall.flood_limits[0].limits.tcp_syn.then syn_proxy is not tested on a real device. First, test it on a lab device.",
            },
        ]);
    });

    test("if Circuit cannot render a device, the config shows the cause", () => {
        const data = build(network("one", {}, [device("edge-01", { platform: "unknown" })]));
        expect(data.rendered["edge-01"]).toBe("Circuit cannot render this device. There is no platform unknown.");
        expect(data.devices).toHaveLength(1);
    });

    test("an error in the render of one device shows in its config, and the other devices have their configs", () => {
        const incorrect = { platform: "raisecom-ros", model: "RAX721-C-6C48", management: { allow: "admins" } };
        const { rendered } = build(network("one", {}, [device("edge-01", incorrect), device("edge-02", { interfaces: {} })]));
        expect(rendered["edge-01"]).toStartWith("Circuit cannot render this device: edge-01: `management.allow` is the address set admins");
        expect(rendered["edge-02"]).toContain("edge-02");
    });

    test("a project with an error gives the error and no data", async () => {
        const folder = mkdtempSync(join(tmpdir(), "circuit-studio-data-"));
        try {
            const nothing = (await StudioDataReader.gather(folder)) as StudioError;
            expect(nothing.error).toContain("circuit.ts");

            writeFileSync(join(folder, "circuit.ts"), "export const one = circuit({ asn: 64500 });\nthrow new Error('no network');\n");
            const broken = (await StudioDataReader.gather(folder)) as StudioError;
            expect(broken.error).toContain("no network");
        } finally {
            rmSync(folder, { recursive: true, force: true });
        }
    });
});
