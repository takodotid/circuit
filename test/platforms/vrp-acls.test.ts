import { expect, test } from "bun:test";
import type { AclRule, Device } from "../../src/model";
import { Vrp } from "../../src/platforms/vrp/index";
import { Fixtures } from "../fixtures";

const vrp = new Vrp();
const switchDevice = Fixtures.device("platforms--example-switch");
const options = { secrets: false, rollback: 10 };

const sent = (desired: string, current: string) => vrp.plan(desired, current, options).steps.flatMap((step) => step.send);

const withAcl = (rules: AclRule[], port: Record<string, unknown> = {}): Device => ({
    ...switchDevice,
    switching: { ...switchDevice.switching, acls: { "ctest-acl": rules } },
    interfaces: {
        ...switchDevice.interfaces,
        ethernet: {
            ...switchDevice.interfaces!.ethernet,
            "sfp-1": { ...switchDevice.interfaces!.ethernet!["sfp-1"], ingress_acl: "ctest-acl", ...port },
        },
    },
});

const rules: AclRule[] = [
    {
        description: "Hosts reach the server",
        if: { protocol: "tcp", src: "192.0.2.0/24", dst: "198.51.100.1/32", dst_port: 22 },
        then: "accept",
    },
    { if: { protocol: "udp", dst_port: { min: 33434, max: 33534 } }, then: "accept" },
    { if: { protocol: "icmp" }, then: "accept" },
    { if: { protocol: "esp" }, then: "accept" },
    { if: { protocol: "ah", family: "ipv4" }, then: "accept" },
    { if: { protocol: "gre" }, then: "accept" },
    { if: { protocol: "vrrp", family: "ipv4" }, then: "accept" },
    { if: { protocol: "ospf" }, then: "accept" },
    { description: "BGP", if: { protocol: "tcp", src_port: 179 }, then: "accept" },
    { if: { src: ["198.51.100.0/24", "2001:db8:bad::/48"] }, then: "drop" },
    { if: { dst_port: [53, 123] }, then: "accept" },
    { if: { protocol: "tcp", dst_port: { min: 0, max: 1023 } }, then: "accept" },
    {
        if: { protocol: "udp", src: "192.0.2.7/32", src_port: { min: 1024, max: 65535 }, dst: "203.0.113.0/25", dst_port: 123 },
        then: "drop",
    },
    { if: { protocol: "tcp", src: "2001:db8::/32", dst: "2001:db8:1::1/128", dst_port: 22 }, then: "accept" },
    { if: { family: "ipv6", protocol: "udp", dst_port: { min: 1024, max: 65535 } }, then: "accept" },
    { description: "Anything else", then: "drop" },
];

const printed = [
    "acl name ctest-acl advance",
    " rule 5 permit tcp source 192.0.2.0 0.0.0.255 destination 198.51.100.1 0 destination-port eq 22",
    " rule 5 description Hosts reach the server",
    " rule 10 permit udp destination-port range 33434 33534",
    " rule 15 permit icmp",
    " rule 20 permit 50",
    " rule 25 permit 51",
    " rule 30 permit gre",
    " rule 35 permit 112",
    " rule 40 permit ospf",
    " rule 45 permit tcp source-port eq bgp",
    " rule 45 description BGP",
    " rule 50 deny ip source 198.51.100.0 0.0.0.255",
    " rule 55 permit tcp destination-port eq domain",
    " rule 60 permit tcp destination-port eq 123",
    " rule 65 permit udp destination-port eq dns",
    " rule 70 permit udp destination-port eq ntp",
    " rule 75 permit tcp destination-port lt 1024",
    " rule 80 deny udp source 192.0.2.7 0 source-port gt 1023 destination 203.0.113.0 0.0.0.127 destination-port eq ntp",
    " rule 85 deny ip",
    " rule 85 description Anything else",
    "#",
    "acl ipv6 name ctest-acl advance",
    " rule 5 permit udp destination-port range 33434 33534",
    " rule 10 permit icmpv6",
    " rule 15 permit ipv6-esp",
    " rule 20 permit gre",
    " rule 25 permit ospf",
    " rule 30 permit tcp source-port eq bgp",
    " rule 30 description BGP",
    " rule 35 deny ipv6 source 2001:DB8:BAD::/48",
    " rule 40 permit tcp destination-port eq domain",
    " rule 45 permit tcp destination-port eq 123",
    " rule 50 permit udp destination-port eq dns",
    " rule 55 permit udp destination-port eq ntp",
    " rule 60 permit tcp destination-port lt 1024",
    " rule 65 permit tcp source 2001:DB8::/32 destination 2001:DB8:1::1/128 destination-port eq 22",
    " rule 70 permit udp destination-port gt 1023",
    " rule 75 deny ipv6",
    " rule 75 description Anything else",
    "#",
];

test("a hardware ACL renders as the switch prints it, with one ACL for each family", () => {
    const device = withAcl(rules);
    const rendered = vrp.render(device);

    expect(rendered).toContain(`${printed.join("\n")}\n`);
    expect(rendered).toContain(
        " storm control enable log\n traffic-filter acl ctest-acl inbound\n traffic-filter ipv6 acl ctest-acl inbound\n"
    );
    expect(vrp.unsupported(device)).toEqual([]);
    expect(vrp.experimental(device)).toEqual([]);
});

test("a port binds only the families that its ACL has rules for, and each family gets only the rules that it can match", () => {
    const device = withAcl([{ if: { src: "192.0.2.0/24" }, then: "drop" }]);
    const rendered = vrp.render(device);

    expect(rendered).toContain("acl name ctest-acl advance\n rule 5 deny ip source 192.0.2.0 0.0.0.255\n#");
    expect(rendered).not.toContain("acl ipv6 name ctest-acl");
    expect(rendered).toContain(" traffic-filter acl ctest-acl inbound\n sflow");
    expect(rendered).not.toContain("traffic-filter ipv6");
});

test("VRP does not write a rule with the same match as a rule before it, because the switch uses the first rule", () => {
    const rendered = vrp.render(
        withAcl([
            { if: { protocol: "tcp", dst_port: 22 }, then: "accept" },
            { if: { protocol: "tcp", dst_port: [22, 443] }, then: "drop" },
            { if: { protocol: "tcp", dst_port: { min: 0, max: 65535 } }, then: "drop" },
        ])
    );

    expect(rendered).toContain(
        "acl name ctest-acl advance\n rule 5 permit tcp destination-port eq 22\n rule 10 deny tcp destination-port eq 443\n rule 15 deny tcp\n#"
    );
});

test("the ACL and the port that the switch printed give an empty plan", () => {
    const rendered = vrp.render(withAcl(rules));
    const port = rendered.slice(
        rendered.indexOf("interface 10GE1/0/1\n"),
        rendered.indexOf("#", rendered.indexOf("interface 10GE1/0/1\n")) + 1
    );
    const desired = `${printed.join("\n")}\n${port}\n`;
    const current = desired.replace(/^( traffic-filter .*)$/gm, "$1 ");

    expect(rendered).toContain(port);
    expect(vrp.plan(desired, current, options).steps).toEqual([]);
});

test("VRP removes a changed rule first, and sends its description again", () => {
    const current = "acl name ctest-acl advance\n rule 5 permit tcp destination-port eq 22\n rule 5 description SSH\n rule 10 deny ip\n#\n";
    const desired =
        "acl name ctest-acl advance\n rule 5 permit tcp destination-port eq 443\n rule 5 description SSH\n rule 10 deny ip\n#\n";

    expect(sent(desired, current)).toEqual([
        "acl name ctest-acl advance",
        "undo rule 5",
        "rule 5 permit tcp destination-port eq 443",
        "rule 5 description SSH",
        "quit",
    ]);
});

test("VRP changes a description in the rule, and removes the description together with the rule", () => {
    const current = "acl name ctest-acl advance\n rule 5 permit tcp destination-port eq 22\n rule 5 description SSH\n rule 10 deny ip\n#\n";

    expect(sent(current.replace("description SSH", "description Secure shell"), current)).toEqual([
        "acl name ctest-acl advance",
        "rule 5 description Secure shell",
        "quit",
    ]);
    expect(sent(current.replace(" rule 5 description SSH\n", ""), current)).toEqual([
        "acl name ctest-acl advance",
        "undo rule 5 description",
        "quit",
    ]);
    expect(sent("acl name ctest-acl advance\n rule 10 deny ip\n#\n", current)).toEqual([
        "acl name ctest-acl advance",
        "undo rule 5",
        "quit",
    ]);
});

test("VRP removes an ACL by its name after it removes the ACL from the port", () => {
    const current = [
        "acl name ctest-acl advance",
        " rule 5 deny ip",
        "#",
        "acl ipv6 name ctest-acl advance",
        " rule 5 deny ipv6",
        "#",
        "interface 10GE1/0/1",
        " traffic-filter acl ctest-acl inbound ",
        " traffic-filter ipv6 acl ctest-acl inbound ",
        "#",
    ].join("\n");

    expect(sent("interface 10GE1/0/1\n#\n", current)).toEqual([
        "interface 10GE1/0/1",
        "undo traffic-filter ipv6 acl ctest-acl inbound",
        "undo traffic-filter acl ctest-acl inbound",
        "quit",
        "undo acl ipv6 name ctest-acl",
        "undo acl name ctest-acl",
    ]);
});

test("VRP rejects the settings that a traffic filter cannot have", () => {
    const device = withAcl(
        [
            { if: { vlan: "servers", src: "192.0.2.0/24" }, then: "drop" },
            { if: { protocol: "tcp" }, then: "accept", rate: "10M" },
            { if: { protocol: "icmp", dst_port: 7 }, then: "drop" },
        ],
        { ethertypes: ["ipv4", "arp"] }
    );

    expect(vrp.unsupported(device)).toEqual([
        "switching.acls.ctest-acl[0].if.vlan: An IP ACL on the switch cannot match a VLAN. Remove vlan.",
        "switching.acls.ctest-acl[1].rate: A traffic filter on the switch only accepts or drops packets. Remove rate.",
        "switching.acls.ctest-acl[2].if, ports with protocol icmp: Only TCP and UDP have ports. Remove the ports, or write tcp or udp.",
        "interfaces.ethernet.sfp-1.ingress_acl with ethertypes: The switch filters ethertypes with a different ACL, of layer 2. Remove one of the two.",
    ]);
});

test("VRP rejects an ACL on a LAG member, and an ACL name that the switch rejects", () => {
    const device = withAcl([{ then: "drop" }]);
    const member: Device = {
        ...device,
        switching: { ...device.switching, acls: { "123": [{ then: "drop" }], "ctest-acl": [{ then: "drop" }] } },
        interfaces: {
            ...device.interfaces,
            ethernet: { ...device.interfaces!.ethernet, "qsfp-1": { ...device.interfaces!.ethernet!["qsfp-1"], ingress_acl: "ctest-acl" } },
        },
    };

    expect(vrp.unsupported(member)).toEqual([
        "switching.acls.123: The switch does not accept this name. Write a maximum of 32 characters, with a letter or a digit first, and not only digits.",
        "interfaces.ethernet.qsfp-1.ingress_acl on a LAG member: The switch does not filter the ports of a LAG. Remove ingress_acl.",
    ]);
});

test("VRP rejects each firewall chain and gives the cause", () => {
    const chains: Device = {
        ...switchDevice,
        firewall: {
            address_sets: { monitoring: ["192.0.2.82/32"] },
            filter: { input: { rules: [] }, forward: { rules: [] }, output: { rules: [] } },
            tcp_mss: [{ mss: 1400 }],
        },
    };

    expect(vrp.unsupported(chains)).toEqual([
        "firewall.address_sets",
        "firewall.filter.input: V200R005 filters traffic to the switch only with a blacklist, which drops the traffic in its list. To control access to SSH and SNMP, use management.allow.",
        "firewall.filter.forward: The traffic filter of the switch also applies to the traffic that it switches. Use switching.acls on the ports.",
        "firewall.filter.output: The switch does not filter the traffic that it sends. Remove output.",
        "firewall.tcp_mss: Circuit does not have this for this platform. Remove it.",
    ]);
});
