import { expect, test } from "bun:test";
import type { Device, Mpls, PolicyRule } from "../../src/model";
import { Vrp } from "../../src/platforms/vrp/index";
import { Fixtures } from "../fixtures";

const vrp = new Vrp();
const options = { secrets: false, rollback: 10 };
const base = Fixtures.device("single-site--switch");
const sent = (desired: string, current: string) => vrp.plan(desired, current, options).steps.flatMap((step) => step.send);

const policies: Record<string, PolicyRule[]> = {
    labels: [
        { if: { prefix: "192.0.2.255/32" }, then: "accept" },
        { if: { prefix_set: "loopbacks" }, then: "accept" },
        { if: { prefix_length: { max: 24 } }, then: "reject" },
    ],
};

const LDP: Mpls = { ldp: { lsr_id: "192.0.2.255", interfaces: ["core"], targets: ["192.0.2.253"], export_policy: "labels" } };

function routed(mpls: Mpls | undefined): Device {
    return {
        ...base,
        switching: { ...base.switching, vlans: { ...base.switching!.vlans, core: { id: 3981 } } },
        interfaces: {
            ...base.interfaces,
            vlan_interface: { ...base.interfaces!.vlan_interface, core: { vlan: "core", addresses: ["192.0.2.1/30"] } },
            loopback: { loopback: { addresses: ["192.0.2.255/32"] } },
        },
        routing: {
            ...base.routing,
            router_id: "192.0.2.255",
            prefix_sets: { loopbacks: { prefixes: ["192.0.2.240/28", "2001:db8:ffff::/48"] } },
            policies,
            ospf: { areas: { "0.0.0.0": { interfaces: { core: { cost: 10 }, loopback: { passive: true } } } } },
            mpls,
        },
    };
}

const TRAILING = "  ";

const PRINTED = `ip ip-prefix circuit-ldp-labels index 10 permit 192.0.2.255 32
ip ip-prefix circuit-ldp-labels index 20 permit 192.0.2.240 28 greater-equal 28 less-equal 32
ip ip-prefix circuit-ldp-labels index 30 deny 0.0.0.0 0 less-equal 24
#
mpls lsr-id 192.0.2.255
#
mpls
 lsp-trigger all
#
mpls ldp
 #
 ipv4-family
  outbound peer all fec ip-prefix circuit-ldp-labels${TRAILING}
#
mpls ldp remote-peer 192.0.2.253
 remote-ip 192.0.2.253
#
interface Vlanif3981
 ip address 192.0.2.1 255.255.255.252
 ospf cost 10
 mpls
 mpls ldp
#
`;

const printed = (render: string) =>
    `${render.replace(/^ip ip-prefix circuit-ldp-[\s\S]*?^mpls ldp remote-peer [\s\S]*?^#\n/m, "").replace(/^interface Vlanif3981\n[\s\S]*?^#\n/m, "")}${PRINTED}`;

test("VRP labels all routes, gives labels by a prefix list, and the output of the switch gives an empty plan", () => {
    const device = routed(LDP);
    const desired = vrp.render(device);

    for (const block of PRINTED.split("#\n").filter((each) => each.startsWith("mpls")))
        expect(desired).toContain(block.replace(`${TRAILING}\n`, "\n"));
    expect(vrp.plan(desired, printed(desired), options).steps).toEqual([]);
    expect(vrp.unsupported(device)).toEqual([]);
    expect(vrp.experimental(device)).toEqual(["routing.mpls"]);
});

test("VRP enables MPLS on the switch before its VLAN interfaces, and writes the list before the LDP policy that uses it", () => {
    expect(sent(vrp.render(routed(LDP)), vrp.render(routed(undefined)))).toEqual([
        "ip ip-prefix circuit-ldp-labels index 10 permit 192.0.2.255 32",
        "ip ip-prefix circuit-ldp-labels index 20 permit 192.0.2.240 28 greater-equal 28 less-equal 32",
        "ip ip-prefix circuit-ldp-labels index 30 deny 0.0.0.0 0 less-equal 24",
        "mpls lsr-id 192.0.2.255",
        "mpls",
        "lsp-trigger all",
        "quit",
        "mpls ldp",
        "ipv4-family",
        "outbound peer all fec ip-prefix circuit-ldp-labels",
        "quit",
        "quit",
        "mpls ldp remote-peer 192.0.2.253",
        "remote-ip 192.0.2.253",
        "quit",
        "interface Vlanif3981",
        "mpls",
        "mpls ldp",
        "quit",
    ]);
});

test("VRP moves a policy to one neighbor and a session to a different target, and removes the previous session", () => {
    const changed: Mpls = {
        ldp: {
            lsr_id: "192.0.2.255",
            interfaces: ["core"],
            targets: ["192.0.2.252"],
            neighbors: { "192.0.2.2": { export_policy: "labels" } },
        },
    };

    expect(sent(vrp.render(routed(changed)), printed(vrp.render(routed(LDP))))).toEqual([
        "mpls ldp",
        "ipv4-family",
        "undo outbound peer all fec",
        "outbound peer 192.0.2.2 fec ip-prefix circuit-ldp-labels",
        "quit",
        "quit",
        "mpls ldp remote-peer 192.0.2.252",
        "remote-ip 192.0.2.252",
        "quit",
        "undo mpls ldp remote-peer 192.0.2.253",
    ]);

    const renumbered: Mpls = { ldp: { ...LDP.ldp, lsr_id: "192.0.2.254" } };
    expect(sent(vrp.render(routed(renumbered)), printed(vrp.render(routed(LDP))))).toEqual(["mpls lsr-id 192.0.2.254"]);
});

test("VRP removes MPLS from the VLAN interfaces, then the sessions, LDP, MPLS, and the LSR ID, then the list", () => {
    expect(sent(vrp.render(routed(undefined)), printed(vrp.render(routed(LDP))))).toEqual([
        "interface Vlanif3981",
        "undo mpls ldp",
        "undo mpls",
        "quit",
        "undo mpls ldp remote-peer 192.0.2.253",
        "undo mpls ldp",
        "undo mpls",
        "undo mpls lsr-id",
        "undo ip ip-prefix circuit-ldp-labels index 30",
        "undo ip ip-prefix circuit-ldp-labels index 20",
        "undo ip ip-prefix circuit-ldp-labels index 10",
    ]);
});

test("VRP removes the loopback with the LSR ID only after MPLS does not use the ID", () => {
    const without = routed(undefined);
    const withoutLoopback: Device = {
        ...without,
        interfaces: { ...without.interfaces, loopback: undefined },
        routing: { ...without.routing, ospf: { areas: { "0.0.0.0": { interfaces: { core: { cost: 10 } } } } } },
    };
    const steps = vrp.plan(vrp.render(withoutLoopback), printed(vrp.render(routed(LDP))), options).steps;
    const titles = steps.map((step) => step.title);

    expect(titles.indexOf("Loopbacks no longer used")).toBe(titles.indexOf("MPLS no longer used") + 1);
    expect(steps.find((step) => step.title === "Loopbacks no longer used")!.send).toEqual(["undo interface LoopBack0"]);
    expect(steps.filter((step) => step.title !== "Loopbacks no longer used").flatMap((step) => step.send)).not.toContain(
        "undo interface LoopBack0"
    );
});

test("a policy without a rule for IPv4 labels gives no label", () => {
    const device = routed({ ldp: { ...LDP.ldp, export_policy: "ipv6" } });
    const withPolicy = {
        ...device,
        routing: { ...device.routing, policies: { ipv6: [{ if: { family: "ipv6" }, then: "accept" }] } },
    } as Device;

    expect(vrp.render(withPolicy)).toContain("ip ip-prefix circuit-ldp-ipv6 index 10 deny 0.0.0.0 0 less-equal 32\n");
});

test("VRP rejects LDP for IPv6, a policy for received labels, a policy for all neighbors together with one for some, and LDP on a port", () => {
    const refused = routed({
        ldp: {
            ...LDP.ldp,
            interfaces: ["core", "sfp-2"],
            address_families: ["ipv4", "ipv6"],
            ipv6_transport_address: "2001:db8:ffff::255",
            import_policy: "labels",
            neighbors: { "192.0.2.2": { import_policy: "labels", export_policy: "labels" } },
        },
    });

    expect(vrp.unsupported(refused)).toEqual([
        "routing.mpls.ldp.interfaces sfp-2: On VRP, Circuit writes LDP only on a VLAN interface or a routed port. Write one of these.",
        "routing.mpls.ldp.address_families ipv6: V200R005 has no LDP for IPv6. `ipv6-family` is not a command in its `mpls ldp` view, and a VLAN interface rejects `mpls ldp ipv6`. Remove it.",
        "routing.mpls.ldp.ipv6_transport_address: V200R005 has no LDP for IPv6. `ipv6-family` is not a command in its `mpls ldp` view, and a VLAN interface rejects `mpls ldp ipv6`. Remove it.",
        "routing.mpls.ldp.import_policy: V200R005 has no policy for the labels that LDP receives. `inbound peer` is not a command in its `mpls ldp` view. Remove import_policy.",
        "routing.mpls.ldp.neighbors.192.0.2.2.import_policy: V200R005 has no policy for the labels that LDP receives. `inbound peer` is not a command in its `mpls ldp` view. Remove import_policy.",
        "routing.mpls.ldp.neighbors.192.0.2.2.export_policy with routing.mpls.ldp.export_policy: The switch accepts one policy for all LDP neighbors, or policies for some neighbors, but not the two. Remove one of the two.",
    ]);
});

test("VRP rejects a rule of an LDP policy that a prefix list cannot have, also in a policy that it calls", () => {
    const device = routed({ ldp: { ...LDP.ldp, export_policy: "wide" } });
    const refused = {
        ...device,
        routing: {
            ...device.routing,
            policies: {
                wide: [{ if: { prefix: "192.0.2.255/32", prefix_set: "loopbacks" }, then: "accept" }, { call: "fetched" }],
                fetched: [{ if: { prefix_set: "upstream-origins" }, then: "reject" }],
            },
            prefix_sets: {
                ...device.routing!.prefix_sets,
                "upstream-origins": { source: { registry: "ripe-stat", query: "AS64501", family: "ipv4" } },
            },
        },
    } as Device;

    expect(vrp.unsupported(refused)).toEqual([
        "routing.policies.fetched[0].if.prefix_set upstream-origins, from a registry, in an LDP policy: The policy must have an entry for each prefix. Write the prefixes.",
        "routing.policies.wide[0].if.prefix_set, with prefix: A node matches one prefix list for each family. Write one of them.",
    ]);
});

test("VRP rejects RSVP-TE, OSPF traffic engineering, pseudowires, VPLS, and L3VPN, and gives the answer of the switch for each", () => {
    const device = routed({ ...LDP, rsvp_te: { interfaces: { core: { bandwidth: "1G" } } } });
    const ospf = device.routing!.ospf!;
    const refused: Device = {
        ...device,
        routing: {
            ...device.routing,
            ospf: { ...ospf, areas: { "0.0.0.0": { ...ospf.areas["0.0.0.0"]!, traffic_engineering: true } } },
            vrfs: { customer: { route_distinguisher: "64500:1", route_targets: { import: ["64500:1"], export: ["64500:1"] } } },
        },
        interfaces: { ...device.interfaces, pseudowire: { "pw-1": { peer: "192.0.2.2", pw_id: 1, access_vlan: "home" } } },
    };

    expect(vrp.unsupported(refused)).toEqual(
        expect.arrayContaining([
            "interfaces.pseudowire.pw-1, a pseudowire: V200R005 on a CE6855 has none. `display mpls l2vc` is not a command, and a VLAN interface rejects `mpls l2vc`. Remove it.",
            "routing.mpls.rsvp_te: V200R005 on a CE6855 has no RSVP-TE. `mpls te` and `mpls rsvp-te` are not commands in its `mpls` view, and `explicit-path` is not a command. Remove rsvp_te.",
            "routing.ospf.areas.0.0.0.0.traffic_engineering: V200R005 on a CE6855 has no traffic engineering. `mpls-te enable` is not a command in an OSPF area. Remove traffic_engineering.",
            "routing.vrfs.customer.route_distinguisher, L3VPN: In the guide of Huawei, a CloudEngine switch cannot be a PE on an MPLS network. V200R005 resets each session that starts to transmit vpnv4. Thus L3VPN is not tested on a switch. Remove it.",
        ])
    );
    expect(vrp.unsupported(refused).filter((refusal) => refusal.includes("traffic_engineering"))).toHaveLength(1);
});

test("VRP rejects MPLS together with a private VLAN, because the guide from Huawei does not let the two run together", () => {
    const device = routed(LDP);
    const isolated: Device = {
        ...device,
        switching: {
            ...device.switching,
            vlans: { ...device.switching!.vlans, kiosks: { id: 3984, private_vlan: { primary: "home", type: "isolated" } } },
        },
    };

    expect(vrp.unsupported(isolated)).toContain(
        "switching.vlans.kiosks.private_vlan with routing.mpls: On VRP, a private VLAN is a MUX VLAN. In the CloudEngine MPLS guide of Huawei, MPLS and a MUX VLAN cannot run together. Remove one of the two."
    );
});
