import { expect, test } from "bun:test";
import type { Device } from "../../src/model";
import { Vrp } from "../../src/platforms/vrp/index";
import { Fixtures } from "../fixtures";

const vrp = new Vrp();
const options = { secrets: false, rollback: 10 };
const base = Fixtures.device("single-site--switch");
const sent = (desired: string, current: string) => vrp.plan(desired, current, options).steps.flatMap((step) => step.send);

test("a new VRF exits the views of its families, and thus the next block does not go into one of them", () => {
    const device: Device = { ...base, routing: { ...base.routing, vrfs: { ctest: {} } } };
    const lines = sent(vrp.render(device), vrp.render(base));
    const at = lines.indexOf("ip vpn-instance ctest");

    expect(lines.slice(at, at + 6)).toEqual(["ip vpn-instance ctest", "ipv4-family", "quit", "ipv6-family", "quit", "quit"]);
});

test("a VRF has the IPv4 and IPv6 families, and thus its interface, route, and DNS server can use IPv6, as a CE6855 printed them", () => {
    const device: Device = {
        ...base,
        switching: { ...base.switching, vlans: { ...base.switching?.vlans, ctest: { id: 3981 } } },
        interfaces: {
            ...base.interfaces,
            vlan_interface: {
                ...base.interfaces?.vlan_interface,
                ctest: { vlan: "ctest", vrf: "ctest", addresses: ["2001:db8:3981::1/64"] },
            },
        },
        routing: {
            ...base.routing,
            vrfs: { ctest: {} },
            static_routes: [{ prefix: "2001:db8:1::/48", blackhole: true, vrf: "ctest" }],
        },
        system: { ...base.system, dns: { servers: ["2001:db8::53"], vrf: "ctest" } },
    };
    const desired = vrp.render(device);
    const printed = [
        "ip vpn-instance ctest\n ipv4-family\n ipv6-family\n#\n",
        "interface Vlanif3981\n ip binding vpn-instance ctest\n ipv6 enable\n ipv6 address 2001:DB8:3981::1/64\n#\n",
        "ipv6 route-static vpn-instance ctest 2001:DB8:1:: 48 NULL0\n",
        "dns server ipv6 2001:DB8::53 vpn-instance ctest\n",
    ];

    for (const part of printed) expect(desired).toContain(part);
    expect(vrp.unsupported(device).filter((gap) => /vrf|dns/i.test(gap))).toEqual([]);
    expect(sent(desired, desired)).toEqual([]);
});

test("VRP rejects a DNS server, because a CloudEngine switch does not reply to DNS queries", () => {
    const device: Device = { ...base, services: { dns_server: true } };
    expect(vrp.unsupported(device)).toContain(
        "services.dns_server: A CloudEngine switch does not reply to DNS queries. Remove dns_server."
    );
});

test("VRP rejects a web interface, a guard for the API, and a certificate, and gives the cause", () => {
    const device: Device = { ...base, management: { ...base.management, http: {}, https: {}, api: {}, api_tls: {} } };
    expect(vrp.unsupported(device).filter((gap) => gap.startsWith("management."))).toEqual([
        "management.http: A CloudEngine has no web interface. Remove http.",
        "management.https: A CloudEngine has no web interface. Remove https.",
        "management.api: RESTCONF through HTTP has no ACL on V200R005, and management.allow cannot control access to it. Remove api.",
        "management.api_tls: V200R005 has no PKI. It loads a certificate only from a file on the flash of the switch, and Circuit does not copy the file there. Remove it.",
    ]);
});

test("VRP enables its resolver and gives each server, also in a VRF, as a CE6855 printed them", () => {
    const device: Device = { ...base, system: { ...base.system, dns: { servers: ["198.51.100.53", "2001:db8:3981::53"] } } };
    const desired = vrp.render(device);

    expect(desired).toContain("dns resolve\ndns server 198.51.100.53\ndns server ipv6 2001:DB8:3981::53\n");
    expect(sent(desired, desired)).toEqual([]);

    const changed: Device = { ...base, system: { ...base.system, dns: { servers: ["198.51.100.54"] } } };
    expect(sent(vrp.render(changed), desired)).toEqual([
        "undo dns server ipv6 2001:DB8:3981::53",
        "undo dns server 198.51.100.53",
        "dns server 198.51.100.54",
    ]);

    const inVrf: Device = {
        ...base,
        system: { ...base.system, dns: { servers: ["192.0.2.53", "2001:db8::53"], vrf: "ctest" } },
        routing: { ...base.routing, vrfs: { ctest: {} } },
    };
    expect(vrp.render(inVrf)).toContain("dns server 192.0.2.53 vpn-instance ctest\ndns server ipv6 2001:DB8::53 vpn-instance ctest\n");
});

test("VRP rejects a PPPoE server and remote access through IPsec", () => {
    const device = { ...base, services: { pppoe_server: {}, ipsec_remote_access: {} } } as Device;

    expect(vrp.unsupported(device).filter((gap) => gap.startsWith("services."))).toEqual([
        "services.pppoe_server: VRP has this function only on NE routers (BRAS), and Circuit has no platform for them. Remove pppoe_server.",
        "services.ipsec_remote_access: A CloudEngine switch does not encrypt the traffic that it forwards. Remove ipsec_remote_access.",
    ]);
});
