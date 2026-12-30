import { expect, test } from "bun:test";
import { Derive } from "../../src/core/derive";
import type { Device, Rate, RouteMatch } from "../../src/model";

type Routing = NonNullable<Device["routing"]>;

function router(
    bgp: Pick<NonNullable<Routing["bgp"]>, "neighbors" | "neighbor_groups" | "aggregates">,
    policies: Routing["policies"]
): Device {
    return {
        name: "edge-01",
        site: "lab",
        platform: "routeros",
        model: "CHR",
        connection: { host: "192.0.2.10", user: "operator" },
        routing: {
            prefix_sets: { ours: { prefixes: { v4: "198.51.100.0/24", v6: "2001:db8:100::/48" } } },
            policies,
            bgp: { asn: 64500, originated_prefixes: ["198.51.100.0/24", "2001:db8:100::/48"], ...bgp },
        },
    };
}

const OURS = { if: { prefix_set: "ours" }, then: "accept" } as const;
const NOTHING_ELSE = { then: "reject" } as const;

test("a neighbor receives the routes that its export accepts, in the families of its session, and no routes without an export", () => {
    const device = router(
        {
            neighbor_groups: { "route-servers": { address_families: ["ipv4", "ipv6"], export_policy: "exchange-export" } },
            neighbors: {
                "hurricane-electric": { address: "203.0.113.1", remote_as: 6939, export_policy: "export" },
                "de-cix-rs": { address: "192.0.2.1", neighbor_group: "route-servers" },
                "no-export": { address: "192.0.2.5", remote_as: 64501 },
            },
        },
        {
            export: [OURS, NOTHING_ELSE],
            "exchange-export": [{ if: { family: "ipv4" }, then: "reject" }, { call: "export" }],
        }
    );

    expect(Derive.announcements(device)).toEqual([
        { neighbor: "hurricane-electric", prefix: "198.51.100.0/24" },
        { neighbor: "de-cix-rs", prefix: "2001:db8:100::/48" },
    ]);
});

test("`send_default_route` sends a default route in each family, although the export does not accept it", () => {
    const device = router(
        {
            neighbors: {
                customer: {
                    address: "192.0.2.2",
                    remote_as: 64501,
                    address_families: ["ipv4", "ipv6"],
                    export_policy: "none",
                    send_default_route: true,
                },
            },
        },
        { none: [NOTHING_ELSE] }
    );

    expect(Derive.announcements(device)).toEqual([
        { neighbor: "customer", prefix: "0.0.0.0/0" },
        { neighbor: "customer", prefix: "::/0" },
    ]);
});

test("a community rule before the accept does not match a route without communities, until a rule adds one", () => {
    const requests = [
        { if: { large_community: "64500:1:0" }, then: "reject" },
        { if: { standard_community: "64500:*" }, then: "reject" },
        { set: { remove_large_communities: ["64500:*:*"] } },
    ] as const;
    const tagged = [{ set: { add_large_communities: ["64500:2:1"] } }, ...requests] as const;
    const device = router(
        {
            neighbors: {
                plain: { address: "203.0.113.1", remote_as: 6939, export_policy: "requests" },
                tagged: { address: "192.0.2.1", remote_as: 64501, export_policy: "tagged" },
            },
        },
        { requests: [...requests, OURS, NOTHING_ELSE], tagged: [...tagged, OURS, NOTHING_ELSE] }
    );

    expect(Derive.announcements(device)).toEqual([{ neighbor: "plain", prefix: "198.51.100.0/24" }]);
    expect(Derive.exportOf(device, "tagged", "198.51.100.0/24", "originated")).toBe("unknown");
});

test("when the config cannot give the result of an export, the export sends no route that a check can wait for", () => {
    const device = router(
        { neighbors: { transit: { address: "203.0.113.1", remote_as: 6939, export_policy: "export" } } },
        {
            export: [{ if: { as_path_length: { max: 0 } }, then: "accept" }, { if: { rpki: "valid" }, then: "accept" }, NOTHING_ELSE],
        }
    );

    expect(Derive.exportOf(device, "export", "198.51.100.0/24", "originated")).toBe("unknown");
    expect(Derive.announcements(device)).toEqual([]);
});

test("the device sends an aggregate that the export accepts, and `summary_only` stops the prefixes in the aggregate", () => {
    const device = router(
        {
            aggregates: [{ prefix: "2001:db8::/32", summary_only: true }],
            neighbors: {
                transit: { address: "203.0.113.1", remote_as: 6939, address_families: ["ipv4", "ipv6"], export_policy: "export" },
            },
        },
        { export: [{ if: { prefix_length: { max: 32 } }, then: "accept" }, NOTHING_ELSE] }
    );

    expect(Derive.announcements(device)).toEqual([
        { neighbor: "transit", prefix: "198.51.100.0/24" },
        { neighbor: "transit", prefix: "2001:db8::/32" },
    ]);
});

test("an address shares a network of its VRF, as a peer address does, and the result is unknown with a DHCP client", () => {
    const base = router({}, {});
    const device: Device = {
        ...base,
        interfaces: {
            ethernet: {
                "virtual-1": { addresses: [{ address: "192.0.2.1/32", peer_address: "192.0.2.9" }, "2001:db8::1/64"] },
                "virtual-2": { dhcp_client: {}, vrf: "isp" },
            },
        },
        routing: { ...base.routing, vrfs: { isp: {} } },
    };

    expect(Derive.sharesNetwork(device, "192.0.2.9", undefined)).toBe(true);
    expect(Derive.sharesNetwork(device, "2001:db8::2", undefined)).toBe(true);
    expect(Derive.sharesNetwork(device, "192.0.2.2", undefined)).toBe(false);
    expect(Derive.sharesNetwork(device, "fe80::2%virtual-2", "isp")).toBe(true);
    expect(Derive.sharesNetwork(device, "192.0.2.9", "isp")).toBeUndefined();
    expect(Derive.sharesNetwork(device, "2001:db8::2", "isp")).toBe(false);
});

test("a pool gives each address the same number of subscribers, in sequence, and each subscriber gets the next port block from 1024", () => {
    const addresses = Derive.poolAddresses({
        if: { src: "100.64.0.0/22" },
        then: "snat",
        to_pool: "198.51.100.0/27",
        port_allocation: "deterministic",
        port_set_size: 2016,
    });

    expect(addresses).toHaveLength(32);
    expect(addresses.every(({ blocks }) => blocks.length === 32)).toBe(true);
    expect(addresses[0]!.subscribers).toBe("100.64.0.0/27");
    expect(addresses[0]!.blocks.slice(0, 2)).toEqual([
        { subscriber: "100.64.0.0", ports: { min: 1024, max: 3039 } },
        { subscriber: "100.64.0.1", ports: { min: 3040, max: 5055 } },
    ]);
    expect(addresses[0]!.blocks.at(-1)).toEqual({ subscriber: "100.64.0.31", ports: { min: 63520, max: 65535 } });
    expect(addresses[31]).toMatchObject({ address: "198.51.100.31", subscribers: "100.64.3.224/27" });
    expect(addresses[31]!.blocks.at(-1)).toEqual({ subscriber: "100.64.3.255", ports: { min: 63520, max: 65535 } });
});

test("a rule for one family or one range of prefix lengths matches only the routes of that family or range", () => {
    const announced = (match: RouteMatch) =>
        Derive.announcements(
            router(
                {
                    neighbors: {
                        far: { address: "192.0.2.1", remote_as: 64501, address_families: ["ipv4", "ipv6"], export_policy: "export" },
                    },
                },
                { export: [{ if: match, then: "accept" }] }
            )
        ).map((announcement) => announcement.prefix);

    expect(announced({ family: "ipv6" })).toEqual(["2001:db8:100::/48"]);
    expect(announced({ prefix_length: { max: 24 } })).toEqual(["198.51.100.0/24"]);
    expect(announced({ prefix_length: { min: 25 } })).toEqual(["2001:db8:100::/48"]);
});

test("a platform rejects each field of a feature that its adapter does not have", () => {
    const device: Device = {
        ...router({}, {}),
        interfaces: {
            ethernet: { ether1: { urpf: { ipv4: "strict" }, scheduler: "uplink", qos_trust: ["dscp"] } },
        },
        qos: {
            classes: { voice: { dscp: ["ef"] } },
            default_class: "voice",
            schedulers: { uplink: { queues: [{ class: "voice", share: 100 }] } },
            marking: [{ then: { class: "voice" } }],
        },
        routing: {
            ospf: { areas: { "0.0.0.0": { interfaces: { ether1: { network: "non-broadcast", neighbors: ["192.0.2.2"] } } } } },
            bgp: { asn: 64500, neighbor_groups: { transit: { routing_table: "isp" } } },
        },
    };
    const notBuilt = "Circuit does not have this for this platform. Remove it.";
    const untested = "This is not tested on a device of this platform. Remove it.";
    const area = "routing.ospf.areas.0.0.0.0.interfaces.ether1";

    expect(Derive.unbuilt(device)).toEqual([
        `interfaces.ethernet.ether1.urpf: ${notBuilt}`,
        `qos.marking: ${notBuilt}`,
        `qos.classes: ${notBuilt}`,
        `qos.default_class: ${notBuilt}`,
        `qos.schedulers: ${notBuilt}`,
        `interfaces.ethernet.ether1.scheduler: ${notBuilt}`,
        `interfaces.ethernet.ether1.qos_trust: ${notBuilt}`,
        `${area}.network non-broadcast: ${untested}`,
        `${area}.neighbors: ${untested}`,
    ]);
    expect(Derive.unbuilt(device, ["urpf", "marking", "queues", "qos-trust", "ospf-unicast-links"])).toEqual([
        `qos.marking[0].then.class: ${notBuilt}`,
    ]);
    expect(Derive.untested(device)).toEqual([`routing.bgp.neighbor_groups.transit.routing_table: ${untested}`]);
});

test("`Derive.bitsPerSecond` gives the exact number of bits, and an integer only for a rate without a part of a bit", () => {
    const rates: [Rate, number][] = [
        ["64k", 64_000],
        ["1.001M", 1_001_000],
        ["4.35M", 4_350_000],
        ["0.067G", 67_000_000],
        ["2.3G", 2_300_000_000],
        ["1.000000001G", 1_000_000_001],
        ["1.0005k", 1000.5],
        ["0.0001k", 0.1],
    ];

    expect(rates.map(([rate]) => Derive.bitsPerSecond(rate))).toEqual(rates.map(([, bits]) => bits));

    const steps = Array.from({ length: 9999 }, (_, index) => index + 1);
    expect(steps.filter((step) => Derive.bitsPerSecond(`${step / 1000}M`) !== step * 1000)).toEqual([]);
});
