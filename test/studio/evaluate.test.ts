import { describe, expect, test } from "bun:test";
import type { Device } from "../../src/model";
import { Evaluate } from "../../src/studio/app/src/lib/evaluate";
import type { Route } from "../../src/studio/app/src/lib/evaluate";

const base = {
    site: "dc-1",
    platform: "routeros",
    model: "CCR2216-1G-12XS-2XQ",
    connection: { host: "192.0.2.254", user: "operator" },
};

const router = {
    ...base,
    name: "edge-01",
    firewall: {
        address_sets: { management: ["198.51.100.0/24"], v6: ["2001:db8::/32"] },
        filter: {
            input: {
                default_action: "drop",
                rules: [
                    { description: "Replies", if: { connection_state: ["established", "related"] }, then: "accept" },
                    { description: "Ping", if: { protocol: "icmp" }, then: "accept" },
                    { description: "Management", if: { src_address_set: "management", protocol: "tcp", dst_port: 22 }, then: "accept" },
                    { description: "BGP", if: { src: "203.0.113.1", protocol: "tcp", dst_port: 179 }, then: "accept" },
                ],
            },
            forward: {
                rules: [
                    { if: { protocol: "tcp", tcp_flags: { set: ["fin", "syn"] } }, then: "drop" },
                    { if: { in_interface: "sfp-1", dst: "192.0.2.0/24", dst_port: { min: 80, max: 443 } }, then: "reject" },
                ],
            },
        },
    },
    routing: {
        prefix_sets: {
            ours: { prefixes: ["192.0.2.0/24", "2001:db8::/32"] },
            customer: { source: { registry: "ripe-stat", query: "AS64501", family: "ipv4" } },
        },
        policies: {
            sanity: [
                { description: "IPv4 longer than /24", if: { family: "ipv4", prefix_length: { min: 25 } }, then: "reject" },
                { description: "RPKI invalid", if: { rpki: "invalid" }, then: "reject" },
            ],
            tag: [{ set: { add_standard_communities: ["64500:100"] } }],
            "transit-import": [
                { call: "sanity" },
                { call: "tag" },
                { if: { prefix_set: "ours" }, then: "reject" },
                { if: { standard_community: "64500:100", as_path_length: { max: 3 } }, set: { local_pref: 200 }, then: "accept" },
                { set: { local_pref: 100, remove_standard_communities: ["64500:*"] } },
            ],
            "customer-import": [{ if: { prefix_set: "customer" }, then: "accept" }],
            "as-paths": [
                { if: { as_path_contains: [23456, { min: 64512, max: 65534 }] }, then: "reject" },
                { if: { first_as: 64496, origin_as: [64501, { min: 64502, max: 64505 }] }, then: "accept" },
                { if: { large_community: ["64500:1:*", "64500:2:6939"] }, then: "accept" },
            ],
            loop: [{ call: "loop" }, { then: "accept" }],
        },
    },
} as unknown as Device;

const route = (prefix: string, more: Partial<Route> = {}): Route => ({
    prefix,
    communities: [],
    largeCommunities: [],
    inRegistrySets: [],
    ...more,
});

describe("a packet through a filter chain", () => {
    test("the first rule that matches gives the result", () => {
        const result = Evaluate.firewall(router, "input", { protocol: "icmp", src: "203.0.113.9", state: "established" });
        expect(result.verdict).toBe("accept");
        expect(result.by).toBe("rule 1");
        expect(result.steps).toHaveLength(1);
    });

    test("a rule that does not match gives the cause, and the next rule follows", () => {
        const result = Evaluate.firewall(router, "input", {
            protocol: "tcp",
            src: "198.51.100.7",
            dst: "192.0.2.10",
            dstPort: 22,
            state: "new",
        });
        expect(result.verdict).toBe("accept");
        expect(result.by).toBe("rule 3");
        expect(result.steps[0]!.check).toEqual({ answer: "no", why: ["The rule is for established or related packets."] });
        expect(result.steps[1]!.check.why).toEqual(["The rule is for icmp."]);
    });

    test("if no rule matches, the default_action of the chain gives the result", () => {
        const result = Evaluate.firewall(router, "input", { protocol: "udp", src: "198.51.100.7", dstPort: 53, state: "new" });
        expect(result.verdict).toBe("drop");
        expect(result.by).toBe("the default_action of the chain");
        expect(result.steps).toHaveLength(4);
    });

    test("a chain without a default_action accepts the packet", () => {
        const result = Evaluate.firewall(router, "forward", {
            protocol: "udp",
            src: "198.51.100.7",
            dst: "203.0.113.5",
            inInterface: "mgmt-1",
        });
        expect(result.verdict).toBe("accept");
        expect(result.by).toContain("without a default_action");
    });

    test("a device without the chain accepts all packets", () => {
        expect(Evaluate.firewall(router, "output", { protocol: "tcp" }).verdict).toBe("accept");
    });

    test("Studio stops at a rule that uses a missing value, and tells which value is missing", () => {
        const result = Evaluate.firewall(router, "input", { protocol: "tcp", src: "198.51.100.7" });
        expect(result.verdict).toBeUndefined();
        expect(result.by).toBe("rule 1");
        expect(result.needs).toEqual(["the connection state"]);
    });

    test("a rule for TCP does not match a UDP packet, although the port is unknown", () => {
        const result = Evaluate.firewall(router, "input", { protocol: "udp", src: "198.51.100.7", state: "new" });
        expect(result.steps[2]!.check.answer).toBe("no");
        expect(result.verdict).toBe("drop");
    });

    test("a rule matches the TCP flags, a range of ports, and the input interface", () => {
        const flags = Evaluate.firewall(router, "forward", { protocol: "tcp", flags: ["fin", "syn"] });
        expect(flags.verdict).toBe("drop");

        const range = Evaluate.firewall(router, "forward", {
            protocol: "tcp",
            flags: ["syn"],
            inInterface: "sfp-1",
            dst: "192.0.2.80",
            dstPort: 443,
        });
        expect(range.verdict).toBe("reject");
        expect(range.by).toBe("rule 2");

        const elsewhere = Evaluate.firewall(router, "forward", {
            protocol: "tcp",
            flags: ["syn"],
            inInterface: "sfp-2",
            dst: "192.0.2.80",
            dstPort: 443,
        });
        expect(elsewhere.steps[1]!.check.why).toEqual(["The input interface in the rule is sfp-1."]);
    });

    test("Studio does not know the addresses in an external set, thus it stops at the rule", () => {
        const device = {
            ...base,
            name: "edge-02",
            firewall: {
                address_sets: { blocklist: "external" },
                filter: { input: { rules: [{ if: { src_address_set: "blocklist" }, then: "drop" }] } },
            },
        } as unknown as Device;
        const result = Evaluate.firewall(device, "input", { src: "198.51.100.7" });
        expect(result.verdict).toBeUndefined();
        expect(result.needs).toEqual(["the members of blocklist, which only the device knows"]);
    });

    test("a rule with ports does not match a protocol without ports", () => {
        const result = Evaluate.firewall(router, "forward", { protocol: "gre", dst: "192.0.2.5", inInterface: "sfp-1" });
        expect(result.steps[1]!.check.why).toEqual(["The rule has ports, which only TCP and UDP have."]);
    });

    test("the table tells the result of each rule in words", () => {
        expect(Evaluate.textOf({ answer: "yes", why: [] })).toBe("Yes.");
        expect(Evaluate.textOf({ answer: "no", why: ["The rule is for icmp."] })).toBe("No. The rule is for icmp.");
        expect(Evaluate.textOf({ answer: "unknown", why: ["the protocol"] })).toBe("This data is missing: the protocol.");
        expect(Evaluate.textOf(undefined)).toBe("");
    });

    test("a rule with addresses of one family does not match the other family", () => {
        const result = Evaluate.firewall(router, "input", { family: "ipv6", protocol: "tcp", state: "new", dstPort: 179 });
        expect(result.steps[3]!.check).toEqual({ answer: "no", why: ["The addresses in the rule are ipv4."] });
    });
});

describe("a filter rule and the values of the packet", () => {
    const checkOf = (match: object, packet: Parameters<typeof Evaluate.firewall>[2], more: object = {}) => {
        const device = { ...base, name: "edge-03", firewall: { filter: { input: { rules: [{ if: match, then: "drop" }] } }, ...more } };
        return Evaluate.firewall(device as unknown as Device, "input", packet).steps[0]!.check;
    };

    test("the family comes from the packet, or from one of its addresses", () => {
        expect(checkOf({ family: "ipv6" }, { src: "2001:db8::7" })).toEqual({ answer: "yes", why: [] });
        expect(checkOf({ family: "ipv6" }, { dst: "192.0.2.1" })).toEqual({ answer: "no", why: ["The rule is for ipv6 only."] });
        expect(checkOf({ family: "ipv6" }, {})).toEqual({ answer: "unknown", why: ["the family"] });
    });

    test("each value that the user did not give is in the list of missing data", () => {
        const match = { protocol: "tcp", in_interface_set: "wan", dst_port: 22, src_address_set: "office" };
        const sets = { interface_sets: { wan: ["sfp-1", "sfp-2"] }, address_sets: { office: ["198.51.100.0/24"] } };
        expect(checkOf(match, {}, sets)).toEqual({
            answer: "unknown",
            why: ["the protocol", "the source address", "the destination port", "the input interface"],
        });
        expect(checkOf(match, { protocol: "tcp", src: "198.51.100.7", dstPort: 22, inInterface: "sfp-2" }, sets).answer).toBe("yes");
    });

    test("a rule matches a connection by its translation", () => {
        const match = { connection_nat_state: ["dstnat"] };
        expect(checkOf(match, { nat: "both" }).answer).toBe("yes");
        expect(checkOf(match, { nat: "dstnat" }).answer).toBe("yes");
        expect(checkOf(match, { nat: "srcnat" })).toEqual({ answer: "no", why: ["The rule is for connections with dstnat."] });
        expect(checkOf(match, { nat: "none" }).answer).toBe("no");
        expect(checkOf(match, {})).toEqual({ answer: "unknown", why: ["the translation of the connection"] });
    });

    test("a rule with TCP flags matches only a TCP packet with these flags", () => {
        const match = { tcp_flags: { set: ["syn"], unset: ["ack"] } };
        expect(checkOf(match, { protocol: "tcp", flags: ["syn"] }).answer).toBe("yes");
        expect(checkOf(match, { protocol: "tcp", flags: ["syn", "ack"] }).why).toEqual([
            "The rule is for packets with syn set and ack not set.",
        ]);
        expect(checkOf(match, { protocol: "udp" }).why).toEqual(["The rule has TCP flags, which only TCP has."]);
        expect(checkOf(match, { protocol: "tcp" })).toEqual({ answer: "unknown", why: ["the TCP flags"] });
    });
});

describe("a route through a route policy", () => {
    test("if a rule calls a policy that rejects the route, the policy rejects the route", () => {
        const result = Evaluate.policy(router, "transit-import", route("198.51.100.128/25", { rpki: "valid" }));
        expect(result.decision).toBe("reject");
        expect(result.by).toBe("rule 1 of sanity");
        expect(result.steps.map((step) => [step.policy, step.depth])).toEqual([
            ["transit-import", 0],
            ["sanity", 1],
        ]);
    });

    test("if a rule calls a policy that gives no result, the next rule follows, and the route keeps the changes", () => {
        const result = Evaluate.policy(router, "transit-import", route("198.51.100.0/24", { rpki: "valid", asPath: [6939, 64501] }));
        expect(result.decision).toBe("accept");
        expect(result.by).toBe("rule 4 of transit-import");
        expect(result.attributes.localPref).toBe(200);
        expect(result.attributes.communities).toEqual(["64500:100"]);
        expect(result.steps.find((step) => step.policy === "tag")!.changed).toEqual(["communities added: 64500:100"]);
    });

    test("a prefix set contains a route to one of its prefixes, or to a part of one", () => {
        const result = Evaluate.policy(router, "transit-import", route("192.0.2.0/24", { rpki: "not-found" }));
        expect(result.decision).toBe("reject");
        expect(result.by).toBe("rule 3 of transit-import");

        const inside = Evaluate.policy(router, "transit-import", route("2001:db8:100::/48", { rpki: "valid" }));
        expect(inside.by).toBe("rule 3 of transit-import");
    });

    test("the policy rejects a route that no rule accepts, and the last rule can change the route", () => {
        const result = Evaluate.policy(
            router,
            "transit-import",
            route("198.51.100.0/24", { rpki: "valid", asPath: [6939, 174, 3356, 64501] })
        );
        expect(result.decision).toBe("reject");
        expect(result.by).toBe("no rule accepts the route");
        expect(result.attributes.localPref).toBe(100);
        expect(result.attributes.communities).toEqual([]);
    });

    test("Studio stops at a rule that uses a missing value, and tells which value is missing", () => {
        const result = Evaluate.policy(router, "transit-import", route("198.51.100.0/24"));
        expect(result.decision).toBeUndefined();
        expect(result.by).toBe("rule 2 of sanity");
        expect(result.needs).toEqual(["the RPKI state"]);

        const path = Evaluate.policy(router, "transit-import", route("198.51.100.0/24", { rpki: "valid" }));
        expect(path.needs).toEqual(["the AS path"]);
    });

    test("a prefix set from a registry contains the route only if the user selects the set", () => {
        expect(Evaluate.policy(router, "customer-import", route("198.51.100.0/24")).decision).toBe("reject");
        expect(Evaluate.policy(router, "customer-import", route("198.51.100.0/24", { inRegistrySets: ["customer"] })).decision).toBe(
            "accept"
        );
    });

    test("a rule matches an AS in the path, the first AS, and the origin AS with a number or a range", () => {
        const at = (asPath: number[], largeCommunities: string[] = []) =>
            Evaluate.policy(router, "as-paths", route("198.51.100.0/24", { asPath, largeCommunities })).by;

        expect(at([64496, 65000, 64501])).toBe("rule 1 of as-paths");
        expect(at([64496, 174, 64503])).toBe("rule 2 of as-paths");
        expect(at([174, 64503])).toBe("no rule accepts the route");
        expect(at([174], ["64500:1:7"])).toBe("rule 3 of as-paths");
        expect(Evaluate.policy(router, "as-paths", route("198.51.100.0/24")).needs).toEqual(["the AS path"]);
    });

    test("Studio runs a policy one time if the policy calls the same policy", () => {
        const result = Evaluate.policy(router, "loop", route("198.51.100.0/24"));
        expect(result.decision).toBe("accept");
        expect(result.steps[0]!.note).toBe("The policy calls loop again. Studio does not run it again.");
    });

    test("a rule for one prefix does not match a longer prefix", () => {
        const device = { ...base, name: "edge-03", routing: { policies: { one: [{ if: { prefix: "192.0.2.0/24" }, then: "accept" }] } } };
        const through = (prefix: string) => Evaluate.policy(device as unknown as Device, "one", route(prefix));
        expect(through("192.0.2.0/24").decision).toBe("accept");
        expect(through("192.0.2.0/25").steps[0]!.check!.why).toEqual(["The rule is only for the prefix 192.0.2.0/24."]);
    });

    test("a rule has a minimum length of the AS path", () => {
        const policies = { long: [{ if: { as_path_length: { min: 3 } }, then: "reject" }, { then: "accept" }] };
        const device = { ...base, name: "edge-03", routing: { policies } } as unknown as Device;
        const short = Evaluate.policy(device, "long", route("198.51.100.0/24", { asPath: [6939, 64501] }));
        expect(short.decision).toBe("accept");
        expect(short.steps[0]!.check!.why).toEqual(["The minimum length of the AS path in the rule is 3."]);
        expect(Evaluate.policy(device, "long", route("198.51.100.0/24", { asPath: [6939, 174, 64501] })).decision).toBe("reject");
    });

    test("the table shows each change that a rule makes to the route", () => {
        const set = {
            med: 50,
            prepend: 2,
            standard_communities: ["64500:1"],
            add_large_communities: ["64500:1:7"],
            next_hop: "192.0.2.66",
            preferred_source: "192.0.2.1",
            blackhole: true,
        };
        const policies = { change: [{ set: { prepend: 1 } }, { set, then: "accept" }] };
        const device = { ...base, name: "edge-03", routing: { policies } } as unknown as Device;
        const { steps, attributes } = Evaluate.policy(device, "change", route("198.51.100.0/24", { communities: ["64501:9"] }));
        expect(steps[0]!.changed).toEqual(["add our AS number 1 time (total: 1)"]);
        expect(steps[1]!.changed).toEqual([
            "med 50",
            "add our AS number 2 times (total: 3)",
            "communities replaced: 64500:1",
            "large communities added: 64500:1:7",
            "next_hop 192.0.2.66",
            "preferred_source 192.0.2.1",
            Evaluate.BLACKHOLE,
        ]);
        expect(attributes).toEqual({
            med: 50,
            prepend: 3,
            communities: ["64500:1"],
            largeCommunities: ["64500:1:7"],
            nextHop: "192.0.2.66",
            preferredSource: "192.0.2.1",
            blackhole: true,
        });
    });

    test("if the device does not have a policy that a rule calls, the next rule follows", () => {
        const policies = { caller: [{ call: "gone" }, { then: "accept" }] };
        const device = { ...base, name: "edge-03", routing: { policies } } as unknown as Device;
        const result = Evaluate.policy(device, "caller", route("198.51.100.0/24"));
        expect(result.decision).toBe("accept");
        expect(result.steps[0]!.note).toBe("The device has no policy gone.");
    });

    test("the policies that a session uses come first in the list", () => {
        const data = {
            sessions: [{ device: "edge-01", name: "he", address: "203.0.113.1", import: "transit-import", export: "customer-import" }],
        } as never;
        const listed = Evaluate.policiesOf(data, router);
        expect(listed.slice(0, 2)).toEqual([
            { policy: "transit-import", users: ["import of he"] },
            { policy: "customer-import", users: ["export of he"] },
        ]);
        expect(listed.find((entry) => entry.policy === "sanity")!.users).toEqual([]);
    });
});
