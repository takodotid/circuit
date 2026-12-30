import { expect, test } from "bun:test";
import type { Device } from "../../src/model";
import { Vrp } from "../../src/platforms/vrp/index";
import { Fixtures } from "../fixtures";

const vrp = new Vrp();
const options = { secrets: false, rollback: 10 };
const base = Fixtures.device("single-site--switch");

type Segment = NonNullable<NonNullable<Device["interfaces"]>["vxlan"]>[string];
type Session = NonNullable<NonNullable<NonNullable<Device["routing"]>["bgp"]>["neighbors"]>[string];

const segment: Segment = {
    description: "School segment",
    vni: 3973,
    local_address: "192.0.2.17",
    access_vlan: "school",
    evpn: { route_distinguisher: "192.0.2.17:3973", route_targets: { import: ["64500:3973"], export: ["64500:3973"] } },
};

const session: Session = { address: "192.0.2.18", remote_as: 64500, local_address: "192.0.2.17", address_families: ["l2vpn-evpn"] };

function evpn(vxlan: Segment = segment, neighbor: Session = session): Device {
    return {
        ...base,
        switching: { ...base.switching, vlans: { ...base.switching!.vlans, school: { id: 3973 }, vtep: { id: 3974 } } },
        interfaces: {
            ...base.interfaces,
            vlan_interface: { ...base.interfaces!.vlan_interface, vtep: { vlan: "vtep", addresses: ["192.0.2.17/28"] } },
            vxlan: { school: vxlan },
        },
        routing: { ...base.routing, router_id: "192.0.2.17", bgp: { asn: 64500, neighbors: { "vtep-b": neighbor } } },
    };
}

const PRINTED = `evpn-overlay enable
#
bridge-domain 3973
 description School segment
 l2 binding vlan 3973
 vxlan vni 3973
 evpn
  route-distinguisher 192.0.2.17:3973
  vpn-target 64500:3973 export-extcommunity
  vpn-target 64500:3973 import-extcommunity
#
interface Nve1
 source 192.0.2.17
 vni 3973 head-end peer-list protocol bgp
#
bgp 64500
 router-id 192.0.2.17
 peer 192.0.2.18 as-number 64500
 peer 192.0.2.18 connect-interface Vlanif3974 192.0.2.17
 #
 ipv4-family unicast
  undo peer 192.0.2.18 enable
 #
 l2vpn-family evpn
  policy vpn-target
  peer 192.0.2.18 enable
#
`;

const printed = (render: string) =>
    `${render
        .replace(/^evpn-overlay enable\n#\n/m, "")
        .replace(/^bridge-domain 3973\n[\s\S]*?^#\n/m, "")
        .replace(/^interface Nve1\n[\s\S]*?^#\n/m, "")
        .replace(/^bgp 64500\n[\s\S]*?^#\n(?! )/m, "")}${PRINTED}`;

test("VRP writes a segment as a bridge domain of its VLAN, and BGP finds the VTEPs of the NVE interface", () => {
    const desired = vrp.render(evpn());

    expect(desired).toContain("bridge-domain 3973\n description School segment\n l2 binding vlan 3973\n vxlan vni 3973\n evpn\n");
    expect(desired).not.toContain("route-policy");
    expect(vrp.plan(desired, printed(desired), options).steps).toEqual([]);
    expect(vrp.unsupported(evpn())).toEqual([]);
    expect(vrp.experimental(evpn())).toEqual(["interfaces.vxlan.school", "routing.bgp.neighbors.vtep-b.address_families l2vpn-evpn"]);
});

test("VRP changes the targets of a segment but does not remove the segment, and rejects a new route distinguisher in the same plan", () => {
    const current = printed(vrp.render(evpn()));
    const targets = {
        ...segment,
        evpn: { ...segment.evpn, route_targets: { import: ["64500:3973", "64500:3975"], export: ["64500:3974"] } },
    };

    expect(vrp.plan(vrp.render(evpn(targets as Segment)), current, options).steps.flatMap((step) => step.send)).toEqual([
        "bridge-domain 3973",
        "evpn",
        "undo vpn-target 64500:3973 export-extcommunity",
        "vpn-target 64500:3974 export-extcommunity",
        "vpn-target 64500:3975 import-extcommunity",
        "quit",
        "quit",
    ]);

    const moved = { ...segment, evpn: { ...segment.evpn, route_distinguisher: "192.0.2.17:3974" } } as Segment;
    expect(vrp.plan(vrp.render(evpn(moved)), current, options)).toEqual({
        steps: [],
        problems: [
            "The route distinguisher of bridge-domain 3973 changes, and the switch accepts a new one only after you remove the previous one. Remove the segment and apply. Then add the segment and apply again.",
        ],
    });
});

test("VRP rejects the settings that the switch cannot accept, or that are not tested on a switch", () => {
    const refused = evpn(
        { ...segment, vni: 16000001, port: 4790, mac: "02:00:00:00:00:01", local_address: "198.51.100.1" } as Segment,
        {
            ...session,
            route_reflector_client: true,
            max_prefixes: 1000,
        } as Session
    );
    const routed: Device = {
        ...refused,
        interfaces: { ...refused.interfaces, vlan_interface: { ...refused.interfaces!.vlan_interface, school: { vlan: "school" } } },
    };

    expect(vrp.unsupported(routed)).toEqual(
        expect.arrayContaining([
            "interfaces.vxlan.school.vni 16000001: The maximum on the switch is 16000000. Write a smaller number.",
            "interfaces.vxlan.school.port: Circuit cannot do this on VRP at this time. Remove port.",
            "interfaces.vxlan.school.mac: The switch sets the MAC address of the NVE interface. Remove mac.",
            "interfaces.vxlan.school.local_address 198.51.100.1: No VLAN interface or loopback of the device has this address. Write an address of one of them.",
            "interfaces.vlan_interface.school, on the VLAN of interfaces.vxlan.school: Circuit cannot route a VLAN of a bridge domain on VRP at this time. Remove the VLAN interface.",
            "routing.bgp.neighbors.vtep-b.route_reflector_client with l2vpn-evpn: Circuit cannot do this on VRP at this time. Remove one of the two.",
            "routing.bgp.neighbors.vtep-b.max_prefixes with l2vpn-evpn: Circuit cannot do this on VRP at this time. Remove one of the two.",
        ])
    );
});
