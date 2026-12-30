import { beforeAll, expect, test } from "bun:test";
import { CrossChecks } from "../../src/checks/cross";
import { DeviceChecks } from "../../src/checks/device";
import type { Device } from "../../src/model";
import type { Vpls } from "../../src/config/switching";
import { Fixtures } from "../fixtures";

let core: Record<string, Device>;

beforeAll(async () => {
    core = await Fixtures.example("mpls-core");
});

const errors = (device: Device) =>
    DeviceChecks.run(device)
        .filter((finding) => finding.level === "error")
        .map((finding) => finding.message);

type Written = { route_distinguisher?: string; route_targets?: Vpls["route_targets"]; site_id?: number; vpls_id?: string };

function withVpls(name: string, changed: Written, vlan = "museum"): Device {
    const device = core[name]!;
    const settings = device.switching!.vlans![vlan]!;
    const vpls = Object.fromEntries(
        Object.entries({ ...settings.vpls!, ...changed }).filter(([, value]) => value !== undefined)
    ) as unknown as Vpls;
    return { ...device, switching: { ...device.switching, vlans: { ...device.switching!.vlans, [vlan]: { ...settings, vpls } } } };
}

const across = (routers: Device[]) => CrossChecks.run(routers).map((finding) => `${finding.device}: ${finding.message}`);

test("the VPLS of a VLAN has a different route distinguisher, route targets, and a site ID of 2 bytes", () => {
    for (const name of ["pe-01", "pe-02", "pe-03"]) expect(errors(core[name]!)).toEqual([]);

    expect(errors(withVpls("pe-02", { route_distinguisher: "64500:101", route_targets: {}, site_id: 0 }))).toEqual([
        "switching.vlans.museum.vpls.route_distinguisher 64500:101 is also the route distinguisher of VRF bank. BGP uses this value to identify their routes. Give each a different value.",
        'switching.vlans.museum.vpls.route_targets has no target. Write one or more of import and export, such as { import: ["64500:300"], export: ["64500:300"] }.',
        "switching.vlans.museum.vpls.site_id 0 is not an integer from 1 to 65535. Write a number that no other PE of the VPLS has.",
    ]);
    expect(
        errors(withVpls("pe-02", { route_distinguisher: "64500", route_targets: { import: ["64500:303", "64500:303"] }, site_id: 65536 }))
    ).toEqual([
        "switching.vlans.museum.vpls.route_distinguisher 64500 has no number after a colon. Write an AS number or an IPv4 address, a colon, and a number, such as 64500:101.",
        "switching.vlans.museum.vpls.route_targets.import has 64500:303 two times. Remove one of them.",
        "switching.vlans.museum.vpls.site_id 65536 is not an integer from 1 to 65535. Write a number that no other PE of the VPLS has.",
    ]);
});

test("the VPLS of a VLAN has a site ID when BGP makes the pseudowires, or a VPLS ID when LDP makes them", () => {
    expect(errors(withVpls("pe-02", { site_id: undefined, vpls_id: "64500:303" }))).toEqual([]);
    expect(errors(withVpls("pe-02", { site_id: undefined }))).toEqual([
        "switching.vlans.museum.vpls has no site_id and no vpls_id. If BGP makes the pseudowires, write site_id, which is the number of this PE. If LDP makes them, write vpls_id, which is the ID of the VPLS.",
    ]);
    expect(errors(withVpls("pe-02", { vpls_id: "64500" }))).toEqual([
        "switching.vlans.museum.vpls has site_id and vpls_id. If BGP makes the pseudowires, keep site_id. If LDP makes them, keep vpls_id. Use the same key at each PE of the VPLS.",
        "switching.vlans.museum.vpls.vpls_id 64500 has no number after a colon. Write an AS number or an IPv4 address, a colon, and a number, such as 64500:101.",
    ]);
});

test("the VPLS of a VLAN needs MPLS, and a BGP neighbor with l2vpn-vpls from the LSR ID", () => {
    const pe03 = core["pe-03"]!;
    const withoutMpls: Device = { ...pe03, routing: { ...pe03.routing, mpls: undefined } };
    expect(errors(withoutMpls)).toEqual([
        "routing.bgp.neighbors.pe-01 has l2vpn-vpls, but the device has no routing.mpls. The core forwards VPN traffic by its label. Write routing.mpls.ldp.",
        "interfaces.pseudowire.pw-tv is set without routing.mpls, but LDP makes the pseudowire, and the core forwards its frames by label. Write routing.mpls.ldp.",
        "switching.vlans.library.vpls is set without routing.mpls, but the core forwards the frames of the VPLS by label. Write routing.mpls.ldp.",
    ]);

    const bgp = pe03.routing!.bgp!;
    const evpnOnly: Device = { ...pe03, routing: { ...pe03.routing, bgp: { ...bgp, neighbors: { "pe-02": bgp.neighbors!["pe-02"]! } } } };
    expect(errors(evpnOnly)).toEqual([
        "switching.vlans.library.vpls: BGP finds the other PEs of the VPLS, but no BGP neighbor has l2vpn-vpls. Write a neighbor in routing.bgp, with l2vpn-vpls in its address_families.",
    ]);

    const fromLink: Device = {
        ...pe03,
        routing: {
            ...pe03.routing,
            bgp: { ...bgp, neighbors: { ...bgp.neighbors, "pe-01": { ...bgp.neighbors!["pe-01"]!, local_address: "10.0.23.2" } } },
        },
    };
    expect(errors(fromLink)).toEqual([
        'routing.bgp.neighbors.pe-01 has l2vpn-vpls, but its local_address is 10.0.23.2. The far PE sends the VPN traffic to that address, and LDP has a label only for the LSR ID of this router. Write local_address: "10.255.0.3".',
    ]);
});

test("the PEs of one VPLS have different site IDs, or they all have the same VPLS ID", () => {
    expect(CrossChecks.run(Object.values(core)).filter((finding) => finding.level === "error")).toEqual([]);

    expect(across([withVpls("pe-01", { site_id: 2 }), core["pe-02"]!])).toEqual([
        "pe-01: switching.vlans.museum.vpls.site_id 2 is also the site_id of VLAN museum of pe-02, in the same VPLS,. Give each PE of the VPLS a different site_id.",
        "pe-02: switching.vlans.museum.vpls.site_id 2 is also the site_id of VLAN museum of pe-01, in the same VPLS,. Give each PE of the VPLS a different site_id.",
    ]);

    const apart = [withVpls("pe-01", { site_id: 2, route_targets: { import: ["64500:399"], export: ["64500:399"] } }), core["pe-02"]!];
    expect(across(apart).filter((finding) => finding.includes("vpls"))).toEqual([]);

    expect(across([withVpls("pe-01", { vpls_id: "64500:399" }, "library"), core["pe-03"]!])).toEqual([
        "pe-01: switching.vlans.library.vpls.vpls_id is 64500:399, but VLAN library of pe-03, in the same VPLS, has 64500:302. LDP cannot make a pseudowire between the two. Write the same vpls_id at each PE of the VPLS.",
        "pe-03: switching.vlans.library.vpls.vpls_id is 64500:302, but VLAN library of pe-01, in the same VPLS, has 64500:399. LDP cannot make a pseudowire between the two. Write the same vpls_id at each PE of the VPLS.",
    ]);
    expect(across([withVpls("pe-01", { vpls_id: undefined, site_id: 1 }, "library"), core["pe-03"]!])).toEqual([
        "pe-01: switching.vlans.library.vpls has site_id, but VLAN library of pe-03, in the same VPLS, has vpls_id. BGP and LDP cannot make a pseudowire between the two. Write the same key at each PE of the VPLS.",
        "pe-03: switching.vlans.library.vpls has vpls_id, but VLAN library of pe-01, in the same VPLS, has site_id. BGP and LDP cannot make a pseudowire between the two. Write the same key at each PE of the VPLS.",
    ]);
});
