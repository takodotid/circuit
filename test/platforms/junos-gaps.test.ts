import { expect, test } from "bun:test";
import type { Device, EvpnVxlan, Port } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const platform = Platforms.get("junos");
const aggregationSwitch = Fixtures.device("platforms--example-aggregation-switch");

const MANAGEMENT_PORT = "mgmt-0";
const SWITCHED_PORT = "sfp-0";
const SPARE_PORT = "sfp-1";
const SECURITY_KEY = "sk-ssh-ed25519@openssh.com AAAAGnNrLXNzaC1lZDI1NTE5QG9wZW5zc2guY29t netops@example";

const OPERATOR = { role: "operator", password: { secret: "OPERATOR_PASSWORD" } } as const;

const segment = (access_vlan: string): EvpnVxlan => ({
    vni: 10020,
    local_address: "203.0.113.65",
    access_vlan,
    evpn: { route_distinguisher: "203.0.113.65:20", route_targets: { import: ["64500:10020"], export: ["64500:10020"] } },
});

function refused(edit: (device: Device) => void): string[] {
    const device = structuredClone(aggregationSwitch);
    edit(device);
    const before = new Set(platform.unsupported(aggregationSwitch));
    return platform
        .unsupported(device)
        .filter((message) => !before.has(message))
        .map((message) => message.split(": ")[0]!);
}

const port = (name: string, settings: Port) => (device: Device) => {
    device.interfaces!.ethernet![name] = settings;
};

const GAPS: Readonly<Record<string, readonly [edit: (device: Device) => void, keys: readonly string[]]>> = {
    "a device without the user root": [(device) => delete device.system!.users!.root, ["system.users"]],
    "a user root without the role admin": [(device) => (device.system!.users!.root!.role = "operator"), ["system.users.root.role"]],
    "a connection with the user root": [(device) => (device.connection.user = "root"), ["connection.user root"]],
    "a user with the name of a system account": [(device) => (device.system!.users!.daemon = OPERATOR), ["system.users.daemon"]],
    "a user remote together with AAA": [
        (device) => {
            device.system!.users!.remote = OPERATOR;
            device.system!.aaa = { tacacs: [{ address: "192.0.2.10", secret_key: { secret: "TACACS_KEY" } }], remote_role: "operator" };
        },
        ["system.users.remote"],
    ],
    "an SSH key of a type that Junos does not have": [
        (device) => (device.system!.users!.netops!.ssh_keys = [SECURITY_KEY]),
        ["system.users.netops.ssh_keys"],
    ],
    "a limit for the SSH login": [(device) => (device.management!.ssh = { auth_retries: 3 }), ["management.ssh"]],
    "a VRF for SSH": [(device) => (device.management!.ssh = { vrf: "guests" }), ["management.ssh.vrf"]],
    "a VRF for the resolver": [(device) => (device.system!.dns!.vrf = "guests"), ["system.dns.vrf"]],
    "a VRF for SNMP": [(device) => (device.monitoring!.snmp!.vrf = "guests"), ["monitoring.snmp.vrf"]],
    "two trap ports for one community": [
        (device) => {
            const community = { secret: "EXAMPLE_SNMP_COMMUNITY" };
            device.monitoring!.snmp!.traps = [
                { address: "192.0.2.97", community },
                { address: "192.0.2.98", community, port: 1162 },
            ];
        },
        ["monitoring.snmp.traps[1].port"],
    ],
    "a time server with a name and no NTP service": [
        (device) => (device.system!.ntp!.servers = ["time.example.com"]),
        ["system.ntp.servers"],
    ],
    "a VLAN and an MTU on the management port": [
        port(MANAGEMENT_PORT, { access_vlan: "servers", mtu: 9000 }),
        [`interfaces.ethernet.${MANAGEMENT_PORT}.access_vlan`, `interfaces.ethernet.${MANAGEMENT_PORT}.mtu`],
    ],
    "a speed of 10g on a 10G port": [
        port(SPARE_PORT, { access_vlan: "servers", speed: "10g" }),
        [`interfaces.ethernet.${SPARE_PORT}.speed 10g`],
    ],
    "an ACL that matches a VLAN on a port": [
        (device) => (device.switching!.acls!["host-in"]![0]!.if!.vlan = "servers"),
        ["switching.acls.host-in"],
    ],
    "a list of sources in one ACL rule": [
        (device) => (device.switching!.acls!["host-in"]![0]!.if!.src = ["192.0.2.0/24", "198.51.100.0/24"]),
        ["switching.acls.host-in[0].if.src"],
    ],
    "a second loopback in one table": [
        (device) => (device.interfaces!.loopback!.second = { addresses: ["203.0.113.66/32"] }),
        ["interfaces.loopback.second"],
    ],
    "an MTU of a VLAN interface that is larger than the MTU of its ports": [
        (device) => (device.interfaces!.vlan_interface!.management!.mtu = 9100),
        ["interfaces.vlan_interface.management.mtu 9100"],
    ],
    "a VRRP address that is in no network of the interface": [
        (device) => (device.interfaces!.vlan_interface!.management!.vrrp![0]!.address = "198.51.100.254"),
        ["interfaces.vlan_interface.management.vrrp 1"],
    ],
    "an IPv6 address for a VRRP group": [
        (device) => (device.interfaces!.vlan_interface!.management!.vrrp![0]!.address = "2001:db8::254"),
        ["interfaces.vlan_interface.management.vrrp 1"],
    ],
    "two storm limits that are different": [
        port(SPARE_PORT, { access_vlan: "servers", storm_control: { broadcast: { percent: 1 }, multicast: { percent: 2 } } }),
        [`interfaces.ethernet.${SPARE_PORT}.storm_control`],
    ],
    "a storm limit in packets": [
        port(SPARE_PORT, { access_vlan: "servers", storm_control: { broadcast: { pps: 100 } } }),
        [`interfaces.ethernet.${SPARE_PORT}.storm_control`],
    ],
    "spanning tree on a port of a device without spanning tree": [
        (device) => {
            delete device.switching!.stp;
            for (const settings of [...Object.values(device.interfaces!.ethernet!), ...Object.values(device.interfaces!.lag!)])
                delete settings!.stp;
            device.interfaces!.ethernet![SPARE_PORT] = { access_vlan: "servers", stp: { edge: true } };
        },
        [`interfaces.ethernet.${SPARE_PORT}.stp`],
    ],
    "two LAGs with one number": [
        (device) => {
            device.interfaces!.lag!.uplink!.id = 1;
            device.interfaces!.lag!.second = { id: 1, access_vlan: "servers" };
        },
        ["interfaces.lag"],
    ],
    "a priority of spanning tree that is not in steps of 4096": [
        (device) => (device.switching!.stp!.priority = 5000),
        ["switching.stp.priority"],
    ],
    "a blackhole and a next hop for one prefix": [
        (device) =>
            (device.routing!.static_routes = [...device.routing!.static_routes!, { prefix: "203.0.113.64/26", next_hop: "192.0.2.1" }]),
        ["routing.static_routes 203.0.113.64/26"],
    ],
    "sFlow without a rate": [(device) => delete device.monitoring!.flow_export!.sampling, ["monitoring.flow_export.sampling"]],
    "IPFIX with its timers": [
        (device) => Object.assign(device.monitoring!.flow_export!, { protocol: "ipfix", active_timeout: 60 }),
        ["monitoring.flow_export.protocol ipfix", "monitoring.flow_export.active_timeout"],
    ],
    "sFlow on the management port": [
        (device) => (device.monitoring!.flow_export!.interfaces = [MANAGEMENT_PORT]),
        [`monitoring.flow_export.interfaces ${MANAGEMENT_PORT}`],
    ],
    "a loose uRPF": [
        port(SPARE_PORT, { addresses: ["198.51.100.65/30"], urpf: { ipv4: "loose" } }),
        [`interfaces.ethernet.${SPARE_PORT}.urpf.ipv4 loose`],
    ],
    "a DHCP server and a relay on one interface": [
        (device) => (device.services!.dhcp_relay!.management = { interface: "management", servers: ["198.51.100.66"] }),
        ["services.dhcp_server.management.interface"],
    ],
    "a relay address that is not in the DHCP network": [
        (device) => (device.services!.dhcp_server!.management!.relay = "198.51.100.1"),
        ["services.dhcp_server.management.relay 198.51.100.1"],
    ],
    "a DHCP relay to an IPv6 server": [
        (device) => (device.services!.dhcp_relay!.guests!.servers = ["2001:db8::53"]),
        ["services.dhcp_relay.guests.servers"],
    ],
    "a DHCPv6 server in a VRF": [
        (device) => {
            device.routing!.vrfs = { ...device.routing!.vrfs, lab: {} };
            device.interfaces!.ethernet![SPARE_PORT] = { addresses: ["2001:db8:20::1/64"], vrf: "lab" };
            device.services!.dhcpv6_server = { lab: { interface: SPARE_PORT, pool: ["2001:db8:20::1000", "2001:db8:20::1fff"] } };
        },
        ["services.dhcpv6_server.lab.interface"],
    ],
    "an MTU on a loopback": [(device) => (device.interfaces!.loopback!.loopback!.mtu = 9000), ["interfaces.loopback.loopback.mtu"]],
    "IPv4 routes on an IPv6 session": [
        (device) =>
            (device.routing!.bgp!.neighbors!.lab = { address: "2001:db8:20::2", remote_as: 64511, address_families: ["ipv6", "ipv4"] }),
        ["routing.bgp.neighbors.lab.address_families"],
    ],
    "a policy rule with a prefix and a prefix length": [
        (device) =>
            (device.routing!.policies!.lab = [
                { if: { prefix: "198.51.100.0/24", prefix_length: { family: "ipv4", max: 24 } }, then: "accept" },
            ] as never),
        ["routing.policies.lab[0].if.prefix"],
    ],
    "a policy rule for the communities of the network, which the project did not replace": [
        (device) => (device.routing!.policies!.lab = [{ communities: "import" }] as never),
        ["routing.policies.lab[0].communities"],
    ],
    "an EVPN segment on a private VLAN": [
        (device) => {
            device.switching!.vlans!.isolated = { id: 502, private_vlan: { primary: "servers", type: "isolated" } };
            device.interfaces!.vxlan = { lab: segment("isolated") };
        },
        ["interfaces.vxlan.lab.access_vlan isolated"],
    ],
    "an EVPN segment on a QinQ VLAN": [
        (device) => {
            device.switching!.vlans!.transport = { id: 2100 };
            device.interfaces!.ethernet![SPARE_PORT] = { qinq_vlan: "transport" };
            device.interfaces!.vxlan = { lab: segment("transport") };
        },
        ["interfaces.vxlan.lab.access_vlan transport"],
    ],
    "a QinQ VLAN on an access port and as a native VLAN": [
        (device) => {
            device.switching!.vlans!.transport = { id: 2100 };
            device.interfaces!.ethernet![SPARE_PORT] = { qinq_vlan: "transport" };
            device.interfaces!.ethernet!["sfp-2"] = { access_vlan: "transport" };
            device.interfaces!.ethernet!["sfp-3"] = { trunk_vlans: ["servers"], native_vlan: "transport" };
        },
        ["interfaces.ethernet.sfp-2.access_vlan transport", "interfaces.ethernet.sfp-3.native_vlan transport"],
    ],
    "an ACL on a trunk with a QinQ VLAN": [
        (device) => {
            device.switching!.vlans!.transport = { id: 2100 };
            device.interfaces!.ethernet![SPARE_PORT] = { qinq_vlan: "transport" };
            device.interfaces!.ethernet!["sfp-2"] = { trunk_vlans: ["servers", "transport"], ingress_acl: "host-in" };
        },
        ["interfaces.ethernet.sfp-2.ingress_acl"],
    ],
    "a rate limit on a port with ethertypes or bound hosts": [
        (device) => {
            const rate_limit = { input: { cir: "10M", bc: 12_500 } } as const;
            device.interfaces!.ethernet![SPARE_PORT] = { access_vlan: "servers", ethertypes: ["ipv4"], rate_limit };
            device.interfaces!.ethernet!["sfp-2"] = {
                access_vlan: "servers",
                bound_to: [{ mac: "00:00:5e:00:53:01", addresses: ["192.0.2.50"] }],
                rate_limit,
            } as Port;
        },
        [`interfaces.ethernet.${SPARE_PORT}.rate_limit.input`, "interfaces.ethernet.sfp-2.rate_limit.input"],
    ],
    "a rate limit without a burst in an ACL rule": [
        (device) => (device.switching!.acls!["host-in"]![1]!.rate = "10M"),
        ["switching.acls.host-in[1].rate"],
    ],
    "a rate limit on a port with an ACL": [
        (device) => (device.interfaces!.ethernet![SWITCHED_PORT]!.rate_limit = { input: { cir: "10M", bc: 12_500 } }),
        [`interfaces.ethernet.${SWITCHED_PORT}.rate_limit.input`],
    ],
};

for (const [name, [edit, keys]] of Object.entries(GAPS)) {
    test(`Junos rejects ${name}`, () => {
        expect(refused(edit)).toEqual([...keys]);
    });
}
