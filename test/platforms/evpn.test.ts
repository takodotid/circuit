import { beforeAll, expect, test } from "bun:test";
import type { Device, EvpnVxlan, Neighbor } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const options = { secrets: false, rollback: 10 };
const routeros = Platforms.get("routeros");

let pe03: Device;

beforeAll(async () => {
    pe03 = (await Fixtures.example("mpls-core"))["pe-03"]!;
});

const school = (): EvpnVxlan => pe03.interfaces!.vxlan!["vxlan-school"] as EvpnVxlan;

const withSegments = (vxlan: Record<string, EvpnVxlan>): Device => ({ ...pe03, interfaces: { ...pe03.interfaces, vxlan } });

function withSession(settings: Partial<Neighbor>): Device {
    const bgp = pe03.routing!.bgp!;
    return { ...pe03, routing: { ...pe03.routing, bgp: { ...bgp, neighbors: { "pe-02": { ...bgp.neighbors!["pe-02"]!, ...settings } } } } };
}

const sent = (desired: string, current: string) => routeros.plan(desired, current, options).steps.flatMap((step) => step.send);

test("RouterOS writes a segment as a VXLAN interface on the bridge, untagged in its VLAN, and as an EVPN entry for its VNI", () => {
    expect(routeros.unsupported(pe03)).toEqual([]);
    const desired = routeros.render(pe03);

    expect(desired).toContain(
        '/interface vxlan\nadd bridge=bridge bridge-pvid=301 comment="School, to campus 2 at pe-02" learning=no local-address=10.255.0.3 name=vxlan-school vni=10301\n'
    );
    expect(desired).toContain(
        "/routing bgp evpn\nadd export.route-targets=64500:10301 import.route-targets=64500:10301 instance=default name=vxlan-school rd=10.255.0.3:301 vni=10301\n"
    );
    expect(desired).toContain(
        'add afi=evpn as=64500 comment="pe-02, EVPN routes" instance=default local.address=10.255.0.3 local.role=ibgp name=pe-02 remote.address=10.255.0.2/32 remote.as=64500\n'
    );
    expect(desired).not.toContain("/interface vxlan vteps");
    expect(desired).not.toContain("interface=vxlan-school");

    const printed = desired
        .replace("local-address=10.255.0.3 name=vxlan-school", "local-address=10.255.0.3 mac-address=5E:2A:C1:0C:89:1D name=vxlan-school")
        .replace(
            "local.role=ibgp name=pe-02 remote.address=10.255.0.2/32 remote.as=64500",
            ".role=ibgp name=pe-02 remote.address=10.255.0.2/32 .as=64500"
        );
    expect(routeros.plan(desired, printed, options).steps).toEqual([]);
});

test("a device with only an EVPN segment also gets the bridge", () => {
    const { ethernet, ...interfaces } = pe03.interfaces!;
    const routed = Object.fromEntries(Object.entries(ethernet!).filter(([, port]) => !port?.access_vlan));
    const desired = routeros.render({ ...pe03, interfaces: { ...interfaces, ethernet: routed } });

    expect(desired).toContain("/interface bridge\nadd name=bridge protocol-mode=none vlan-filtering=yes\n");
});

test("RouterOS removes the EVPN entry before its VXLAN interface, and replaces the entry to change it, because a set command stops it permanently", () => {
    const desired = routeros.render(pe03);
    const { vxlan: _vxlan, ...interfaces } = pe03.interfaces!;
    const without = routeros.render({ ...pe03, interfaces });

    const removing = sent(without, desired);
    const entry = removing.findIndex((line) => line.startsWith("/routing bgp evpn remove"));
    const vxlan = removing.findIndex((line) => line.startsWith("/interface vxlan remove"));
    expect(entry).toBeGreaterThan(-1);
    expect(vxlan).toBeGreaterThan(entry);

    const newTargets = withSegments({
        "vxlan-school": { ...school(), evpn: { ...school().evpn, route_targets: { import: ["64500:10302"], export: ["64500:10302"] } } },
    });
    expect(sent(routeros.render(newTargets), desired)).toEqual([
        "/routing bgp evpn remove [ find name=vxlan-school ]",
        "/routing bgp evpn add export.route-targets=64500:10302 import.route-targets=64500:10302 instance=default name=vxlan-school rd=10.255.0.3:301 vni=10301",
    ]);
});

test("RouterOS rejects two segments with one route target, a session with EVPN routes and other routes, and a limit on EVPN routes", () => {
    const vlans = { ...pe03.switching!.vlans, guests: { id: 302 } };
    const twoSegments: Device = {
        ...withSegments({
            "vxlan-school": school(),
            "vxlan-guests": {
                ...school(),
                vni: 10302,
                access_vlan: "guests",
                evpn: { route_distinguisher: "10.255.0.3:302", route_targets: { import: ["64500:10301"], export: ["64500:10302"] } },
            },
        }),
        switching: { vlans },
    };
    expect(routeros.unsupported(twoSegments)).toEqual([
        "interfaces.vxlan.vxlan-guests.evpn.route_targets 64500:10301: The target is also in interfaces.vxlan.vxlan-school. RouterOS 7.24 identifies the EVPN routes of each segment only by their route targets. Give each segment different targets.",
    ]);

    expect(routeros.unsupported(withSession({ address_families: ["ipv4", "l2vpn-evpn"] }))).toEqual([
        "routing.bgp.neighbors.pe-02.address_families l2vpn-evpn with ipv4: Circuit does not build this for RouterOS. Write a different neighbor for l2vpn-evpn.",
    ]);
    expect(routeros.unsupported(withSession({ max_prefixes: 1000 }))).toEqual([
        "routing.bgp.neighbors.pe-02.max_prefixes with EVPN routes: The limit of RouterOS counts only ipv4 and ipv6 routes. Remove max_prefixes.",
    ]);
    expect(routeros.unsupported(withSegments({ "vxlan-school": { ...school(), local_address: "2001:db8:255::3" } }))).toEqual([
        "interfaces.vxlan.vxlan-school.local_address 2001:db8:255::3: An IPv6 VTEP in EVPN was not tested on RouterOS. Write an IPv4 address.",
    ]);
});

test("FortiOS rejects EVPN and gives the cause, and Raisecom ROS rejects VXLAN and a BGP without its AS", () => {
    const reasons: Record<string, string> = {
        fortios: "EVPN: FortiOS 6.2 has no EVPN. FortiOS 7.4 adds EVPN with VXLAN. Remove it.",
    };

    for (const platform of [...Object.keys(reasons), "raisecom-ros"]) {
        const device = Fixtures.device(Fixtures.ofPlatform(platform)[0]!);
        const bgp = device.routing?.bgp ?? {};
        const withEvpn: Device = {
            ...device,
            interfaces: { ...device.interfaces, vxlan: { "vxlan-school": school() } },
            routing: {
                ...device.routing,
                bgp: { ...bgp, neighbor_groups: { ...bgp.neighbor_groups, vteps: { address_families: ["l2vpn-evpn"] } } },
            },
        };
        const refused = Platforms.get(platform).unsupported(withEvpn);
        const reason = reasons[platform];
        if (!reason) {
            expect(refused).toContain("interfaces.vxlan.vxlan-school");
            expect(refused).toContain("routing.bgp.asn: The AS number of the device is missing. Write it in this file or in circuit.ts.");
            continue;
        }
        for (const where of ["interfaces.vxlan.vxlan-school", "routing.bgp.neighbor_groups.vteps.address_families l2vpn-evpn"])
            expect(refused).toContain(`${where}, ${reason}`);
    }
});
