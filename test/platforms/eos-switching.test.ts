import { expect, test } from "bun:test";
import { DEVICE } from "../../src/config/keys";
import type { Shape } from "../../src/config/keys";
import type { Device } from "../../src/model";
import { EosSwitching } from "../../src/platforms/eos/switching";

const edge = {
    name: "edge-01",
    site: "lab",
    platform: "eos",
    model: "DCS-7060CX-32S",
    connection: { user: "admin", console: { port: "/dev/cu.usbserial-1110", baud: 9600 } },
    switching: {
        vlans: {
            default: { id: 1 },
            "novaram-transport": { id: 2100 },
            "aluxis-core": { id: 300 },
            "rack-hosts": { id: 500 },
            "rack-isolated": { id: 502, private_vlan: { primary: "rack-hosts", type: "isolated" } },
            "rack-community": { id: 501, private_vlan: { primary: "rack-hosts", type: "community" } },
            "rack-backup": { id: 503, private_vlan: { primary: "rack-hosts", type: "community" } },
        },
    },
    interfaces: {
        ethernet: {
            "qsfp-1": { qinq_vlan: "novaram-transport" },
            "qsfp-2": { qinq_vlan: "default" },
            "qsfp-3": { trunk_vlans: ["aluxis-core", "novaram-transport"], vlan_translation: [{ from: 20, to: "aluxis-core" }] },
            "qsfp-4": { access_vlan: "rack-isolated" },
            "qsfp-5": { trunk_vlans: ["rack-hosts"] },
            "qsfp-6": { addresses: ["198.51.100.1/31"] },
        },
        lag: { uplink: { qinq_vlan: "novaram-transport" } },
        vlan_interface: { "rack-gateway": { vlan: "rack-hosts", addresses: ["198.51.100.65/26"] } },
    },
} as Device;

const edit = (change: (device: Device) => void): Device => {
    const copy = structuredClone(edge);
    change(copy);
    return copy;
};

test("a QinQ port is a dot1q-tunnel port in its VLAN, and EOS does not print VLAN 1 as the access VLAN", () => {
    expect(EosSwitching.interfaceLines(edge, "qsfp-1")).toEqual(["switchport access vlan 2100", "switchport mode dot1q-tunnel"]);
    expect(EosSwitching.interfaceLines(edge, "qsfp-2")).toEqual(["switchport mode dot1q-tunnel"]);
    expect(EosSwitching.interfaceLines(edge, "uplink")).toEqual(["switchport access vlan 2100", "switchport mode dot1q-tunnel"]);
});

test("a translation maps the ID on the cable to the ID of the VLAN, in the two directions", () => {
    expect(EosSwitching.interfaceLines(edge, "qsfp-3")).toEqual(["switchport vlan translation 20 300"]);
    expect(EosSwitching.refused(edge)).toEqual([]);
});

test("a port that only has VLANs has no lines here, and a port that routes has none", () => {
    expect(EosSwitching.interfaceLines(edge, "qsfp-4")).toEqual([]);
    expect(EosSwitching.interfaceLines(edge, "qsfp-5")).toEqual([]);
    expect(EosSwitching.interfaceLines(edge, "qsfp-6")).toEqual([]);
});

test("a secondary VLAN gives the name of its primary VLAN, and primary VLANs come first", () => {
    expect(EosSwitching.vlanLines(edge, "rack-isolated")).toEqual(["private-vlan isolated primary vlan 500"]);
    expect(EosSwitching.vlanLines(edge, "rack-community")).toEqual(["private-vlan community primary vlan 500"]);
    expect(EosSwitching.vlanLines(edge, "rack-hosts")).toEqual([]);
    expect(EosSwitching.vlanOrder(edge)).toEqual([
        "default",
        "novaram-transport",
        "aluxis-core",
        "rack-hosts",
        "rack-isolated",
        "rack-community",
        "rack-backup",
    ]);
});

test("the VLAN interface on a primary VLAN maps its secondary VLANs, and two or more in sequence print as a range", () => {
    expect(EosSwitching.interfaceLines(edge, "rack-gateway")).toEqual(["pvlan mapping 501-503"]);

    const two = edit((device) => delete device.switching!.vlans!["rack-backup"]);
    expect(EosSwitching.interfaceLines(two, "rack-gateway")).toEqual(["pvlan mapping 501-502"]);
});

test("a VLAN interface on a usual VLAN has no map", () => {
    const plain = edit((device) => {
        device.interfaces!.vlan_interface!["rack-gateway"]!.vlan = "aluxis-core";
    });
    expect(EosSwitching.interfaceLines(plain, "rack-gateway")).toEqual([]);
});

test("Circuit rejects a translation on a private VLAN, and uRPF on all interfaces together with a private VLAN", () => {
    const refused = edit((device) => {
        device.interfaces!.ethernet!["qsfp-3"]!.trunk_vlans = ["rack-hosts", "aluxis-core"];
        device.interfaces!.ethernet!["qsfp-3"]!.vlan_translation = [{ from: 20, to: "rack-hosts" }];
        device.interfaces!.vlan_interface!["rack-gateway"]!.urpf = { ipv4: "strict" };
    });

    expect(EosSwitching.refused(refused)).toEqual([
        "interfaces.ethernet.qsfp-3.vlan_translation[0].to rack-hosts: EOS has no VLAN translation on a private VLAN. Remove it.",
        "interfaces.vlan_interface.rack-gateway.urpf: On a 7060X, EOS cannot use uRPF together with private VLANs. Remove urpf, or remove the private VLANs.",
    ]);
});

test("a device without a private VLAN can use uRPF and translate", () => {
    const routed = edit((device) => {
        device.switching!.vlans = { "aluxis-core": { id: 300 } };
        device.interfaces!.ethernet = { "qsfp-3": { trunk_vlans: ["aluxis-core"], vlan_translation: [{ from: 20, to: "aluxis-core" }] } };
        device.interfaces!.lag = {};
        device.interfaces!.vlan_interface = { gateway: { vlan: "aluxis-core", addresses: ["198.51.100.1/24"], urpf: { ipv4: "loose" } } };
    });
    expect(EosSwitching.refused(routed)).toEqual([]);
});

test("the range for ports that route prints before its use, and the default range of EOS does not print", () => {
    const reserved = (min: number, max: number) => edit((device) => (device.switching!.reserved_vlans = { min, max }));

    expect(EosSwitching.lines(reserved(4000, 4063))).toEqual(["vlan internal order ascending range 4000 4063"]);
    expect(EosSwitching.lines(reserved(1006, 4094))).toEqual([]);
    expect(EosSwitching.lines(edge)).toEqual([]);
    expect(EosSwitching.refused(reserved(4000, 4063))).toEqual([]);
});

test("Circuit rejects a range that is too small for the ports and LAGs that route", () => {
    const tight = edit((device) => {
        device.switching!.reserved_vlans = { min: 4000, max: 4000 };
        device.interfaces!.ethernet!["qsfp-7"] = { addresses: ["203.0.113.1/31"] };
        device.interfaces!.lag!.core = { addresses: ["203.0.113.3/31"] };
        device.interfaces!.ethernet!["qsfp-8"] = { in_lag: "core" };
        device.interfaces!.ethernet!["mgmt-1"] = { addresses: ["192.0.2.10/24"] };
    });

    expect(EosSwitching.refused(tight)).toEqual([
        "switching.reserved_vlans: EOS uses one VLAN of the range for each LAG and each port that routes. The device has 3, and the range has 1. Write a larger range.",
    ]);
});

test("Circuit rejects the settings that EOS has no command for, each with the correction", () => {
    const refused = edit((device) => {
        device.switching = { ...device.switching, dhcp_snooping: true, arp_inspection: true, ra_guard: true };
        const uplink = device.interfaces!.lag!.uplink!;
        uplink.dhcp_trusted = true;
        uplink.ra_trusted = true;
        uplink.tpid = "0x88a8";
        device.interfaces!.ethernet!["qsfp-4"]!.bound_to = [{ mac: "02:00:00:00:00:01", addresses: ["198.51.100.70"] }];
        Object.assign(device.interfaces!.vlan_interface!["rack-gateway"]!, { inner_vlan_id: 1001, proxy_arp: ["198.51.100.99"] });
    });

    expect(EosSwitching.refused(refused)).toEqual([
        "switching.dhcp_snooping: On EOS, DHCP snooping adds Option 82 for a relay and has no trusted port. Thus an unauthorized DHCP server can answer. Remove it.",
        "switching.arp_inspection: EOS compares ARP with static source bindings. In Circuit this also uses DHCP snooping, which EOS does not have in that form. Remove it.",
        "switching.ra_guard: EOS has no RA guard. Remove it.",
        "interfaces.ethernet.qsfp-4.bound_to: IP source guard on EOS binds one IP address to a MAC address, and examines only IP packets. It accepts no prefix, and does not stop other frames. Remove it.",
        "interfaces.lag.uplink.dhcp_trusted: DHCP snooping on EOS has no trusted port. Remove it.",
        "interfaces.lag.uplink.ra_trusted: EOS has no RA guard, thus it has no trusted port for it. Remove it.",
        "interfaces.lag.uplink.tpid 0x88a8: EOS sets a TPID with `switchport dot1q ethertype` only on a 7280E or 7500E. Remove it, and the port uses the tag 0x8100.",
        "interfaces.vlan_interface.rack-gateway.inner_vlan_id: A VLAN interface of EOS is for one VLAN ID, and the manual has no inner tag for it. Remove it.",
        "interfaces.vlan_interface.rack-gateway.proxy_arp: EOS answers ARP for all addresses that have a route (ip proxy-arp), but not for only one address. Remove it.",
    ]);
});

test("the default TPID and an empty proxy ARP list give no error", () => {
    const plain = edit((device) => {
        device.interfaces!.lag!.uplink!.tpid = "0x8100";
        device.interfaces!.vlan_interface!["rack-gateway"]!.proxy_arp = [];
    });
    expect(EosSwitching.refused(plain)).toEqual([]);
});

test("a device without switching has no line and no error", () => {
    const bare = { ...edge, switching: undefined, interfaces: undefined } as Device;
    expect(EosSwitching.lines(bare)).toEqual([]);
    expect(EosSwitching.vlanOrder(bare)).toEqual([]);
    expect(EosSwitching.interfaceLines(bare, "qsfp-1")).toEqual([]);
    expect(EosSwitching.refused(bare)).toEqual([]);
});

function shapeAt(pattern: string): Shape | undefined {
    let shape: Shape | undefined = DEVICE;
    for (const step of pattern.replaceAll("[]", ".[]").split(".")) {
        if (shape === undefined || shape === 0) return undefined;
        const items: [string, Shape][] = Object.entries(shape);
        shape = step === "[]" ? (Array.isArray(shape) ? items[0]?.[1] : undefined) : items.find(([key]) => key === step)?.[1];
    }

    return shape;
}

test("each key that EosSwitching reads is a key of the language", () => {
    const unknown = EosSwitching.RENDERED.filter((pattern) => shapeAt(pattern) === undefined);
    expect(unknown).toEqual([]);
});
