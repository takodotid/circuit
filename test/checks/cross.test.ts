import { expect, test } from "bun:test";
import { join } from "node:path";
import { Checks } from "../../src/checks";
import { Utils } from "../../src/core/utils";
import type { Device, IP, Ipsec, Lag, Port } from "../../src/model";

const findings = (...devices: Device[]) =>
    Checks.run(devices, undefined).map((finding) => `${finding.level} ${finding.device}: ${finding.message}`);

const users = { admin: { role: "admin" as const, password: { secret: "PASSWORD" } } };

function routers(): [Device, Device] {
    const router = (n: 1 | 2): Device => ({
        name: `r${n}`,
        site: "test",
        platform: "routeros",
        model: "CCR2216-1G-12XS-2XQ",
        connection: { host: `10.0.10.${n}`, user: "admin" },
        system: { users },
        switching: { vlans: { mgmt: { id: 10 } } },
        interfaces: {
            ethernet: {
                "qsfp-1": { addresses: [`10.0.0.${n}/30`], link: { device: `r${3 - n}`, port: "qsfp-1" } },
                "sfp-1": { trunk_vlans: ["mgmt"], link: { device: `r${3 - n}`, port: "sfp-1" } },
            },
            loopback: { loopback: { addresses: [`10.255.0.${n}/32`] } },
            vlan_interface: { mgmt: { vlan: "mgmt", addresses: [`10.0.10.${n}/24`], vrrp: [{ id: 1, address: "10.0.10.254" }] } },
            gre: { gre: { local_address: `10.255.0.${n}`, remote_address: `10.255.0.${3 - n}` } },
            vxlan: { vxlan: { vni: 100, local_address: `10.255.0.${n}`, remote_address: `10.255.0.${3 - n}` } },
        },
        routing: {
            bgp: {
                asn: 64500,
                neighbors: { [`r${3 - n}`]: { address: `10.255.0.${3 - n}`, remote_as: 64500, local_address: `10.255.0.${n}` } },
            },
        },
    });

    return [router(1), router(2)];
}

function withInterfaces<K extends keyof NonNullable<Device["interfaces"]>>(
    device: Device,
    kind: K,
    changes: NonNullable<Device["interfaces"]>[K]
): Device {
    return { ...device, interfaces: { ...device.interfaces, [kind]: { ...device.interfaces?.[kind], ...changes } } };
}

const port = (device: Device, name: string): Port => device.interfaces!.ethernet![name]!;

test("two devices with settings that match have no errors", () => {
    expect(findings(...routers())).toEqual([]);
});

test("an address on two devices is an error, but on two loopbacks it is a warning, because of anycast", () => {
    const [r1, r2] = routers();

    const clash = findings(r1, withInterfaces(r2, "vlan_interface", { mgmt: { vlan: "mgmt", addresses: ["10.0.10.1/24"] } }));
    expect(clash).toContain(
        "error r2: 10.0.10.1 on interfaces.vlan_interface.mgmt is also on r1 interfaces.vlan_interface.mgmt. Give each interface a different address."
    );

    const anycast = findings(r1, withInterfaces(r2, "loopback", { loopback: { addresses: ["10.255.0.1/32"] } }));
    expect(anycast).toContain(
        "warning r2: 10.255.0.1 on interfaces.loopback.loopback is also on r1 interfaces.loopback.loopback. This is correct only for anycast."
    );
});

test("the two ends of a cable agree on prefix, MTU, and speed", () => {
    const [r1, r2] = routers();

    const changed = findings(
        r1,
        withInterfaces(r2, "ethernet", {
            "qsfp-1": { addresses: ["10.0.0.2/31"], mtu: 9000, speed: "40g", link: { device: "r1", port: "qsfp-1" } },
        })
    );

    expect(changed).toContain(
        "error r1: interfaces.ethernet.qsfp-1.link: interfaces.ethernet.qsfp-1 has 10.0.0.1/30, but r2 interfaces.ethernet.qsfp-1 has 10.0.0.2/31. Write addresses of the same prefix, with the same length, at the two ends."
    );
    expect(changed).toContain(
        "error r1: interfaces.ethernet.qsfp-1.link: interfaces.ethernet.qsfp-1 has MTU 1500, but r2 interfaces.ethernet.qsfp-1 has 9000. Write the same mtu at the two ends."
    );
    expect(changed.filter((line) => line.includes("speed"))).toEqual([]);

    const speeds = findings(
        withInterfaces(r1, "ethernet", { "qsfp-1": { ...port(r1, "qsfp-1"), speed: "100g" } }),
        withInterfaces(r2, "ethernet", { "qsfp-1": { ...port(r2, "qsfp-1"), speed: "40g" } })
    );
    expect(speeds).toContain(
        "error r1: interfaces.ethernet.qsfp-1.link: the speed is 100g, but r2 interfaces.ethernet.qsfp-1 has 40g. Write the same speed at the two ends."
    );
});

test("the two ends of a cable have the same carrier, or no carrier", () => {
    const [r1, r2] = routers();
    const through = (device: Device, carrier: string): Device => {
        const cable = port(device, "qsfp-1");
        return withInterfaces(device, "ethernet", {
            "qsfp-1": { ...cable, link: { device: cable.link!.device!, port: cable.link!.port!, through: carrier } },
        });
    };

    expect(findings(through(r1, "Carrier local loop"), through(r2, "Carrier local loop"))).toEqual([]);
    expect(findings(through(r1, "Carrier local loop"), r2)).toEqual([]);
});

test("the two ends of a cable have the same VLANs, and the check compares a LAG with the VLANs of the LAG", () => {
    const [r1, r2] = routers();
    const vlans = { mgmt: { id: 10 }, office: { id: 20 } };

    const trunks = findings(
        withInterfaces({ ...r1, switching: { vlans } }, "ethernet", {
            "sfp-1": { trunk_vlans: ["mgmt", "office"], link: { device: "r2", port: "sfp-1" } },
        }),
        r2
    );
    expect(trunks).toContain(
        "error r1: interfaces.ethernet.sfp-1.link: interfaces.ethernet.sfp-1 has VLANs 10, 20 tagged, but r2 interfaces.ethernet.sfp-1 has VLAN 10 tagged. Write the same VLANs at the two ends."
    );

    const bonded = (router: Device, other: string, carried: ("mgmt" | "office")[]): Device => {
        const ports = withInterfaces({ ...router, switching: { vlans } }, "ethernet", {
            "sfp-1": { in_lag: "bond", link: { device: other, port: "sfp-1" } },
            "sfp-2": { in_lag: "bond", link: { device: other, port: "sfp-2" } },
        });
        return withInterfaces(ports, "lag", { bond: { trunk_vlans: carried } satisfies Lag });
    };

    expect(findings(bonded(r1, "r2", ["mgmt"]), bonded(r2, "r1", ["mgmt"]))).toEqual([]);

    const lags = findings(bonded(r1, "r2", ["mgmt", "office"]), bonded(r2, "r1", ["mgmt"]));
    expect(lags).toContain(
        "error r1: interfaces.ethernet.sfp-1.link: interfaces.lag.bond has VLANs 10, 20 tagged, but r2 interfaces.lag.bond has VLAN 10 tagged. Write the same VLANs at the two ends."
    );

    const oneSided = findings(
        bonded(r1, "r2", ["mgmt"]),
        withInterfaces(r2, "ethernet", { "sfp-2": { trunk_vlans: ["mgmt"], link: { device: "r1", port: "sfp-2" } } })
    );
    expect(oneSided).toContain(
        "error r1: interfaces.ethernet.sfp-1.link: this port is in LAG bond, but r2 interfaces.ethernet.sfp-1 is not in a LAG. Put the two ports in a LAG, or remove in_lag."
    );
    expect(oneSided).toContain(
        "error r2: interfaces.ethernet.sfp-1.link: this port is not in a LAG, but r1 interfaces.ethernet.sfp-1 is in LAG bond. Put the two ports in a LAG, or remove in_lag."
    );
});

test("one address can be in two VRFs, on one device or on two, and two routers can have a VXLAN tunnel for each VNI", () => {
    const [r1, r2] = routers();

    const customers = (router: Device): Device =>
        withInterfaces({ ...router, routing: { ...router.routing, vrfs: { a: {}, b: {} } } }, "ethernet", {
            "sfp-2": { addresses: ["10.9.0.1/30"], vrf: "a" },
            "sfp-3": { addresses: ["10.9.0.1/30"], vrf: "b" },
        });

    expect(findings(customers(r1), r2)).toEqual([]);

    const sameVrf = findings(withInterfaces(customers(r1), "ethernet", { "sfp-3": { addresses: ["10.9.0.1/30"], vrf: "a" } }), r2);
    expect(sameVrf).toContain(
        "error r1: 10.9.0.1 is on interfaces.ethernet.sfp-2 and on interfaces.ethernet.sfp-3. Give each interface a different address."
    );

    const second = (router: Device, n: 1 | 2): Device =>
        withInterfaces(router, "vxlan", { "vxlan-b": { vni: 101, local_address: `10.255.0.${n}`, remote_address: `10.255.0.${3 - n}` } });

    expect(findings(second(r1, 1), second(r2, 2))).toEqual([]);
});

test("one VLAN with two names across a cable is a warning", () => {
    const [r1, r2] = routers();

    const renamed = withInterfaces(
        withInterfaces({ ...r2, switching: { vlans: { management: { id: 10 } } } }, "ethernet", {
            "sfp-1": { trunk_vlans: ["management"], link: { device: "r1", port: "sfp-1" } },
        }),
        "vlan_interface",
        { mgmt: { vlan: "management", addresses: ["10.0.10.2/24"], vrrp: [{ id: 1, address: "10.0.10.254" }] } }
    );

    expect(findings(r1, renamed)).toEqual([
        "warning r1: interfaces.ethernet.sfp-1.link: VLAN 10 is mgmt here, but management on r2. Give the VLAN one name on the two devices.",
        "warning r2: interfaces.ethernet.sfp-1.link: VLAN 10 is management here, but mgmt on r1. Give the VLAN one name on the two devices.",
    ]);
});

test("the check compares a translated VLAN with the ID that it has on the cable", () => {
    const [r1, r2] = routers();
    const link = { device: "r1", port: "sfp-1" };
    const far = withInterfaces({ ...r2, switching: { vlans: { mgmt: { id: 10 }, hall: { id: 30 } } } }, "ethernet", {
        "sfp-1": { trunk_vlans: ["hall"], link },
    });
    const onLinks = (...devices: Device[]) => findings(...devices).filter((finding) => finding.includes(".link:"));

    expect(onLinks(r1, far)).toContain(
        "error r1: interfaces.ethernet.sfp-1.link: interfaces.ethernet.sfp-1 has VLAN 10 tagged, but r2 interfaces.ethernet.sfp-1 has VLAN 30 tagged. Write the same VLANs at the two ends."
    );

    const translated = withInterfaces(r1, "ethernet", {
        "sfp-1": { trunk_vlans: ["mgmt"], vlan_translation: [{ from: 30, to: "mgmt" }], link: { device: "r2", port: "sfp-1" } },
    });
    expect(onLinks(translated, far)).toEqual([
        "warning r1: interfaces.ethernet.sfp-1.link: VLAN 30 is mgmt here, but hall on r2. Give the VLAN one name on the two devices.",
        "warning r2: interfaces.ethernet.sfp-1.link: VLAN 30 is hall here, but mgmt on r1. Give the VLAN one name on the two devices.",
    ]);
});

test("a BGP session to a different device needs a session back, with the same AS numbers and addresses", () => {
    const [r1, r2] = routers();

    const wrongAs = findings(
        {
            ...r1,
            routing: { bgp: { asn: 64500, neighbors: { r2: { address: "10.255.0.2", remote_as: 64501, local_address: "10.255.0.1" } } } },
        },
        r2
    );
    expect(wrongAs).toContain("error r1: routing.bgp.neighbors.r2: remote_as is 64501, but r2 is AS64500. Write remote_as: 64500.");

    const noBack = findings(r1, { ...r2, routing: undefined });
    expect(noBack).toContain(
        "error r1: routing.bgp.neighbors.r2: 10.255.0.2 is an address of r2, but r2 does not run BGP. Write routing.bgp there, or correct the address."
    );

    const wrongSource = findings(
        {
            ...r1,
            routing: { bgp: { asn: 64500, neighbors: { r2: { address: "10.255.0.2", remote_as: 64500, local_address: "10.0.0.1" } } } },
        },
        r2
    );
    expect(wrongSource).toContain(
        "error r1: routing.bgp.neighbors.r2: local_address is 10.0.0.1, but routing.bgp.neighbors.r1 on r2 has the address 10.255.0.1. Write the same address at the two ends."
    );
});

test("a session from an external AS uses the identifier of a confederation, and a session in the confederation uses the member AS", () => {
    const [r1, r2] = routers();
    const inAs = (router: Device, asn: number, remoteAs: number, others?: number[]): Device => {
        const [name, neighbor] = Object.entries(router.routing!.bgp!.neighbors!)[0]!;
        const confederation = others ? { confederation: { identifier: 64500, member_as: others } } : {};
        const neighbors = { [name]: { ...neighbor, remote_as: remoteAs, multihop: true } };
        return { ...router, routing: { bgp: { asn, ...confederation, neighbors } } };
    };
    const sessions = (...devices: Device[]) => findings(...devices).filter((finding) => finding.includes("routing.bgp.neighbors"));

    expect(sessions(inAs(r1, 65001, 65002, [65002]), inAs(r2, 65002, 65001, [65001]))).toEqual([]);
    expect(sessions(inAs(r1, 64496, 64500), inAs(r2, 65002, 64496, [65001]))).toEqual([]);
    expect(sessions(inAs(r1, 64496, 65002), inAs(r2, 65002, 64496, [65001]))).toEqual([
        "error r1: routing.bgp.neighbors.r2: remote_as is 65002, but r2 is AS64500. Write remote_as: 64500.",
    ]);
});

test("the check compares a session of one address family with the session back of the same family", () => {
    const dualStack = (n: 1 | 2): Device => {
        const [own, far] = [n, 3 - n];
        const router = withInterfaces(routers()[n - 1]!, "loopback", {
            loopback: { addresses: [`10.255.0.${own}/32`, `2001:db8::${own}/128`] },
        });

        return {
            ...router,
            routing: {
                bgp: {
                    asn: 64500,
                    neighbors: {
                        [`r${far}-v4`]: { address: `10.255.0.${far}`, remote_as: 64500, local_address: `10.255.0.${own}` },
                        [`r${far}-v6`]: { address: `2001:db8::${far}`, remote_as: 64500, local_address: `2001:db8::${own}` },
                    },
                },
            },
        };
    };

    expect(findings(dualStack(1), dualStack(2))).toEqual([]);

    const onlyV4 = dualStack(2);
    const neighbors = { r1: { address: "10.255.0.1", remote_as: 64500, local_address: "10.255.0.2" } } as const;
    expect(findings(dualStack(1), { ...onlyV4, routing: { bgp: { asn: 64500, neighbors } } })).toEqual([
        "error r1: routing.bgp.neighbors.r2-v6: r2 has no session to r1. Write a neighbor for it there.",
    ]);
});

test("on one segment, a VRRP ID has one address, and an address has one ID", () => {
    const [r1, r2] = routers();
    const mgmt = (vrrp: { id: number; address: IP }) =>
        withInterfaces(r2, "vlan_interface", { mgmt: { vlan: "mgmt", addresses: ["10.0.10.2/24"], vrrp: [vrrp] } });

    expect(findings(r1, mgmt({ id: 1, address: "10.0.10.253" }))).toContain(
        "error r1: VRRP 1 on interfaces.vlan_interface.mgmt has the address 10.0.10.254, but on r2 interfaces.vlan_interface.mgmt it has 10.0.10.253. Write the same address for one VRRP group."
    );
    expect(findings(r1, mgmt({ id: 2, address: "10.0.10.254" }))).toContain(
        "error r1: VRRP address 10.0.10.254 has the ID 1 on r1 interfaces.vlan_interface.mgmt, but the ID 2 on r2 interfaces.vlan_interface.mgmt. Write the same ID for one VRRP group."
    );
});

test("a tunnel to a different device needs a tunnel back, with the same VNI and port", () => {
    const [r1, r2] = routers();

    expect(findings(r1, { ...r2, interfaces: { ...r2.interfaces, gre: undefined } })).toContain(
        "error r1: interfaces.gre.gre: 10.255.0.2 is an address of r2, but r2 has no GRE tunnel from it to 10.255.0.1. Write the tunnel there, or correct the addresses here."
    );

    const otherVni = findings(
        r1,
        withInterfaces(r2, "vxlan", { vxlan: { vni: 200, port: 8472, local_address: "10.255.0.2", remote_address: "10.255.0.1" } })
    );
    expect(otherVni).toContain(
        "error r1: interfaces.vxlan.vxlan: the VNI is 100, but r2 interfaces.vxlan.vxlan has 200. Write the same vni at the two ends."
    );
    expect(otherVni).toContain(
        "error r1: interfaces.vxlan.vxlan: the UDP port is 4789, but r2 interfaces.vxlan.vxlan has 8472. Write the same port at the two ends."
    );
});

test("an IPsec tunnel to a different device needs a tunnel back with the same algorithms, but the lifetimes can be different", () => {
    const tunnel = (n: 1 | 2, ike: Ipsec["ike"]): Ipsec => ({
        local_address: `10.255.0.${n}`,
        remote_address: `10.255.0.${3 - n}`,
        pre_shared_key: { secret: "IPSEC_KEY" },
        ike,
        esp: { encryption: "aes-256-gcm", pfs_group: 19, lifetime: 3600 * n },
    });
    const ike: Ipsec["ike"] = {
        encryption: "aes-256-cbc",
        integrity: "hmac-sha2-256-128",
        prf: "hmac-sha2-256",
        dh_group: 14,
        lifetime: 86400,
    };
    const [r1, r2] = routers();
    const ipsec = (found: string[]) => found.filter((finding) => /^\w+ r\d: interfaces\.ipsec\.ipsec:/.test(finding));

    expect(
        ipsec(findings(withInterfaces(r1, "ipsec", { ipsec: tunnel(1, ike) }), withInterfaces(r2, "ipsec", { ipsec: tunnel(2, ike) })))
    ).toEqual([]);
    expect(ipsec(findings(withInterfaces(r1, "ipsec", { ipsec: tunnel(1, ike) }), r2))).toEqual([
        "error r1: interfaces.ipsec.ipsec: 10.255.0.2 is an address of r2, but r2 has no IPsec tunnel from it to 10.255.0.1. Write the tunnel there, or correct the addresses here.",
    ]);
    expect(
        ipsec(
            findings(
                withInterfaces(r1, "ipsec", { ipsec: tunnel(1, ike) }),
                withInterfaces(r2, "ipsec", { ipsec: tunnel(2, { ...ike, dh_group: 19 }) })
            )
        )
    ).toEqual([
        "error r1: interfaces.ipsec.ipsec: the algorithms are different from r2 interfaces.ipsec.ipsec. Write the same ike and esp at the two ends. Only the lifetimes can be different.",
        "error r2: interfaces.ipsec.ipsec: the algorithms are different from r1 interfaces.ipsec.ipsec. Write the same ike and esp at the two ends. Only the lifetimes can be different.",
    ]);
});

test("the two ends of an IPsec tunnel authenticate with the same method, and the CA at each end signed the certificate of the other end", () => {
    const signed = "examples/backbone/certificates/core-02.pem";
    const ca = "examples/backbone/certificates/as64500-ipsec-ca.pem";
    const other = "test/fixtures/v0/platforms--example-router.web.pem";
    const algorithms = {
        ike: { encryption: "aes-256-gcm", prf: "hmac-sha2-256", dh_group: 19, lifetime: 86400 },
        esp: { encryption: "aes-256-gcm", lifetime: 3600 },
    } as const;
    type Authentication = { pre_shared_key: { secret: string } } | { certificate: string; ca_certificate: string };
    const end = (n: 1 | 2, authentication: Authentication, trusted = ca): Device => {
        const [r1, r2] = routers();
        const tunnel: Ipsec = { local_address: `10.255.0.${n}`, remote_address: `10.255.0.${3 - n}`, ...algorithms, ...authentication };
        const device = withInterfaces(n === 1 ? r1 : r2, "ipsec", { ipsec: tunnel });
        const certificates = {
            own: { certificate_file: signed, private_key: { secret: "IPSEC_CERTIFICATE_KEY" } },
            ca: { certificate_file: trusted },
        };
        return { ...device, system: { ...device.system, certificates } };
    };
    const key = { pre_shared_key: { secret: "IPSEC_KEY" } };
    const certificate = { certificate: "own", ca_certificate: "ca" };
    const ipsec = (found: string[]) => found.filter((finding) => /^\w+ r\d: interfaces\.ipsec\.ipsec:/.test(finding));

    const root = Utils.root;
    Utils.root = join(import.meta.dir, "..", "..");
    try {
        expect(ipsec(findings(end(1, certificate), end(2, certificate)))).toEqual([]);
        expect(ipsec(findings(end(1, key), end(2, certificate)))).toEqual([
            "error r1: interfaces.ipsec.ipsec: this end uses pre_shared_key to authenticate, but r2 interfaces.ipsec.ipsec uses a certificate. Write the same authentication at the two ends.",
            "error r2: interfaces.ipsec.ipsec: this end uses a certificate to authenticate, but r1 interfaces.ipsec.ipsec uses pre_shared_key. Write the same authentication at the two ends.",
        ]);
        expect(ipsec(findings(end(1, certificate), end(2, certificate, other)))).toEqual([
            "error r2: interfaces.ipsec.ipsec: ca_certificate ca did not sign certificate own of r1. Write the CA that signed it.",
        ]);
        const unreadable = findings(end(1, certificate), end(2, certificate, "absent.pem"));
        expect(ipsec(unreadable)).toEqual([]);
        expect(unreadable.filter((finding) => finding.includes("system.certificates"))).toEqual([
            "error r2: system.certificates.ca: Circuit cannot read certificate_file absent.pem. Make sure that the path is correct and starts from the folder of the project.",
        ]);
    } finally {
        Utils.root = root;
    }
});

test("an OSPF virtual link to a different device needs a link back, across the same area", () => {
    const [r1, r2] = routers();
    const withOspf = (device: Device, n: 1 | 2, across?: "0.0.0.1" | "0.0.0.3"): Device => ({
        ...device,
        routing: {
            ...device.routing,
            router_id: `10.255.0.${n}`,
            ospf: {
                areas: {
                    "0.0.0.0": {
                        virtual_links: across ? [{ transit_area_id: across, router_id: `10.255.0.${3 - n}` }] : [],
                        interfaces: {},
                    },
                    "0.0.0.1": { interfaces: { "qsfp-1": {} } },
                    "0.0.0.3": { interfaces: { loopback: { passive: true } } },
                },
            },
        },
    });
    const virtualLinks = (found: string[]) => found.filter((finding) => finding.includes("virtual_links["));
    const noneBack = (from: 1 | 2, across: string) =>
        `error r${from}: routing.ospf.areas.0.0.0.0.virtual_links[0]: 10.255.0.${3 - from} is the router ID of r${3 - from}, but r${3 - from} has no virtual link through ${across} to 10.255.0.${from}. Write one there, or correct router_id and transit_area_id here.`;

    expect(virtualLinks(findings(withOspf(r1, 1, "0.0.0.1"), withOspf(r2, 2, "0.0.0.1")))).toEqual([]);
    expect(virtualLinks(findings(withOspf(r1, 1, "0.0.0.1"), withOspf(r2, 2)))).toEqual([noneBack(1, "0.0.0.1")]);
    expect(virtualLinks(findings(withOspf(r1, 1, "0.0.0.1"), withOspf(r2, 2, "0.0.0.3")))).toEqual([
        noneBack(1, "0.0.0.1"),
        noneBack(2, "0.0.0.3"),
    ]);
});
