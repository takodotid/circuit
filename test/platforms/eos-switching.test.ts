import { expect, test } from "bun:test";
import { DEVICE } from "../../src/config/keys";
import type { Shape } from "../../src/config/keys";
import type { Device } from "../../src/model";
import { EosSwitching } from "../../src/platforms/eos/switching";

/** An access switch of Terramix: Novaram's frames cross in one VLAN, Aluxis keeps its own IDs, and a private VLAN serves a rack. */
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
            "100g-1": { qinq_vlan: "novaram-transport" },
            "100g-2": { qinq_vlan: "default" },
            "100g-3": { trunk_vlans: ["aluxis-core", "novaram-transport"], vlan_translation: [{ from: 20, to: "aluxis-core" }] },
            "100g-4": { access_vlan: "rack-isolated" },
            "100g-5": { trunk_vlans: ["rack-hosts"] },
            "100g-6": { addresses: ["198.51.100.1/31"] },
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

test("a QinQ port is a dot1q-tunnel port in its VLAN, and VLAN 1 is the access VLAN EOS doesn't print", () => {
    expect(EosSwitching.interfaceLines(edge, "100g-1")).toEqual(["switchport access vlan 2100", "switchport mode dot1q-tunnel"]);
    expect(EosSwitching.interfaceLines(edge, "100g-2")).toEqual(["switchport mode dot1q-tunnel"]);
    expect(EosSwitching.interfaceLines(edge, "uplink")).toEqual(["switchport access vlan 2100", "switchport mode dot1q-tunnel"]);
});

test("a translation maps the ID on the cable to the VLAN's own ID, both ways", () => {
    expect(EosSwitching.interfaceLines(edge, "100g-3")).toEqual(["switchport vlan translation 20 300"]);
    expect(EosSwitching.refused(edge)).toEqual([]);
});

test("a port that only carries VLANs has nothing of its own, and neither has a routed port", () => {
    expect(EosSwitching.interfaceLines(edge, "100g-4")).toEqual([]);
    expect(EosSwitching.interfaceLines(edge, "100g-5")).toEqual([]);
    expect(EosSwitching.interfaceLines(edge, "100g-6")).toEqual([]);
});

test("a secondary VLAN names its primary, and primary VLANs come first", () => {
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

test("the VLAN interface on a primary VLAN maps its secondary VLANs, and a run of two or more prints as a range", () => {
    expect(EosSwitching.interfaceLines(edge, "rack-gateway")).toEqual(["pvlan mapping 501-503"]);

    const two = edit((device) => delete device.switching!.vlans!["rack-backup"]);
    expect(EosSwitching.interfaceLines(two, "rack-gateway")).toEqual(["pvlan mapping 501-502"]);
});

test("a VLAN interface on a plain VLAN maps nothing", () => {
    const plain = edit((device) => {
        device.interfaces!.vlan_interface!["rack-gateway"]!.vlan = "aluxis-core";
    });
    expect(EosSwitching.interfaceLines(plain, "rack-gateway")).toEqual([]);
});

test("a private VLAN refuses a translation on it, and uRPF on any interface", () => {
    const refused = edit((device) => {
        device.interfaces!.ethernet!["100g-3"]!.trunk_vlans = ["rack-hosts", "aluxis-core"];
        device.interfaces!.ethernet!["100g-3"]!.vlan_translation = [{ from: 20, to: "rack-hosts" }];
        device.interfaces!.vlan_interface!["rack-gateway"]!.urpf = { ipv4: "strict" };
    });

    expect(EosSwitching.refused(refused)).toEqual([
        "interfaces.ethernet.100g-3.vlan_translation[0].to rack-hosts, EOS has no VLAN translation on a private VLAN: remove it",
        "interfaces.vlan_interface.rack-gateway.urpf, EOS keeps uRPF and private VLANs apart on a 7060X: remove urpf, or the private VLANs",
    ]);
});

test("a device with no private VLAN may route with uRPF and translate", () => {
    const routed = edit((device) => {
        device.switching!.vlans = { "aluxis-core": { id: 300 } };
        device.interfaces!.ethernet = { "100g-3": { trunk_vlans: ["aluxis-core"], vlan_translation: [{ from: 20, to: "aluxis-core" }] } };
        device.interfaces!.lag = {};
        device.interfaces!.vlan_interface = { gateway: { vlan: "aluxis-core", addresses: ["198.51.100.1/24"], urpf: { ipv4: "loose" } } };
    });
    expect(EosSwitching.refused(routed)).toEqual([]);
});

test("the range for routed ports prints before anything uses it, and EOS's own range prints nothing", () => {
    const reserved = (min: number, max: number) => edit((device) => (device.switching!.reserved_vlans = { min, max }));

    expect(EosSwitching.lines(reserved(4000, 4063))).toEqual(["vlan internal order ascending range 4000 4063"]);
    expect(EosSwitching.lines(reserved(1006, 4094))).toEqual([]);
    expect(EosSwitching.lines(edge)).toEqual([]);
    expect(EosSwitching.refused(reserved(4000, 4063))).toEqual([]);
});

test("a range with fewer VLANs than routed ports and LAGs is refused", () => {
    const tight = edit((device) => {
        device.switching!.reserved_vlans = { min: 4000, max: 4000 };
        device.interfaces!.ethernet!["100g-7"] = { addresses: ["203.0.113.1/31"] };
        device.interfaces!.lag!.core = { addresses: ["203.0.113.3/31"] };
        device.interfaces!.ethernet!["100g-8"] = { in_lag: "core" };
        device.interfaces!.ethernet!["1g-1"] = { addresses: ["192.0.2.10/24"] };
    });

    // The management port, a LAG's member, and the switched ports take no VLAN of the range.
    expect(EosSwitching.refused(tight)).toEqual([
        "switching.reserved_vlans, EOS takes one VLAN of the range for each routed port and LAG, 3 here, and the range holds 1: widen it",
    ]);
});

test("what EOS has no command for is refused, each with what to do", () => {
    const refused = edit((device) => {
        device.switching = { ...device.switching, dhcp_snooping: true, arp_inspection: true, ra_guard: true };
        const uplink = device.interfaces!.lag!.uplink!;
        uplink.dhcp_trusted = true;
        uplink.ra_trusted = true;
        uplink.tpid = "0x88a8";
        device.interfaces!.ethernet!["100g-4"]!.bound_to = [{ mac: "02:00:00:00:00:01", addresses: ["198.51.100.70"] }];
        Object.assign(device.interfaces!.vlan_interface!["rack-gateway"]!, { inner_vlan_id: 1001, proxy_arp: ["198.51.100.99"] });
    });

    expect(EosSwitching.refused(refused)).toEqual([
        "switching.dhcp_snooping, EOS's DHCP snooping adds Option 82 for a relay and has no trusted port, so a rogue DHCP server still answers: remove it",
        "switching.arp_inspection, EOS checks ARP against static source bindings, and Circuit's check also needs DHCP snooping, which EOS has no form of: remove it",
        "switching.ra_guard, EOS has no RA guard: remove it",
        "interfaces.ethernet.100g-4.bound_to, EOS's IP source guard binds one IP address to a MAC address and checks IP packets only: it takes no prefix and holds no other frame back, so remove it",
        "interfaces.lag.uplink.dhcp_trusted, EOS's DHCP snooping has no trusted port: remove it",
        "interfaces.lag.uplink.ra_trusted, EOS has no RA guard to trust a port against: remove it",
        "interfaces.lag.uplink.tpid 0x88a8, EOS sets a TPID with switchport dot1q ethertype on a 7280E or 7500E only: remove it, and the port tags with 0x8100",
        "interfaces.vlan_interface.rack-gateway.inner_vlan_id, an EOS VLAN interface belongs to one VLAN ID, and its manual has no inner tag for it: remove it",
        "interfaces.vlan_interface.rack-gateway.proxy_arp, EOS answers ARP for every address that has a route (ip proxy-arp) and for no single address: remove it",
    ]);
});

test("the default TPID and no proxied address ask for nothing", () => {
    const plain = edit((device) => {
        device.interfaces!.lag!.uplink!.tpid = "0x8100";
        device.interfaces!.vlan_interface!["rack-gateway"]!.proxy_arp = [];
    });
    expect(EosSwitching.refused(plain)).toEqual([]);
});

test("a device with no switching has no line and no refusal", () => {
    const bare = { ...edge, switching: undefined, interfaces: undefined } as Device;
    expect(EosSwitching.lines(bare)).toEqual([]);
    expect(EosSwitching.vlanOrder(bare)).toEqual([]);
    expect(EosSwitching.interfaceLines(bare, "100g-1")).toEqual([]);
    expect(EosSwitching.refused(bare)).toEqual([]);
});

/** Follows a key pattern through the shape of a device's keys: a name is `*`, and a list's item is `[]`. */
function shapeAt(pattern: string): Shape | undefined {
    let shape: Shape | undefined = DEVICE;
    for (const step of pattern.replaceAll("[]", ".[]").split(".")) {
        if (shape === undefined || shape === 0) return undefined;
        const items: [string, Shape][] = Object.entries(shape);
        shape = step === "[]" ? (Array.isArray(shape) ? items[0]?.[1] : undefined) : items.find(([key]) => key === step)?.[1];
    }

    return shape;
}

// A pattern with a typo would leave its key refused as not built, and nothing renders it.
test("every key EosSwitching reads is a key of the language", () => {
    const unknown = EosSwitching.RENDERED.filter((pattern) => shapeAt(pattern) === undefined);
    expect(unknown).toEqual([]);
});
