import { expect, test } from "bun:test";
import type { Device } from "../../src/model";
import { EosPolicies } from "../../src/platforms/eos/policies";

// Terramix is a customer of our network, AS64500. The wrongdoers are AS64496 to AS64511.
const device = (routing: Device["routing"]) =>
    ({ name: "lab-7060", site: "lab", platform: "eos", model: "DCS-7060CX-32S", routing }) as Device;

const prefixSets = {
    bogons: { prefixes: ["192.0.2.0/24", "2001:db8::/32", "198.51.100.0/24"] },
    terramix: { prefixes: { office: "203.0.113.0/24" } },
} as const;

test("a device with no policy or prefix set renders nothing", () => {
    expect(EosPolicies.lines(device({ bgp: { asn: 64500 } }))).toEqual([]);
});

test("a prefix set is a list for each family, and each prefix matches itself and the prefixes inside it", () => {
    expect(EosPolicies.lines(device({ prefix_sets: prefixSets }))).toEqual([
        "ip prefix-list bogons",
        "   seq 10 permit 192.0.2.0/24 le 32",
        "   seq 20 permit 198.51.100.0/24 le 32",
        "ipv6 prefix-list bogons",
        "   seq 10 permit 2001:db8::/32 le 128",
        "ip prefix-list terramix",
        "   seq 10 permit 203.0.113.0/24 le 32",
    ]);
});

test("a rule on a set of both families is a statement for each family, as two match lines in one would never both hold", () => {
    const lines = EosPolicies.lines(
        device({
            prefix_sets: prefixSets,
            policies: { "customer-in": [{ description: "No bogons", if: { prefix_set: "bogons" }, then: "reject" }, { then: "accept" }] },
        })
    );

    expect(lines.slice(lines.indexOf("route-map customer-in deny 10"))).toEqual([
        "route-map customer-in deny 10",
        "   description No bogons",
        "   match ip address prefix-list bogons",
        "route-map customer-in deny 11",
        "   description No bogons",
        "   match ipv6 address prefix-list bogons",
        "route-map customer-in permit 20",
    ]);
});

test("a rule on a set that holds one family is one statement, and a rule for the other family is refused as one no route meets", () => {
    const routing = {
        prefix_sets: { terramix: prefixSets.terramix },
        policies: {
            "customer-in": [{ if: { prefix_set: "terramix" }, then: "accept" }],
            wrong: [{ if: { prefix_set: "terramix", family: "ipv6" }, then: "accept" }],
        },
    } as const;

    expect(EosPolicies.lines(device(routing)).filter((line) => line.startsWith("route-map customer-in"))).toEqual([
        "route-map customer-in permit 10",
    ]);
    expect(EosPolicies.refused(device(routing)).map((text) => text.split(", ")[0])).toEqual(["routing.policies.wrong[0].if"]);
});

test("a rule without then lets the route go on, and a policy that does so ends in a statement that denies the rest", () => {
    const lines = EosPolicies.lines(
        device({
            policies: {
                "transit-in": [
                    { if: { prefix: "192.0.2.0/24" }, set: { local_pref: 200 } },
                    { if: { prefix: "198.51.100.0/24" }, then: "accept" },
                ],
            },
        })
    );

    expect(lines.slice(lines.indexOf("route-map transit-in permit 10"))).toEqual([
        "route-map transit-in permit 10",
        "   match ip address prefix-list transit-in-10-prefix",
        "   set local-preference 200",
        "   continue 20",
        "route-map transit-in permit 20",
        "   match ip address prefix-list transit-in-20-prefix",
        "route-map transit-in deny 30",
    ]);
});

test("a last rule that only changes the route still ends in the denying statement, as Circuit rejects what no rule accepts", () => {
    expect(EosPolicies.lines(device({ policies: { lonely: [{ set: { med: 5 } }] } }))).toEqual([
        "route-map lonely permit 10",
        "   set metric 5",
        "   continue 20",
        "route-map lonely deny 20",
    ]);
});

test("a policy without a rule denies every route, and a route-map never stays empty", () => {
    expect(EosPolicies.lines(device({ policies: { none: [] } }))).toEqual(["route-map none deny 10"]);
});

test("a rejected route changes nothing, so a deny statement holds no set line", () => {
    const lines = EosPolicies.lines(
        device({ policies: { drop: [{ if: { prefix: "192.0.2.0/24" }, set: { local_pref: 50 }, then: "reject" }] } })
    );

    expect(lines.filter((line) => line.includes("set "))).toEqual([]);
    expect(lines).toContain("route-map drop deny 10");
});

test("prefix lengths and a prefix set are one list with the lengths inside each prefix, and a prefix shorter than the range drops out", () => {
    const lines = EosPolicies.lines(
        device({
            prefix_sets: { customers: { prefixes: ["203.0.113.0/24", "198.51.100.0/26", "10.0.0.0/8"] } },
            policies: { "customer-in": [{ if: { prefix_set: "customers", prefix_length: { min: 25, max: 28 } }, then: "accept" }] },
        })
    );

    expect(lines).toContain("ip prefix-list customer-in-10-prefix");
    expect(lines.slice(lines.indexOf("ip prefix-list customer-in-10-prefix"), lines.indexOf("route-map customer-in permit 10"))).toEqual([
        "ip prefix-list customer-in-10-prefix",
        "   seq 10 permit 203.0.113.0/24 ge 25 le 28",
        "   seq 20 permit 198.51.100.0/26 le 28",
        "   seq 30 permit 10.0.0.0/8 ge 25 le 28",
    ]);
});

test("prefix lengths alone apply to both families, each to its own bits", () => {
    const lines = EosPolicies.lines(device({ policies: { "peer-in": [{ if: { prefix_length: { min: 8, max: 24 } }, then: "accept" }] } }));

    expect(lines).toEqual([
        "ip prefix-list peer-in-10-prefix",
        "   seq 10 permit 0.0.0.0/0 ge 8 le 24",
        "ipv6 prefix-list peer-in-10-prefix",
        "   seq 10 permit ::/0 ge 8 le 24",
        "route-map peer-in permit 10",
        "   match ip address prefix-list peer-in-10-prefix",
        "route-map peer-in permit 11",
        "   match ipv6 address prefix-list peer-in-10-prefix",
    ]);
});

test("a range of every length on every family matches every route, so it writes no list", () => {
    expect(EosPolicies.lines(device({ policies: { all: [{ if: { prefix_length: { min: 0, max: 128 } }, then: "accept" }] } }))).toEqual([
        "route-map all permit 10",
    ]);
});

test("an exact prefix outside the prefix set, or outside the length range, matches no route", () => {
    const routing = {
        prefix_sets: { terramix: prefixSets.terramix },
        policies: {
            outside: [{ if: { prefix: "192.0.2.0/24", prefix_set: "terramix" }, then: "accept" }],
            short: [{ if: { prefix: "192.0.2.0/24", prefix_length: { min: 25 } }, then: "accept" }],
            inside: [{ if: { prefix: "203.0.113.128/25", prefix_set: "terramix" }, then: "accept" }],
        },
    } as const;

    expect(EosPolicies.refused(device(routing)).map((text) => text.split(", ")[0])).toEqual([
        "routing.policies.outside[0].if",
        "routing.policies.short[0].if",
    ]);
    expect(EosPolicies.lines(device(routing))).toContain("   seq 10 permit 203.0.113.128/25");
});

test("a route with any one of several communities matches one list, and a wildcard makes the entries regular expressions", () => {
    const lines = EosPolicies.lines(
        device({
            policies: {
                "peer-in": [
                    { if: { standard_community: ["64500:100", "64500:200"] }, then: "accept" },
                    { if: { standard_community: ["64500:300", "64500:*"] }, then: "reject" },
                    { if: { large_community: "64500:1:*" }, then: "reject" },
                    { if: { large_community: ["64500:1:2"] }, then: "accept" },
                ],
            },
        })
    );

    expect(lines).toEqual([
        "ip community-list peer-in-10-community permit 64500:100",
        "ip community-list peer-in-10-community permit 64500:200",
        "ip community-list regexp peer-in-20-community permit _64500:300_",
        "ip community-list regexp peer-in-20-community permit _64500:[0-9]+_",
        "ip large-community-list regexp peer-in-30-large-community permit _64500:1:[0-9]+_",
        "ip large-community-list peer-in-40-large-community permit 64500:1:2",
        "route-map peer-in permit 10",
        "   match community peer-in-10-community",
        "route-map peer-in deny 20",
        "   match community peer-in-20-community",
        "route-map peer-in deny 30",
        "   match large-community peer-in-30-large-community",
        "route-map peer-in permit 40",
        "   match large-community peer-in-40-large-community",
    ]);
});

test("communities are replaced, added, or removed, and a removal with a wildcard goes through a list", () => {
    const lines = EosPolicies.lines(
        device({
            policies: {
                tag: [
                    { set: { standard_communities: ["64500:1"], add_standard_communities: ["64500:2", "64500:1"] } },
                    { set: { standard_communities: [] } },
                    { set: { add_large_communities: ["64500:1:7"] } },
                    { set: { remove_standard_communities: ["64500:100", "64500:200"] } },
                    {
                        set: {
                            remove_standard_communities: ["64500:*"],
                            remove_large_communities: ["64500:1:*"],
                            standard_communities: undefined,
                        },
                    },
                ],
            },
        })
    );

    expect(lines.filter((line) => line.includes("set ") || line.includes("-list"))).toEqual([
        "ip community-list regexp tag-50-remove-community permit _64500:[0-9]+_",
        "ip large-community-list regexp tag-50-remove-large-community permit _64500:1:[0-9]+_",
        "   set community 64500:1 64500:2",
        "   set community none",
        "   set large-community 64500:1:7 additive",
        "   set community 64500:100 64500:200 delete",
        "   set community community-list tag-50-remove-community delete",
        "   set large-community large-community-list tag-50-remove-large-community delete",
    ]);
});

test("a rule's AS fields are lists anchored where the field looks, and a range is digit patterns", () => {
    const lines = EosPolicies.lines(
        device({
            policies: {
                "customer-in": [
                    { if: { first_as: 64501 }, then: "accept" },
                    { if: { origin_as: [64496, { min: 64498, max: 64511 }] }, then: "reject" },
                    { if: { as_path_contains: 64511 }, then: "reject" },
                ],
            },
        })
    );

    expect(lines.filter((line) => line.startsWith("ip as-path"))).toEqual([
        "ip as-path access-list customer-in-10-as-path permit ^64501_ any",
        "ip as-path access-list customer-in-20-as-path permit _64496$ any",
        "ip as-path access-list customer-in-20-as-path permit _6449[8-9]$ any",
        "ip as-path access-list customer-in-20-as-path permit _6450[0-9]$ any",
        "ip as-path access-list customer-in-20-as-path permit _6451[0-1]$ any",
        "ip as-path access-list customer-in-30-as-path permit _64511_ any",
    ]);
    expect(lines).toContain("   match as-path customer-in-20-as-path");
});

test("the AS path length is written as EOS prints it: equal, at most, or a range up to 4000", () => {
    const lengths = [{ min: 2, max: 2 }, { max: 4 }, { min: 3 }, { min: 0, max: 6 }, { min: 2, max: 5 }, { min: 4000 }];
    const lines = EosPolicies.lines(
        device({ policies: { long: lengths.map((as_path_length) => ({ if: { as_path_length }, then: "reject" as const })) } })
    );

    expect(lines.filter((line) => line.includes("length"))).toEqual([
        "   match as-path length = 2",
        "   match as-path length <= 4",
        "   match as-path length >= 3 and <= 4000",
        "   match as-path length <= 6",
        "   match as-path length >= 2 and <= 5",
        "   match as-path length = 4000",
    ]);
});

test("local preference, metric, prepend of our own AS, and the next hop of the statement's family", () => {
    const lines = EosPolicies.lines(
        device({
            bgp: { asn: 64500 },
            policies: {
                export: [
                    {
                        if: { prefix: "2001:db8::/32" },
                        set: { local_pref: 120, med: 10, prepend: 3, next_hop: "192.0.2.1" },
                        then: "accept",
                    },
                ],
                both: [{ set: { next_hop: "2001:db8::1" }, then: "accept" }],
            },
        })
    );

    expect(lines.slice(lines.indexOf("route-map export permit 10"))).toEqual([
        "route-map export permit 10",
        "   match ipv6 address prefix-list export-10-prefix",
        "   set local-preference 120",
        "   set metric 10",
        "   set as-path prepend 64500 64500 64500",
        "route-map both permit 10",
        "   set ipv6 next-hop 2001:db8::1",
    ]);
});

test("a call is the called policy's rules in its place, and a policy that calls itself is not followed again", () => {
    const lines = EosPolicies.lines(
        device({
            policies: {
                inner: [{ if: { prefix: "192.0.2.0/24" }, then: "reject" }, { call: "outer" }],
                outer: [{ call: "inner" }, { if: { prefix: "198.51.100.0/24" }, then: "accept" }],
            },
        })
    );

    expect(lines.filter((line) => line.startsWith("route-map outer"))).toEqual(["route-map outer deny 10", "route-map outer permit 20"]);
    expect(lines.filter((line) => line.startsWith("route-map inner"))).toEqual(["route-map inner deny 10", "route-map inner permit 20"]);
});

test("a prefix set from a registry that is not fetched has no list yet, and a rule on it still matches the set's family", () => {
    const lines = EosPolicies.lines(
        device({
            prefix_sets: { novaram: { source: { registry: "ripe-stat", query: "AS64501", family: "ipv6" } } },
            policies: { "customer-in": [{ if: { prefix_set: "novaram" }, then: "accept" }] },
        })
    );

    expect(lines).toEqual(["route-map customer-in permit 10", "   match ipv6 address prefix-list novaram"]);
});

test("what EOS can't take is refused with what to write instead", () => {
    const refused = EosPolicies.refused(
        device({
            policies: {
                "bad name": [{ then: "accept" }],
                zero: [{ set: { local_pref: 0, med: 0, prepend: 1 }, then: "accept" }],
                "two-as": [{ if: { first_as: 64501, origin_as: 64502 }, then: "accept" }],
                range: [{ if: { as_path_length: { max: 4001 } }, then: "accept" }],
                change: [{ set: { add_standard_communities: ["64500:1"], remove_standard_communities: ["64500:2"] }, then: "accept" }],
                help: [{ description: "why?", then: "accept" }],
            },
        })
    ).map((text) => text.split(", ")[0]);

    expect(refused).toEqual([
        "routing.policies.bad name",
        "routing.policies.zero[0].set.local_pref",
        "routing.policies.zero[0].set.med",
        "routing.policies.zero[0].set.prepend",
        "routing.policies.two-as[0].if.origin_as with first_as",
        "routing.policies.range[0].if.as_path_length.max 4001",
        "routing.policies.change[0].set.remove_standard_communities with add_standard_communities",
        "routing.policies.help[0].description",
    ]);
});

test("a later rule that reads what an earlier one changes is refused, as EOS reads the route as it came in", () => {
    const refused = EosPolicies.refused(
        device({
            policies: {
                "peer-in": [
                    { set: { add_standard_communities: ["64500:1"] } },
                    { if: { standard_community: "64500:1" }, set: { local_pref: 200 }, then: "accept" },
                ],
                ended: [
                    { set: { add_standard_communities: ["64500:1"] }, then: "accept" },
                    { if: { standard_community: "64500:1" }, then: "reject" },
                ],
            },
        })
    );

    expect(refused.map((text) => text.split(", ")[0])).toEqual(["routing.policies.peer-in[0].set.add_standard_communities"]);
});

test("a prefix list that outgrows EOS's sequence numbers is refused", () => {
    const prefixes = Array.from({ length: 65536 }, (_, index) => `10.${Math.floor(index / 256)}.${index % 256}.0/24` as const);
    const refused = EosPolicies.refused(device({ prefix_sets: { big: { prefixes } } }));

    expect(refused.map((text) => text.split(", ")[0])).toEqual(["routing.prefix_sets.big.prefixes"]);
});
