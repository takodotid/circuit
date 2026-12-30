import { beforeAll, expect, test } from "bun:test";
import { DeviceChecks } from "../../src/checks/device";
import type { VrfRouteTargets } from "../../src/config/routing";
import type { Device, Neighbor, NeighborSettings } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const options = { secrets: false, rollback: 10 };
const routeros = Platforms.get("routeros");

let pe01: Device;

beforeAll(async () => {
    pe01 = (await Fixtures.example("mpls-core"))["pe-01"]!;
});

function withSession(settings: Partial<Neighbor>): Device {
    const bgp = pe01.routing!.bgp!;
    const neighbor = { ...bgp.neighbors!["pe-02"]!, ...settings };
    return { ...pe01, routing: { ...pe01.routing, bgp: { ...bgp, neighbors: { "pe-02": neighbor } } } };
}

const errors = (device: Device) =>
    DeviceChecks.run(device)
        .filter((finding) => finding.level === "error")
        .map((finding) => finding.message);

test("the example has no errors, and RouterOS renders the VPN entry of the VRF and a session that accepts only VPN routes", () => {
    expect(errors(pe01)).toEqual([]);
    expect(routeros.unsupported(pe01)).toEqual([]);

    const desired = routeros.render(pe01);
    expect(desired).toContain(
        '/routing bgp vpn\nadd export.filter-chain=bank-offices-VRF export.redistribute="connected,static,ospf,bgp" export.route-targets=64500:101 import.filter-chain=bank-offices-FROM-VPN import.route-targets=64500:101 instance=default label-allocation-policy=per-prefix name=bank route-distinguisher=64500:101 vrf=bank\n'
    );
    expect(desired).toContain(
        'add chain=bank-offices-VRF rule="if (afi ipv4) { jump bank-offices-V4 }"\nadd chain=bank-offices-VRF rule="if (afi ipv6) { jump bank-offices-V6 }"\nadd chain=bank-offices-VRF rule=reject\n'
    );
    expect(desired).toContain(
        'add chain=bank-offices-FROM-VPN rule="if (afi vpnv4) { jump bank-offices-V4 }"\nadd chain=bank-offices-FROM-VPN rule="if (afi vpnv6) { jump bank-offices-V6 }"\nadd chain=bank-offices-FROM-VPN rule=reject\n'
    );
    expect(desired).toContain(
        'add chain=bank-offices-V4 rule="if (dst in bank-offices) { accept }"\nadd chain=bank-offices-V4 rule=reject\n'
    );
    expect(desired).toContain(
        'add afi="l2vpn,l2vpn-cisco,vpnv4" as=64500 comment="pe-02, VPN routes" input.filter=VPN instance=default local.address=10.255.0.1 local.role=ibgp name=pe-02 output.filter-chain=VPN remote.address=10.255.0.2/32 remote.as=64500'
    );
    expect(desired).toContain(
        'add afi=vpnv6 as=64500 comment="pe-02, IPv6 VPN routes" input.filter=VPN instance=default local.address=2001:db8:100:ffff::1 local.role=ibgp name=pe-02-v6 output.filter-chain=VPN remote.address=2001:db8:100:ffff::2/128 remote.as=64500'
    );
    expect(desired).toContain(
        'add chain=VPN rule="if (afi vpnv4) { accept }"\nadd chain=VPN rule="if (afi vpnv6) { accept }"\nadd chain=VPN rule="if (afi l2vpn) { accept }"\nadd chain=VPN rule="if (afi l2vpn-cisco) { accept }"\nadd chain=VPN rule=reject\n'
    );
    expect(desired).not.toContain("REJECT-ALL");

    const printed = desired
        .replace(
            "local.role=ibgp name=pe-02 output.filter-chain=VPN remote.address=10.255.0.2/32 remote.as=64500",
            ".role=ibgp name=pe-02 output.filter-chain=VPN remote.address=10.255.0.2/32 .as=64500"
        )
        .replace(
            'export.filter-chain=bank-offices-VRF export.redistribute="connected,static,ospf,bgp" export.route-targets=64500:101 import.filter-chain=bank-offices-FROM-VPN import.route-targets=64500:101',
            "export.filter-chain=bank-offices-VRF .redistribute=connected,static,ospf,bgp .route-targets=64500:101 import.filter-chain=bank-offices-FROM-VPN .route-targets=64500:101"
        );
    expect(routeros.plan(desired, printed, options).steps).toEqual([]);
});

test("RouterOS removes the policy of a VRF from its VPN entry with unset, because the router prints an empty chain as a value", () => {
    const desired = routeros.render(pe01);
    const bank = pe01.routing!.vrfs!.bank!;
    const without: Device = {
        ...pe01,
        routing: { ...pe01.routing, vrfs: { bank: { ...bank, import_policy: undefined, export_policy: undefined } } },
    };

    expect(routeros.plan(routeros.render(without), desired, options).steps.flatMap((step) => step.send)).toEqual(
        expect.arrayContaining([
            "/routing bgp vpn unset [ find name=bank ] export.filter-chain",
            "/routing bgp vpn unset [ find name=bank ] import.filter-chain",
        ])
    );
});

test("RouterOS sends the ipv4 routes of a session to the chain of its policy after the session accepts its VPN routes", () => {
    const device = withSession({ address_families: ["ipv4", "vpnv4"], import_policy: undefined, export_policy: undefined });
    const desired = routeros.render(device);

    expect(desired).toContain('afi="ip,vpnv4"');
    expect(desired).toContain("input.filter=REJECT-ALL-V4-VPN");
    expect(desired).toContain("output.filter-chain=REJECT-ALL-V4-VPN");
    expect(desired).toContain(
        'add chain=REJECT-ALL-V4-VPN rule="if (afi vpnv4) { accept }"\nadd chain=REJECT-ALL-V4-VPN rule="jump REJECT-ALL-V4"\n'
    );
    expect(desired).toContain("add chain=REJECT-ALL-V4 rule=reject");
});

test("RouterOS removes a route target from a VPN entry with unset, because the router does not print an empty list", () => {
    const desired = routeros.render(pe01);
    const vrfs = pe01.routing!.vrfs!;
    const importOnly: Device = {
        ...pe01,
        routing: { ...pe01.routing, vrfs: { ...vrfs, bank: { ...vrfs.bank, route_targets: { import: ["64500:101"] } } } },
    };
    const steps = routeros.plan(routeros.render(importOnly), desired, options).steps.flatMap((step) => step.send);

    expect(steps).toEqual([
        "/routing bgp vpn unset [ find name=bank ] export.redistribute",
        "/routing bgp vpn unset [ find name=bank ] export.route-targets",
    ]);
});

test("the policies of a VRF select from its VPN routes, thus each policy needs the route targets of its direction", () => {
    const bank = pe01.routing!.vrfs!.bank!;
    const withTargets = (route_targets: VrfRouteTargets): Device => ({
        ...pe01,
        routing: { ...pe01.routing, vrfs: { bank: { ...bank, route_targets } } },
    });

    expect(errors(withTargets({ export: ["64500:101"] }))).toEqual([
        "routing.vrfs.bank.import_policy bank-offices selects the VPN routes that the VRF imports, but the VRF has no import targets. Write route_targets.import, or remove import_policy.",
    ]);
    expect(errors(withTargets({ import: ["64500:101"] }))).toEqual([
        "routing.vrfs.bank.export_policy bank-offices selects the routes that the VRF exports, but the VRF has no export targets. Write route_targets.export, or remove export_policy.",
    ]);
});

test("RouterOS rejects a VPN family on a session with the incorrect address family, a limit on VPN routes, and VRF imports next to an L3VPN", () => {
    expect(
        routeros.unsupported(
            withSession({ address: "2001:db8:100:ffff::2", local_address: "2001:db8:100:ffff::1", address_families: ["vpnv4", "vpnv6"] })
        )
    ).toEqual([
        "routing.bgp.neighbors.pe-02.address_families vpnv4: The session goes to an IPv6 address, and this was not tested on RouterOS. Use a session between the LSR IDs of the PEs for vpnv4.",
    ]);
    expect(routeros.unsupported(withSession({ address_families: ["vpnv4", "vpnv6"] }))).toEqual([
        "routing.bgp.neighbors.pe-02.address_families vpnv6: The session goes to an IPv4 address. RouterOS 7.24 cannot use the IPv6 VPN routes from it, because it does not resolve their IPv4-mapped next hop (RFC 4659). Use a session between the IPv6 transport addresses of the PEs for vpnv6.",
    ]);
    expect(routeros.unsupported(withSession({ max_prefixes: 1000 }))).toEqual([
        "routing.bgp.neighbors.pe-02.max_prefixes with VPN routes: The limit of RouterOS counts only ipv4 and ipv6 routes. Remove max_prefixes.",
    ]);

    const leaking: Device = {
        ...pe01,
        routing: {
            ...pe01.routing,
            vrfs: { ...pe01.routing!.vrfs, guest: {} },
            vrf_imports: [{ from: "bank", to: "guest", policy: "all" }],
            policies: { all: [{ then: "accept" }] },
        },
    };
    expect(routeros.unsupported(leaking)).toContain(
        "routing.vrf_imports with an L3VPN: RouterOS uses route targets to send routes between VRFs, and its VPN sessions also send those targets to the other PEs. Circuit does not build this. Remove vrf_imports."
    );
});

test("Junos, FortiOS, VRP, and Raisecom ROS reject an L3VPN, and each error gives the cause", () => {
    const reasons: Record<string, string> = {
        junos: ": Circuit does not build L3VPN on Junos at this time. MPLS was not tested on a Junos router.",
        fortios: ", L3VPN: FortiOS has no MPLS. Remove it.",
        vrp: ", L3VPN: In the guide of Huawei, a CloudEngine switch cannot be a PE on an MPLS network. V200R005 resets each session that starts to transmit vpnv4. Thus L3VPN is not tested on a switch. Remove it.",
        "raisecom-ros": ": Circuit does not build L3VPN on Raisecom ROS at this time. Remove it.",
    };
    const vpn: NeighborSettings = { address_families: ["vpnv4"] };

    for (const [platform, reason] of Object.entries(reasons)) {
        const device = Fixtures.device(Fixtures.ofPlatform(platform)[0]!);
        const bgp = device.routing?.bgp ?? {};
        const withVpn: Device = {
            ...device,
            routing: {
                ...device.routing,
                vrfs: { bank: { route_distinguisher: "64500:101", route_targets: { import: ["64500:101"] } } },
                bgp: { ...bgp, neighbor_groups: { ...bgp.neighbor_groups, pe: vpn } },
            },
        };
        const refused = Platforms.get(platform).unsupported(withVpn);
        for (const where of [
            "routing.vrfs.bank.route_distinguisher",
            "routing.vrfs.bank.route_targets",
            "routing.bgp.neighbor_groups.pe.address_families vpnv4",
        ])
            expect(refused).toContain(`${where}${reason}`);
    }
});
