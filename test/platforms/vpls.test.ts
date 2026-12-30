import { beforeAll, expect, test } from "bun:test";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const options = { secrets: false, rollback: 10 };
const routeros = Platforms.get("routeros");

let core: Record<string, Device>;

beforeAll(async () => {
    core = await Fixtures.example("mpls-core");
});

function withMuseum(vlan: NonNullable<NonNullable<Device["switching"]>["vlans"]>[string]): Device {
    const pe01 = core["pe-01"]!;
    return { ...pe01, switching: { ...pe01.switching, vlans: { ...pe01.switching!.vlans, museum: vlan } } };
}

test("RouterOS writes the VPLS of a VLAN as a BGP VPLS entry with the name of the VLAN, and its pseudowires share one split-horizon", () => {
    const desired = routeros.render(core["pe-01"]!);

    expect(desired).toContain(
        '/routing bgp vpls\nadd bridge=bridge bridge-horizon=2 bridge-pvid=303 export-route-targets=64500:303 import-route-targets=64500:303 name=museum rd=64500:303 site-id=1\nadd bridge=bridge bridge-horizon=2 bridge-pvid=302 cisco-id="10.255.0.1&64500:302" export-route-targets=64500:302 import-route-targets=64500:302 name=library rd=64500:302\n'
    );
    expect(desired).toContain(
        'add afi="l2vpn,l2vpn-cisco" as=64500 comment="pe-03, VPLS routes" input.filter=VPN instance=default local.address=10.255.0.1 local.role=ibgp name=pe-03 output.filter-chain=VPN remote.address=10.255.0.3/32 remote.as=64500\n'
    );
    expect(desired).toContain('add chain=VPN rule="if (afi l2vpn) { accept }"\nadd chain=VPN rule="if (afi l2vpn-cisco) { accept }"\n');

    const printed = desired
        .replace('afi="l2vpn,l2vpn-cisco,vpnv4"', "afi=l2vpn,l2vpn-cisco,vpnv4")
        .replace('afi="l2vpn,l2vpn-cisco"', "afi=l2vpn,l2vpn-cisco")
        .replace('cisco-id="10.255.0.1&64500:302"', "cisco-id=10.255.0.1&64500:302");
    expect(routeros.plan(desired, printed, options).steps).toEqual([]);
});

test("RouterOS changes the site ID, the route distinguisher, and the route targets of a VPLS without a new entry", () => {
    const desired = routeros.render(core["pe-01"]!);
    const museum = core["pe-01"]!.switching!.vlans!.museum!;
    const changed = routeros.render(
        withMuseum({
            ...museum,
            vpls: {
                route_distinguisher: "10.255.0.1:303",
                route_targets: { import: ["64500:303", "64500:399"], export: ["64500:303"] },
                site_id: 11,
            },
        })
    );

    expect(routeros.plan(changed, desired, options).steps.flatMap((step) => step.send)).toEqual([
        "/routing bgp vpls set [ find name=museum ] import-route-targets=64500:303,64500:399 rd=10.255.0.1:303 site-id=11",
    ]);
});

test("RouterOS accepts a VLAN interface with a BGP VPLS only at a maximum MTU of 1496, as it does with a pseudowire", () => {
    const pe01 = core["pe-01"]!;
    const routed: Device = {
        ...pe01,
        interfaces: { ...pe01.interfaces, vlan_interface: { "vlan-museum": { vlan: "museum", addresses: ["203.0.113.1/26"] } } },
    };
    expect(routeros.unsupported(routed)).toEqual([
        "interfaces.vlan_interface.vlan-museum.mtu 1500 (the default) with a pseudowire: When the pseudowire runs, RouterOS decreases the MTU to 1496, and accepts no larger MTU. Write mtu: 1496 or less.",
    ]);
});

test("RouterOS rejects a static pseudowire in a VLAN with a BGP VPLS, because all pseudowires there share one split-horizon", () => {
    const pe01 = core["pe-01"]!;
    const spoke: Device = {
        ...pe01,
        interfaces: {
            ...pe01.interfaces,
            pseudowire: { ...pe01.interfaces!.pseudowire, "pw-museum": { peer: "10.255.0.3", pw_id: 303, access_vlan: "museum" } },
        },
    };
    expect(routeros.unsupported(spoke)).toEqual([
        "interfaces.pseudowire.pw-museum in VLAN museum: BGP finds the PEs of the VPLS in this VLAN. Its pseudowires and this one are in one split-horizon group, thus no frame goes between them. Put this pseudowire in a different VLAN, or remove vpls from the VLAN.",
    ]);
});

test("Junos, FortiOS, VRP, and Raisecom ROS reject a BGP VPLS, and each error gives the cause", () => {
    const reasons: Record<string, string> = {
        junos: ": Circuit does not build a VPLS with BGP on Junos at this time. MPLS was not tested on a Junos router.",
        fortios: ", a VPLS: FortiOS has no MPLS. Remove it.",
        vrp: ", a VPLS: V200R005 on a CE6855 has none. `display vsi` is not a command, and `l2 binding vsi` is not a command on a VLAN interface. Remove it.",
        "raisecom-ros": ": Circuit does not build a VPLS with BGP on Raisecom ROS at this time. Remove it.",
    };
    const museum = core["pe-01"]!.switching!.vlans!.museum!;

    for (const [platform, reason] of Object.entries(reasons)) {
        const device = Fixtures.device(Fixtures.ofPlatform(platform)[0]!);
        const bgp = device.routing?.bgp ?? {};
        const withVpls: Device = {
            ...device,
            switching: { ...device.switching, vlans: { ...device.switching?.vlans, museum } },
            routing: {
                ...device.routing,
                bgp: { ...bgp, neighbor_groups: { ...bgp.neighbor_groups, pe: { address_families: ["l2vpn-vpls"] } } },
            },
        };
        const refused = Platforms.get(platform).unsupported(withVpls);
        for (const where of ["switching.vlans.museum.vpls", "routing.bgp.neighbor_groups.pe.address_families l2vpn-vpls"])
            expect(refused).toContain(`${where}${reason}`);
    }
});
