import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Checks } from "../../src/checks";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Project } from "../../src/project";

const options = { secrets: false, rollback: 10 };

function device(platform: string, model: string, more: object): Device {
    const written = {
        name: "edge-01",
        site: "lab",
        platform,
        model,
        connection: { host: "192.0.2.10", user: "netops" },
        system: { users: { netops: { role: "admin", password: { secret: "NETOPS" } } } },
        switching: { vlans: { phones: { id: 20 } } },
        interfaces: {
            vlan_interface: { phones: { vlan: "phones", addresses: ["192.0.2.1/26", "2001:db8:20::1/64"] } },
        },
        ...more,
    };
    return written as Device;
}

const marking = (found: string[]) => found.filter((field) => field.includes("marking"));

test("RouterOS marks packets in the forward chain of the mangle table, and each rule stops the chain for its packets", () => {
    const sample = device("routeros", "CHR", {
        qos: {
            marking: [
                {
                    description: "Voice",
                    if: { in_interface: "phones", protocol: "udp", dst_port: { min: 16384, max: 32767 } },
                    then: { dscp: "ef", pcp: 5 },
                },
                { description: "Video", if: { family: "ipv4", dscp: "af42" }, then: { dscp: "af41" } },
                { description: "Background", if: { src: "2001:db8:20::/64" }, then: { pcp: 1 } },
            ],
        },
    });

    expect(marking(Platforms.get("routeros").unsupported(sample))).toEqual([]);
    const adapter = Platforms.get("routeros");
    const text = adapter.render(sample);
    expect(adapter.plan(text, text, options).steps).toEqual([]);

    const ipv4 = text.slice(text.indexOf("/ip firewall mangle"), text.indexOf("\n/", text.indexOf("/ip firewall mangle") + 1));
    expect(ipv4.split("\n").slice(1)).toEqual([
        "add action=set-priority chain=forward comment=Voice dst-port=16384-32767 in-interface=phones new-priority=5 protocol=udp",
        "add action=change-dscp chain=forward comment=Voice dst-port=16384-32767 in-interface=phones new-dscp=46 passthrough=no protocol=udp",
        "add action=change-dscp chain=forward comment=Video dscp=36 new-dscp=34 passthrough=no",
    ]);
    expect(text).toContain(
        "add action=set-priority chain=forward comment=Background new-priority=1 passthrough=no src-address=2001:db8:20::/64"
    );
});

test("RouterOS rejects a mark if packets can bypass the mangle table", () => {
    const sample = device("routeros", "CCR2216-1G-12XS-2XQ", {
        system: { users: {}, hardware_offload: true },
        interfaces: {
            vlan_interface: {
                phones: { vlan: "phones", addresses: ["192.0.2.1/26"], hardware_offload: false },
                office: { vlan: "phones", addresses: ["192.0.2.65/26"] },
            },
        },
        firewall: { filter: { forward: { rules: [{ then: "accept", fast_path: true }] } } },
        qos: {
            marking: [
                { if: { in_interface: "phones" }, then: { dscp: "ef" } },
                { if: { in_interface: "office", dscp: ["af11", "af12"] }, then: { dscp: "cs0" } },
            ],
        },
    });

    expect(marking(Platforms.get("routeros").unsupported(sample))).toEqual([
        "qos.marking with a fast_path rule: The flows of that rule skip the mangle table. Remove fast_path.",
        "qos.marking[1] with system.hardware_offload: The traffic that the switch chip routes skips the mangle table. In if.in_interface or if.out_interface, match a VLAN interface with hardware_offload: false.",
        "qos.marking[1].if.dscp with a list: Write one rule for each value.",
    ]);
});

test("Raisecom ROS rejects marking, because its traffic policy also marks the frames that a port switches", () => {
    const rules = { qos: { marking: [{ then: { dscp: "cs0" } }] } };
    expect(marking(Platforms.get("raisecom-ros").unsupported(device("raisecom-ros", "RAX721-C-6C48", rules)))).toEqual([
        "qos.marking: Circuit does not build this on Raisecom ROS. The switch marks with a traffic policy on the input port, and this policy marks the packets that the port routes and also those that it switches in a VLAN. Remove qos.marking.",
    ]);
});

test("validate finds each error in a marking rule", () => {
    const sample = device("routeros", "CHR", {
        qos: {
            marking: [
                { if: { dscp: "EF" }, then: { dscp: "af44" } },
                { then: {} },
                { then: "ef" },
                { if: { dscp: [] }, then: { pcp: 8 } },
                { if: { src: "192.0.2.0/24", dst: "2001:db8::/32" }, then: { dscp: "cs1" } },
            ],
        },
    });

    const messages = Checks.run([sample], undefined).map((finding) => finding.message);
    expect(messages.filter((message) => message.includes("qos.marking"))).toEqual([
        "qos.marking: src and dst are of different families, thus no packet can match the rule. Write two IPv4 prefixes or two IPv6 prefixes.",
        'qos.marking[0].then.dscp "af44" is not a DSCP name. The nearest name is af41.',
        'qos.marking[0].if.dscp "EF" is not a DSCP name. The nearest name is ef.',
        "qos.marking[1].then has no mark. Write one or more of dscp, pcp, and class.",
        'qos.marking[2].then "ef" is not a marking. Write one or more of dscp, pcp, and class, such as { dscp: "ef" }, { pcp: 5 }, or { class: "voice" }.',
        "qos.marking[3].then.pcp 8 is not an integer from 0 to 7.",
        "qos.marking[3].if.dscp is an empty list, thus the rule matches no packet. Write a DSCP, or remove dscp.",
    ]);
});

const folder = mkdtempSync(join(tmpdir(), "circuit-marking-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

let read: Awaited<ReturnType<typeof Project.read>>;
beforeAll(async () => {
    const router = device("routeros", "CHR", {
        firewall: { interface_sets: { inside: ["phones", "office"] } },
        interfaces: {
            vlan_interface: {
                phones: { vlan: "phones", addresses: ["192.0.2.1/26"] },
                office: { vlan: "phones", addresses: ["192.0.2.65/26"] },
            },
        },
        qos: { marking: [{ description: "Remark", if: { in_interface_set: "inside", dscp: ["af11", "af12"] }, then: { dscp: "cs1" } }] },
    });
    writeFileSync(join(folder, "circuit.ts"), `export const net = circuit({ asn: 64500, sites: { lab: { description: "lab" } } });\n`);
    mkdirSync(join(folder, "sites", "lab"), { recursive: true });
    writeFileSync(
        join(folder, "sites", "lab", "edge-01.ts"),
        `import { net } from "../../circuit";\n\nexport default net.device(${JSON.stringify(router, null, 4)});\n`
    );
    read = await Project.read(folder);
});

test("a list or an interface set in a marking rule makes one rule for each value, with the interfaces first and the DSCP last", () => {
    expect(read.networks[0]?.devices["edge-01"]?.qos?.marking).toEqual([
        { description: "Remark", if: { in_interface: "phones", dscp: "af11" }, then: { dscp: "cs1" } },
        { description: "Remark", if: { in_interface: "phones", dscp: "af12" }, then: { dscp: "cs1" } },
        { description: "Remark", if: { in_interface: "office", dscp: "af11" }, then: { dscp: "cs1" } },
        { description: "Remark", if: { in_interface: "office", dscp: "af12" }, then: { dscp: "cs1" } },
    ]);
});
