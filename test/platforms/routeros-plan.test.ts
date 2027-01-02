import { expect, test } from "bun:test";
import { Platforms } from "../../src/platforms";
import type { Device, Prefix, Vrrp } from "../../src/model";
import { Fixtures } from "../fixtures";

const router = Fixtures.device("platforms--example-router");

test("If the value of a property is a secret, such as the name of a community, the plan does not change it on the device", () => {
    const desired = '/snmp community\nset [ find default=yes ] addresses=192.0.2.0/24 name="<secret:SNMP_COMMUNITY>"\n';
    const current = "/snmp community\nset [ find default=yes ] addresses=192.0.2.0/24 name=sesame-snmp\n";

    expect(Platforms.get("routeros").plan(desired, current, { secrets: false, rollback: 10 }).steps).toEqual([]);
    expect(
        Platforms.get("routeros")
            .plan(desired, current, { secrets: true, rollback: 10 })
            .steps.flatMap((step) => step.send)
    ).toEqual(['/snmp community set [ find default=yes ] name="<secret:SNMP_COMMUNITY>"']);
});

test("A firewall rule writes ESP and AH as `ipsec-esp` and `ipsec-ah`, the names that RouterOS accepts", () => {
    const rendered = Platforms.get("routeros").render({
        ...router,
        firewall: {
            filter: {
                input: {
                    rules: [
                        { description: "ESP", if: { protocol: "esp" }, then: "accept" },
                        { description: "AH", if: { protocol: "ah" }, then: "accept" },
                    ],
                },
            },
        },
    });

    expect(rendered).toContain("add action=accept chain=input comment=ESP protocol=ipsec-esp");
    expect(rendered).toContain("add action=accept chain=input comment=AH protocol=ipsec-ah");
});

test("The untracked prefixes of each address family skip connection tracking in the two directions", async () => {
    const rendered = Platforms.get("routeros").render({
        ...router,
        firewall: { ...router.firewall, untracked: ["198.51.100.64/27", "2001:db8:100::/48"] },
    });

    expect(rendered).toContain(
        [
            "/ip firewall raw",
            'add action=accept chain=prerouting comment="Tracked for NAT, to 198.51.100.70" dst-address=198.51.100.70',
            'add action=accept chain=prerouting comment="Tracked for NAT, from 198.51.100.70" src-address=198.51.100.70',
            'add action=notrack chain=prerouting comment="Untracked to 198.51.100.64/27" dst-address=198.51.100.64/27',
            'add action=notrack chain=prerouting comment="Untracked from 198.51.100.64/27" src-address=198.51.100.64/27',
        ].join("\n")
    );
    expect(rendered).toContain(
        [
            "/ipv6 firewall raw",
            'add action=notrack chain=prerouting comment="Untracked to 2001:db8:100::/48" dst-address=2001:db8:100::/48',
        ].join("\n")
    );

    const adapter = Platforms.get("routeros");
    expect(adapter.plan(rendered, rendered, { secrets: false, rollback: 10 }).steps.flatMap((step) => step.show)).toEqual([]);
});

test("An address for NAT in an untracked prefix keeps its connection tracking, and its rules come before each `notrack` rule", () => {
    const rendered = Platforms.get("routeros").render({
        ...router,
        firewall: {
            ...router.firewall,
            untracked: ["198.51.100.32/27"],
            nat: {
                source: [{ if: { src: "10.101.0.0/24", out_interface: "uplink" }, then: "snat", to_address: "198.51.100.34" }],
                destination: [{ if: { protocol: "tcp", dst: "198.51.100.40/32", dst_port: 443 }, then: "dnat", to_address: "10.101.0.10" }],
            },
        },
    });

    expect(rendered).toContain(
        [
            "/ip firewall raw",
            'add action=accept chain=prerouting comment="Tracked for NAT, to 198.51.100.34" dst-address=198.51.100.34',
            'add action=accept chain=prerouting comment="Tracked for NAT, from 198.51.100.34" src-address=198.51.100.34',
            'add action=accept chain=prerouting comment="Tracked for NAT, to 198.51.100.40/32" dst-address=198.51.100.40/32',
            'add action=accept chain=prerouting comment="Tracked for NAT, from 198.51.100.40/32" src-address=198.51.100.40/32',
            'add action=notrack chain=prerouting comment="Untracked to 198.51.100.32/27" dst-address=198.51.100.32/27',
        ].join("\n")
    );
    expect(rendered).not.toContain("Tracked for NAT, to 10.101.0.10");
});

test("A pool jumps by subscriber to a chain for each pool address, and the chain gives each subscriber its block of ports. All of the pool keeps its connection tracking", () => {
    const rendered = Platforms.get("routeros").render({
        ...router,
        firewall: {
            ...router.firewall,
            untracked: ["198.51.100.0/31"],
            nat: {
                source: [
                    {
                        description: "CGNAT",
                        if: { src: "100.64.0.0/30", out_interface: "uplink" },
                        then: "snat",
                        to_pool: "198.51.100.0/31",
                        port_allocation: "deterministic",
                        port_set_size: 32256,
                    },
                ],
            },
        },
    });

    expect(rendered).toContain(
        [
            "/ip firewall raw",
            'add action=accept chain=prerouting comment="Tracked for NAT, to 198.51.100.0/31" dst-address=198.51.100.0/31',
        ].join("\n")
    );
    expect(rendered).toContain(
        [
            "/ip firewall nat",
            "add action=jump chain=srcnat comment=CGNAT jump-target=cgnat-198.51.100.0/31 out-interface=uplink src-address=100.64.0.0/30",
            "add action=jump chain=cgnat-198.51.100.0/31 jump-target=cgnat-198.51.100.0 src-address=100.64.0.0/31",
            "add action=jump chain=cgnat-198.51.100.0/31 jump-target=cgnat-198.51.100.1 src-address=100.64.0.2/31",
            "add action=src-nat chain=cgnat-198.51.100.0 protocol=tcp src-address=100.64.0.0 to-addresses=198.51.100.0 to-ports=1024-33279",
            "add action=src-nat chain=cgnat-198.51.100.0 protocol=udp src-address=100.64.0.0 to-addresses=198.51.100.0 to-ports=1024-33279",
            "add action=src-nat chain=cgnat-198.51.100.0 protocol=tcp src-address=100.64.0.1 to-addresses=198.51.100.0 to-ports=33280-65535",
            "add action=src-nat chain=cgnat-198.51.100.0 protocol=udp src-address=100.64.0.1 to-addresses=198.51.100.0 to-ports=33280-65535",
            "add action=src-nat chain=cgnat-198.51.100.0 to-addresses=198.51.100.0",
            "add action=src-nat chain=cgnat-198.51.100.1 protocol=tcp src-address=100.64.0.2 to-addresses=198.51.100.1 to-ports=1024-33279",
        ].join("\n")
    );

    const adapter = Platforms.get("routeros");
    expect(adapter.plan(rendered, rendered, { secrets: false, rollback: 10 }).steps).toEqual([]);
});

test("A pool with more subscribers than a /20 is a warning on RouterOS", () => {
    const pool = (src: Prefix, to_pool: `${number}.${number}.${number}.${number}/${number}`) =>
        ({ if: { src }, then: "snat", to_pool, port_allocation: "deterministic", port_set_size: 1008 }) as const;
    const device: Device = {
        ...router,
        firewall: {
            ...router.firewall,
            nat: { source: [pool("100.64.0.0/20", "198.51.100.0/25"), pool("100.64.64.0/18", "203.0.113.0/24")] },
        },
    };

    expect(Platforms.get("routeros").checks!(device)).toEqual([
        {
            level: "warning",
            device: router.name,
            message:
                "firewall.nat.source, to_pool 203.0.113.0/24: if.src 100.64.64.0/18 has 16384 subscribers. They make approximately 33281 firewall rules on RouterOS. The largest tested pool is a /20 of 4096 subscribers, and its apply took 89 s on a CHR. First test this pool on a lab device, or divide the subscribers between routers.",
        },
    ]);
});

test("When the plan writes the raw table again, it does not select a dynamic rule", () => {
    const adapter = Platforms.get("routeros");
    const before = adapter.render(router);
    const after = adapter.render({ ...router, firewall: { ...router.firewall, untracked: ["198.51.100.64/27"] } });
    const sent = adapter.plan(after, before, { secrets: false, rollback: 10 }).steps.flatMap((step) => step.send);

    expect(sent).toContain(":global frameworkOldRules [/ip firewall raw find where !dynamic]");
});

test("A new BGP connection has the name of its instance, and the plan has no change for a connection that is on the device", () => {
    const adapter = Platforms.get("routeros");
    const rendered = adapter.render(router);
    const connections = rendered.split("\n").filter((line) => line.startsWith("add") && line.includes("remote.as="));

    expect(connections.length).toBeGreaterThan(0);
    expect(connections.every((line) => line.includes("instance=default"))).toBe(true);

    const exported = rendered.replace(/ instance=default/g, "");
    expect(adapter.plan(rendered, exported, { secrets: false, rollback: 10 }).steps.flatMap((step) => step.show)).toEqual([]);
});

test("If the device prints a blackhole route with its default distance, the plan has no changes", () => {
    const adapter = Platforms.get("routeros");
    const rendered = adapter.render(router);
    const exported = rendered.replace(/^add blackhole (.*)$/gm, "add blackhole distance=1 $1");

    expect(exported).not.toBe(rendered);
    const plan = adapter.plan(rendered, exported, { secrets: false, rollback: 10 });
    expect(plan.problems).toEqual([]);
    expect(plan.steps.flatMap((step) => step.show)).toEqual([]);
});

test("A prefix set with IPv4 and IPv6 matches in the chain of each address family", () => {
    const adapter = Platforms.get("routeros");
    const routing = router.routing!;
    const rendered = adapter.render({
        ...router,
        routing: {
            ...routing,
            prefix_sets: { ...routing.prefix_sets, ours: { prefixes: ["198.51.100.0/24", "2001:db8:100::/48"] } },
            bgp: {
                ...routing.bgp!,
                neighbors: { ...routing.bgp!.neighbors, "as64501-v6": { address: "2001:db8:ffff::1", neighbor_group: "upstream" } },
            },
        },
    });
    const ours = (chain: string) => rendered.split("\n").filter((line) => line.includes(`chain=${chain} `) && line.includes("dst in ours"));

    expect(ours("UPSTREAM-OUT-V4")).toHaveLength(1);
    expect(ours("UPSTREAM-OUT-V6")).toHaveLength(1);
});

test("The plan sets a new WireGuard key on its peer", () => {
    const adapter = Platforms.get("routeros");
    const line = (key: string) =>
        `/interface wireguard peers\nadd allowed-address=10.0.0.2/32 interface=wg1 name=wg1-alice public-key="${key}"\n`;
    const plan = adapter.plan(line("bmV3S2V5bmV3S2V5bmV3S2V5bmV3S2V5bmV3S2V5bmU="), line("b2xkS2V5b2xkS2V5b2xkS2V5b2xkS2V5b2xkS2V5b2w="), {
        secrets: false,
        rollback: 10,
    });
    const sent = plan.steps.flatMap((step) => step.send);

    expect(sent).toHaveLength(1);
    expect(sent[0]).toBe(
        '/interface wireguard peers set [ find name=wg1-alice ] public-key="bmV3S2V5bmV3S2V5bmV3S2V5bmV3S2V5bmV3S2V5bmU="'
    );
});

test("If a VLAN interface keeps its name but has a new VLAN ID, the plan changes it and does not remove it", () => {
    const adapter = Platforms.get("routeros");
    const vlan = (id: number) => `/interface vlan\nadd interface=bridge name=transit vlan-id=${id}\n`;
    const sent = adapter.plan(vlan(3845), vlan(325), { secrets: false, rollback: 10 }).steps.flatMap((step) => step.send);

    expect(sent).toEqual(["/interface vlan set [ find interface=bridge and vlan-id=325 ] vlan-id=3845"]);
});

test("If a BGP connection keeps its name but has a new peer address, the plan removes it before it adds it again", () => {
    const adapter = Platforms.get("routeros");
    const connection = (address: string) =>
        `/routing bgp connection\nadd instance=default local.role=ebgp name=transit-v4 remote.address=${address} remote.as=64501\n`;
    const sent = adapter
        .plan(connection("198.51.100.9"), connection("198.51.100.1"), { secrets: false, rollback: 10 })
        .steps.flatMap((step) => step.send);

    expect(sent).toEqual([
        "/routing bgp connection remove [ find remote.address=198.51.100.1 and (vrf=main or !vrf) ]",
        "/routing bgp connection add instance=default local.role=ebgp name=transit-v4 remote.address=198.51.100.9 remote.as=64501",
    ]);
});

test("If the config has no BGP TTLs, the plan sets them back to the unset values of the router", () => {
    const adapter = Platforms.get("routeros");
    const connection = (local: string, remote: string) =>
        `/routing bgp connection\nadd instance=default local.role=ebgp${local} name=transit-v4 remote.address=198.51.100.1/32 .as=64501${remote}\n`;
    const sent = (current: string) =>
        adapter.plan(connection("", ""), current, { secrets: false, rollback: 10 }).steps.flatMap((step) => step.send);

    expect(sent(connection(" .ttl=255", " .ttl=255"))).toEqual([
        '/routing bgp connection set [ find remote.address="198.51.100.1/32" and (vrf=main or !vrf) ] remote.ttl=1',
    ]);
    expect(sent(connection(" .ttl=255", " .ttl=1"))).toEqual([]);
});

test("The plan unsets the timers and networks of a BGP connection that are not in the config", () => {
    const adapter = Platforms.get("routeros");
    const connection = (extra: string) =>
        `/routing bgp connection\nadd${extra} instance=default local.role=ebgp name=transit-v4 remote.address=198.51.100.1/32 .as=64501\n`;
    const sent = adapter
        .plan(connection(""), connection(" hold-time=1m30s keepalive-time=30s output.network=bgp-networks-v4"), {
            secrets: false,
            rollback: 10,
        })
        .steps.flatMap((step) => step.send);

    const selector = '[ find remote.address="198.51.100.1/32" and (vrf=main or !vrf) ]';
    expect(sent).toEqual([
        `/routing bgp connection unset ${selector} hold-time`,
        `/routing bgp connection unset ${selector} keepalive-time`,
        `/routing bgp connection unset ${selector} output.network`,
    ]);
});

test("The plan unsets the BGP connection properties that are not in the config, and sets connect back to yes", () => {
    const adapter = Platforms.get("routeros");
    const connection = (extra: string) =>
        `/routing bgp connection\nadd${extra} instance=default local.role=ebgp name=transit-v4 remote.address=198.51.100.1/32 .as=64501\n`;
    const dropped =
        " afi=ipv6 connect=no input.limit-process-routes-ipv4=1000 .limit-process-routes-ipv6=1000 listen=yes local.address=192.0.2.1 multihop=yes";
    const options = { secrets: false, rollback: 10 };
    const sent = adapter.plan(connection(""), connection(dropped), options).steps.flatMap((step) => step.send);

    const selector = '[ find remote.address="198.51.100.1/32" and (vrf=main or !vrf) ]';
    expect(sent).toEqual([
        `/routing bgp connection unset ${selector} multihop`,
        `/routing bgp connection unset ${selector} afi`,
        `/routing bgp connection unset ${selector} local.address`,
        `/routing bgp connection unset ${selector} input.limit-process-routes-ipv4`,
        `/routing bgp connection unset ${selector} input.limit-process-routes-ipv6`,
        `/routing bgp connection set ${selector} connect=yes`,
    ]);
    expect(adapter.plan(connection(""), connection(" connect=yes listen=yes"), options).steps).toEqual([]);
});

test("A change to a bridge VLAN selects only its static entry", () => {
    const adapter = Platforms.get("routeros");
    const entry = (tagged: string) => `/interface bridge vlan\nadd bridge=bridge tagged=${tagged} vlan-ids=325\n`;
    const sent = adapter.plan(entry("bridge,ether1"), entry("ether1"), { secrets: false, rollback: 10 }).steps.flatMap((step) => step.send);

    expect(sent).toEqual(["/interface bridge vlan set [ find vlan-ids=325 and !dynamic ] tagged=bridge,ether1"]);
});

test("The plan removes a manual untagged port from a bridge VLAN, because the port VLAN ID makes a port untagged", () => {
    const adapter = Platforms.get("routeros");
    const entry = (untagged: string) => `/interface bridge vlan\nadd bridge=bridge tagged=bridge,ether1 ${untagged}vlan-ids=1000\n`;
    const plan = adapter.plan(entry(""), entry("untagged=ether2,ether3 "), { secrets: false, rollback: 10 });

    expect(plan.problems).toEqual([]);
    expect(plan.steps.flatMap((step) => step.send)).toEqual(['/interface bridge vlan set [ find vlan-ids=1000 and !dynamic ] untagged=""']);
});

test("The plan adds a new remote logging action before the rules that use it", () => {
    const adapter = Platforms.get("routeros");
    const wanted =
        "/system logging action\nadd name=remote1 remote=10.0.0.1 target=remote\n/system logging\nadd action=remote1 topics=critical\n";
    const sent = adapter.plan(wanted, "", { secrets: false, rollback: 10 }).steps.flatMap((step) => step.send);

    const action = sent.findIndex((line) => line.startsWith("/system logging action add"));
    const rule = sent.findIndex((line) => line.startsWith("/system logging add"));
    expect(action).toBeGreaterThanOrEqual(0);
    expect(rule).toBeGreaterThan(action);
});

test("A round-robin LAG of EoIP tunnels renders with its ARP check, its CAKE queue, and an MSS clamp for each address family", () => {
    const adapter = Platforms.get("routeros");
    const rendered = adapter.render({
        ...router,
        interfaces: {
            ...router.interfaces,
            eoip: {
                "home-eoip01": { local_address: "10.0.1.1", remote_address: "10.0.1.2", tunnel_id: 101, in_lag: "home-bond01" },
                "home-eoip02": { local_address: "10.0.2.1", remote_address: "10.0.2.2", tunnel_id: 102, in_lag: "home-bond01" },
            },
            lag: {
                ...router.interfaces?.lag,
                "home-bond01": {
                    mode: "round_robin",
                    link_check: { arp_targets: ["10.0.3.2"], interval_ms: 200 },
                    addresses: ["10.0.3.1/30"],
                    shaping: { algorithm: "cake", mbps: 180 },
                },
            },
        },
        firewall: { ...router.firewall, tcp_mss: [{ description: "home", if: { out_interface: "home-bond01" }, mss: "path_mtu" }] },
    });
    const lines = rendered.split("\n");

    expect(lines).toContain("add local-address=10.0.1.1 name=home-eoip01 remote-address=10.0.1.2 tunnel-id=101");
    expect(lines).toContain(
        'add arp-interval=200ms arp-ip-targets=10.0.3.2 link-monitoring=arp mode=balance-rr name=home-bond01 slaves="home-eoip01,home-eoip02"'
    );
    expect(lines).toContain("add kind=cake name=home-bond01-cake");
    expect(lines).toContain("add max-limit=180M name=home-bond01-cake packet-mark=home-bond01-cake parent=global queue=home-bond01-cake");
    const mark =
        'add action=mark-packet chain=postrouting comment="Shaping of home-bond01" new-packet-mark=home-bond01-cake out-interface=home-bond01';
    expect(lines.filter((line) => line === mark)).toHaveLength(2);

    const clamp =
        "add action=change-mss chain=forward comment=home new-mss=clamp-to-pmtu out-interface=home-bond01 protocol=tcp tcp-flags=syn";
    expect(lines.filter((line) => line === clamp)).toHaveLength(2);
    expect(rendered.indexOf("/interface eoip")).toBeLessThan(rendered.indexOf("/interface bonding"));
});

test("If the device made the MAC of an EoIP tunnel, the plan has no change for it", () => {
    const adapter = Platforms.get("routeros");
    const line = (mac: string) =>
        `/interface eoip\nadd local-address=10.0.1.1 ${mac}name=home-eoip01 remote-address=10.0.1.2 tunnel-id=101\n`;
    const plan = adapter.plan(line(""), line("mac-address=FE:D8:B5:B8:8F:13 "), { secrets: false, rollback: 10 });

    expect(plan.problems).toEqual([]);
    expect(plan.steps).toEqual([]);
});

test("On RouterOS 7.24, the available-from of a service is its address", () => {
    const adapter = Platforms.get("routeros");
    const desired = ["/ip service", "set ssh address=192.168.77.0/24"].join("\n");
    const sameOnDevice = ["/ip service", "set ssh available-from=192.168.77.0/24"].join("\n");
    const otherOnDevice = ["/ip service", "set ssh available-from=192.168.77.0/24,10.99.0.128/27"].join("\n");

    const same = adapter.plan(desired, sameOnDevice, { secrets: false, rollback: 10 });
    expect(same.problems).toEqual([]);
    expect(same.steps).toEqual([]);

    const other = adapter.plan(desired, otherOnDevice, { secrets: false, rollback: 10 });
    expect(other.problems).toEqual([]);
    expect(other.steps.flatMap((step) => step.send)).toEqual(["/ip service set ssh address=192.168.77.0/24"]);
});

test("Each prefix in the sources of a service keeps its length when Circuit sends it and compares it", () => {
    const adapter = Platforms.get("routeros");
    const options = { secrets: false, rollback: 10 };
    const desired = (length: number) => `/ip service\nset ssh address=10.0.2.0/24,198.51.100.0/${length}\n`;
    const printed = (last: string) => `/ip service\nset ssh available-from=10.0.2.0/24,${last}\n`;
    const sent = (plan: ReturnType<typeof adapter.plan>) => plan.steps.flatMap((step) => step.send);

    expect(sent(adapter.plan(desired(30), printed("198.51.100.0/32"), options))).toEqual([
        "/ip service set ssh address=10.0.2.0/24,198.51.100.0/30",
    ]);
    expect(adapter.plan(desired(30), printed("198.51.100.0/30"), options).steps).toEqual([]);
    expect(sent(adapter.plan(desired(29), printed("198.51.100.0/30"), options))).toEqual([
        "/ip service set ssh address=10.0.2.0/24,198.51.100.0/29",
    ]);
});

test("The plan compares the prefix lists of a WireGuard peer and an SNMP community item by item", () => {
    const adapter = Platforms.get("routeros");
    const options = { secrets: false, rollback: 10 };
    const key = 'public-key="bmV3S2V5bmV3S2V5bmV3S2V5bmV3S2V5bmV3S2V5bmU="';
    const peer = (allowed: string) => `/interface wireguard peers\nadd allowed-address=${allowed} interface=wg1 name=wg1-alice ${key}\n`;
    const printedPeer = [
        "/interface wireguard peers",
        'add allowed-address="10.9.0.0/24,198.51.100.4/32,2001:db8::/48,2001:db8:1::1/128,2001:db8:2::/64" \\',
        `    interface=wg1 name=wg1-alice ${key}`,
    ].join("\n");

    const allowed = "10.9.0.0/24,198.51.100.4/32,2001:db8::/48,2001:db8:1::1/128,2001:DB8:2::/64";
    expect(adapter.plan(peer(allowed), printedPeer, options).steps).toEqual([]);
    expect(
        adapter.plan(peer(allowed.replace("2001:db8::/48", "2001:db8::/56")), printedPeer, options).steps.flatMap((step) => step.send)
    ).toEqual([
        "/interface wireguard peers set [ find name=wg1-alice ] allowed-address=10.9.0.0/24,198.51.100.4,2001:db8::/56,2001:db8:1::1/128,2001:db8:2::/64",
    ]);

    const community = (addresses: string) => `/snmp community\nset [ find default=yes ] addresses=${addresses}\n`;
    const printedCommunity = community("10.0.2.0/24,198.51.100.4/32,2001:db8::/32");
    expect(adapter.plan(community("10.0.2.0/24,198.51.100.4/32,2001:DB8::/32"), printedCommunity, options).steps).toEqual([]);
});

test("If the device prints the default neighbor discovery entry with advertise-dns, the plan has no changes", () => {
    const adapter = Platforms.get("routeros");
    const printed = [
        "/ipv6 nd",
        "# automatic dns option advertising is not started, re-apply dns config",
        "set [ find default=yes ] advertise-dns=yes",
    ].join("\n");

    const plan = adapter.plan("", printed, { secrets: false, rollback: 10 });
    expect(plan.problems).toEqual([]);
    expect(plan.steps).toEqual([]);
});

test("The plan has no change for the `keymat` provider of the device. It can change the provider, but does not remove it", () => {
    const adapter = Platforms.get("routeros");
    const options = { secrets: false, rollback: 10 };
    const printed = "/system keymat-provider\nadd disabled=yes key-size=0 name=default qkd-cache-size=0 qkd-certificate=*0 type=qkd\n";

    expect(adapter.plan("", printed, options)).toEqual({ steps: [], problems: [] });
    expect(adapter.plan("", "", options)).toEqual({ steps: [], problems: [] });

    const changed = printed.replace("qkd-cache-size=0", "qkd-cache-size=16");
    expect(routerOsSends("", changed)).toEqual(["/system keymat-provider set default qkd-cache-size=0"]);

    const another = `${printed}add name=qkd-lab qkd-address=192.0.2.10:443 type=qkd\n`;
    expect(routerOsSends("", another)).toEqual(["/system keymat-provider remove [ find name=qkd-lab ]"]);
});

test("The plan resets the `/disk settings` in the default configuration of an RB5009", () => {
    const adapter = Platforms.get("routeros");
    const printed = ["/disk settings", "set auto-media-interface=bridge auto-media-sharing=yes auto-smb-sharing=yes"].join("\n");

    const plan = adapter.plan("", printed, { secrets: false, rollback: 10 });
    expect(plan.problems).toEqual([]);
    expect(plan.steps.flatMap((step) => step.send)).toEqual([
        "/disk settings set auto-media-interface=none auto-media-sharing=no auto-smb-sharing=no",
    ]);
});

test("If the config makes a mangle table empty, the plan removes the table chain by chain", () => {
    const adapter = Platforms.get("routeros");
    const printed = [
        "/ip firewall mangle",
        "add action=change-mss chain=forward new-mss=1338 out-interface=bond1 protocol=tcp tcp-flags=syn tcp-mss=1339-65535",
        "add action=mark-packet chain=postrouting new-packet-mark=up out-interface=bond1",
    ].join("\n");

    const plan = adapter.plan("", printed, { secrets: false, rollback: 10 });
    const sent = plan.steps.flatMap((step) => step.send);
    expect(sent).toEqual([
        '/ip firewall mangle remove [ find chain="forward" and !dynamic ]',
        '/ip firewall mangle remove [ find chain="postrouting" and !dynamic ]',
    ]);
    expect(sent.join("\n")).not.toContain("{}");
});

test("The interface of each UPnP entry identifies the entry", () => {
    const adapter = Platforms.get("routeros");
    const printed = ["/ip upnp interfaces", "add interface=bridge type=internal", "add interface=ether2 type=external"].join("\n");

    const plan = adapter.plan("", printed, { secrets: false, rollback: 10 });
    expect(plan.problems).toEqual([]);
    expect(plan.steps.flatMap((step) => step.send)).toEqual([
        "/ip upnp interfaces remove [ find interface=bridge ]",
        "/ip upnp interfaces remove [ find interface=ether2 ]",
    ]);
});

test("An address for proxy ARP is a published ARP entry of its VLAN interface. The plan has no changes after the device prints the entry, and removes the entry with the interface", () => {
    const adapter = Platforms.get("routeros");
    const [name, iface] = Object.entries(router.interfaces!.vlan_interface!).find(([, settings]) => settings?.addresses?.length)!;
    const withProxy: Device = {
        ...router,
        interfaces: {
            ...router.interfaces,
            vlan_interface: { ...router.interfaces!.vlan_interface, [name]: { ...iface!, proxy_arp: ["192.0.2.50"] } },
        },
    };
    const entry = `add address=192.0.2.50 interface=${name} published=yes`;
    const printed = ["/ip arp", entry, "add address=192.0.2.50 interface=ether2 published=yes"].join("\n");

    expect(adapter.unsupported(withProxy).filter((gap) => gap.includes("proxy_arp"))).toEqual([]);
    expect(adapter.render(withProxy)).toContain(`/ip arp\n${entry}\n`);
    expect(adapter.plan(`/ip arp\n${entry}\n`, printed, { secrets: false, rollback: 10 }).steps.flatMap((step) => step.send)).toEqual([
        "/ip arp remove [ find address=192.0.2.50 and interface=ether2 and !dynamic ]",
    ]);
});

test("A selector writes a host as a prefix, and writes a semicolon between the items of a list", () => {
    const adapter = Platforms.get("routeros");
    const printed = [
        "/ip route",
        "add dst-address=192.0.2.82/32 gateway=198.51.100.1 routing-table=tun1",
        "/ip address",
        "add address=203.0.113.60 interface=lo1 network=203.0.113.60",
        "/system logging",
        "add action=disk topics=warning",
        "add action=disk topics=script,debug",
    ].join("\n");

    const sent = adapter.plan("", printed, { secrets: false, rollback: 10 }).steps.flatMap((step) => step.send);
    expect(sent).toContain(
        '/ip route remove [ find dst-address="192.0.2.82/32" and routing-table=tun1 and gateway=198.51.100.1 and !dynamic ]'
    );
    expect(sent).toContain('/ip address remove [ find address="203.0.113.60/32" and !dynamic ]');
    expect(sent).toContain('/system logging remove [ find action=disk and topics="warning" ]');
    expect(sent).toContain('/system logging remove [ find action=disk and topics="script;debug" ]');
});

const routerOsSends = (desired: string, current: string): string[] => {
    const plan = Platforms.get("routeros").plan(desired, current, { secrets: false, rollback: 10 });
    expect(plan.problems).toEqual([]);
    return plan.steps.flatMap((step) => step.send);
};

test("The plan removes a PPPoE client after the entries that use its name, then its profile. An interface list in a profile is last", () => {
    const adapter = Platforms.get("routeros");
    const printed = [
        "/ppp profile",
        "add name=wan-pppoe",
        "/interface pppoe-client",
        "add interface=ether2 name=pppoe-wan profile=wan-pppoe",
        "/interface list",
        "add name=WAN",
        "/interface list member",
        "add interface=pppoe-wan list=WAN",
    ].join("\n");

    const sent = adapter.plan("", printed, { secrets: false, rollback: 10 }).steps.flatMap((step) => step.send);
    expect(sent).toEqual([
        "/interface list member remove [ find list=WAN and interface=pppoe-wan ]",
        "/interface pppoe-client remove [ find name=pppoe-wan ]",
        "/ppp profile remove [ find name=wan-pppoe ]",
        "/interface list remove [ find name=WAN ]",
    ]);
});

test("A model without a serial console gets no bootloader setup key", () => {
    const adapter = Platforms.get("routeros");
    const rb5009 = {
        name: "rb5009",
        site: "lab",
        platform: "routeros",
        model: "RB5009UG+S+",
        connection: { host: "192.0.2.1", user: "admin" },
    } as Device;
    const withConsole = { ...rb5009, connection: { ...rb5009.connection, console: { port: "/dev/ttyUSB0", baud: 115_200 } } } as Device;

    expect(adapter.render(router)).toContain("enter-setup-on=delete-key");
    expect(adapter.render(rb5009)).not.toContain("enter-setup-on");
    expect(adapter.unsupported(withConsole)).toContain(
        "connection.console: The RB5009UG+S+ has no serial console. Remove connection.console."
    );
});

test("A CHR gets no bootloader setup key, and its ports keep `disable-running-check`", () => {
    const adapter = Platforms.get("routeros");
    const chr = {
        name: "chr",
        site: "lab",
        platform: "routeros",
        model: "CHR",
        connection: { host: "192.0.2.1", user: "admin" },
    } as Device;
    const printed = ["/interface ethernet", "set [ find default-name=ether1 ] disable-running-check=no"].join("\n");

    expect(adapter.render(chr)).not.toContain("routerboard");
    expect(adapter.plan("", printed, { secrets: false, rollback: 10 })).toEqual({ steps: [], problems: [] });
});

test("The plan disables the adapters of a CHR that are not in the config", () => {
    const adapter = Platforms.get("routeros");
    const chr = {
        name: "chr",
        site: "lab",
        platform: "routeros",
        model: "CHR",
        connection: { host: "192.0.2.1", user: "admin" },
        interfaces: { ethernet: { "virtual-1": { description: "Management" }, "virtual-3": {} } },
    } as Device;
    const printed = [
        "/interface ethernet",
        "set [ find default-name=ether1 ] comment=Management",
        "# port ether1",
        "# port ether2",
        "# port ether3",
    ];
    const rendered = adapter.render(chr);

    expect(rendered).toContain("set [ find default-name=ether3 ]\n");
    expect(
        adapter
            .plan(rendered, printed.join("\n"), { secrets: false, rollback: 10 })
            .steps.filter((step) => step.title === "/interface ethernet")
    ).toEqual([
        {
            title: "/interface ethernet",
            show: ["~ set [ find default-name=ether2 ] disabled=yes"],
            send: ["/interface ethernet set [ find default-name=ether2 ] disabled=yes"],
        },
    ]);
});

test("If the device prints an IPv6 address with an IPv4 address in it, that is the same address", () => {
    const adapter = Platforms.get("routeros");
    const rendered = ["/ipv6 firewall address-list", "add address=::ffff:0:0/96 list=bogons-v6"].join("\n");
    const printed = ["/ipv6 firewall address-list", "add address=::ffff:0.0.0.0/96 list=bogons-v6"].join("\n");

    expect(adapter.plan(rendered, printed, { secrets: false, rollback: 10 })).toEqual({ steps: [], problems: [] });
});

test("RouterOS sends one AS more than the prepend, and Circuit rejects 16", () => {
    const routeros = Platforms.get("routeros");
    const device = Fixtures.device("edge-router--edge-01");
    const withPrepend = (prepend: number): Device => ({
        ...device,
        routing: { ...device.routing, policies: { ...device.routing?.policies, OUT: [{ set: { prepend }, then: "accept" }] } },
    });

    expect(routeros.render(withPrepend(2))).toContain("set bgp-path-prepend 3");
    expect(routeros.unsupported(withPrepend(15)).filter((field) => field.includes("prepend"))).toEqual([]);
    expect(routeros.unsupported(withPrepend(16)).filter((field) => field.includes("prepend"))).toHaveLength(1);
});

test("RouterOS has a loopback interface with the name `lo`, thus Circuit rejects an interface with that name", () => {
    const withLoopbacks = (...names: string[]): Device => ({
        ...router,
        interfaces: { ...router.interfaces, loopback: Object.fromEntries(names.map((name) => [name, { addresses: ["192.0.2.1/32"] }])) },
    });
    const named = (device: Device) =>
        Platforms.get("routeros")
            .unsupported(device)
            .filter((field) => field.includes("RouterOS has a loopback"));

    expect(named(withLoopbacks("lo"))).toEqual([
        "interfaces.loopback.lo: RouterOS has a loopback interface with this name. Write a different name, such as loopback.",
    ]);
    expect(named(withLoopbacks("loopback", "lo0"))).toEqual([]);
});

test("A port goes out of the bridge before it goes into a LAG. A port from a LAG goes into the bridge before the LAG releases it", () => {
    const bridge = "/interface bridge\nadd name=bridge vlan-filtering=yes\n";
    const lag = (slaves: string) => `/interface bonding\nadd mode=802.3ad name=lag-1 slaves=${slaves}\n`;
    const ports = (...names: string[]) =>
        `/interface bridge port\n${names.map((name) => `add bridge=bridge interface=${name}\n`).join("")}`;
    const sends = (desired: string, current: string) =>
        Platforms.get("routeros")
            .plan(desired, current, { secrets: false, rollback: 10 })
            .steps.flatMap((step) => step.send);

    const inBridge = bridge + ports("ether3", "ether4");
    const inLag = bridge + lag("ether3,ether4") + ports("lag-1");
    expect(sends(inLag, inBridge)).toEqual([
        "/interface bridge port remove [ find interface=ether3 ]",
        "/interface bridge port remove [ find interface=ether4 ]",
        "/interface bonding add mode=802.3ad name=lag-1 slaves=ether3,ether4",
        "/interface bridge port add bridge=bridge interface=lag-1",
    ]);
    expect(sends(inBridge, inLag)).toEqual([
        "/interface bridge port add bridge=bridge interface=ether3",
        "/interface bridge port add bridge=bridge interface=ether4",
        "/interface bridge port remove [ find interface=lag-1 ]",
        "/interface bonding remove [ find name=lag-1 ]",
    ]);

    const oneInLag = bridge + lag("ether3") + ports("lag-1", "ether4");
    expect(sends(inLag, oneInLag)).toEqual([
        "/interface bridge port remove [ find interface=ether4 ]",
        "/interface bonding set [ find name=lag-1 ] slaves=ether3,ether4",
    ]);
    expect(sends(oneInLag, inLag)).toEqual([
        "/interface bonding set [ find name=lag-1 ] slaves=ether3",
        "/interface bridge port add bridge=bridge interface=ether4",
    ]);
});

test("A port that a VRF releases goes into a bridge or a LAG only after the VRF steps", () => {
    const bridge = "/interface bridge\nadd name=bridge vlan-filtering=yes\n";
    const lag = (slaves: string) => `/interface bonding\nadd mode=802.3ad name=lag-1 slaves=${slaves}\n`;
    const vrf = (interfaces: string) => `/ip vrf\nadd interfaces=${interfaces} name=lab\n`;
    const plan = (desired: string, current: string) => Platforms.get("routeros").plan(desired, current, { secrets: false, rollback: 10 });
    const sends = (desired: string, current: string) => plan(desired, current).steps.flatMap((step) => step.send);

    const address = "/ip address\nadd address=192.0.2.5/30 interface=ether3\n";
    const access = `${bridge}/interface bridge port\nadd bridge=bridge interface=ether3 pvid=200\n`;
    expect(sends(access, bridge + vrf("ether3") + address)).toEqual([
        '/ip address remove [ find address="192.0.2.5/30" and !dynamic ]',
        "/ip vrf remove [ find name=lab ]",
        "/interface bridge port add bridge=bridge interface=ether3 pvid=200",
    ]);

    expect(sends(lag("ether3,ether5") + vrf("ether4"), vrf("ether3,ether4"))).toEqual([
        "/interface bonding add mode=802.3ad name=lag-1 slaves=ether5",
        "/ip vrf set [ find name=lab ] interfaces=ether4",
        "/interface bonding set [ find name=lag-1 ] slaves=ether3,ether5",
    ]);

    expect(sends(lag("ether3"), lag("ether5") + vrf("ether3"))).toEqual([
        "/ip vrf remove [ find name=lab ]",
        "/interface bonding set [ find name=lag-1 ] slaves=ether3",
    ]);

    expect(plan(lag("ether3"), vrf("ether3")).problems).toEqual([
        "/interface bonding lag-1: The VRF must release each member of this LAG, ether3, but a VRF does not release a LAG member. First apply with these ports out of the VRF and out of the LAG. Then apply with the LAG.",
    ]);
});

test("An IPv6 virtual router address goes on its VRRP interface as a /128 that the router does not advertise as a prefix", () => {
    const vrrp: Vrrp[] = [{ id: 10, address: "2001:db8:10::1", priority: 120 }];
    const device: Device = {
        ...router,
        interfaces: { ...router.interfaces, ethernet: { "sfp-3": { addresses: ["2001:db8:10::2/64"], vrrp } } },
    };
    const platform = Platforms.get("routeros");
    const desired = platform.render(device);

    expect(desired).toContain("v3-protocol=ipv6");
    expect(desired).toContain('add address=2001:db8:10::1/128 advertise=no comment="VRRP 10 on sfp28-3" interface=sfp28-3-vrrp10');
    expect(platform.plan(desired, desired, { secrets: false, rollback: 10 }).steps).toEqual([]);
});

test("If the device has a property with an unknown default, the plan does not change it and tells the user", () => {
    const current = "/interface gre\nadd keepalive=10s,10 name=tunnel";
    const plan = Platforms.get("routeros").plan("/interface gre\nadd name=tunnel", current, { secrets: false, rollback: 10 });

    expect(plan.steps).toEqual([]);
    expect(plan.problems).toEqual([
        '/interface gre {"name":"tunnel"}: The device has keepalive=10s,10, and Circuit does not know the default of this property. Add the default to DEFAULTS.',
    ]);
});

test("If the device has two entries with one identity, the plan tells the user to remove one", () => {
    const vteps = "/interface vxlan vteps\nadd interface=lab remote-ip=192.0.2.9";
    const plan = Platforms.get("routeros").plan(vteps, `${vteps}\nadd interface=lab remote-ip=192.0.2.9`, { secrets: false, rollback: 10 });

    expect(plan.steps).toEqual([]);
    expect(plan.problems).toEqual([
        '/interface vxlan vteps: Two entries have the same {"interface":"lab","remote-ip":"192.0.2.9"}. Thus Circuit cannot select only one of them. Remove one of them on the device.',
    ]);
});
