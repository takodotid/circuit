import { expect, test } from "bun:test";
import { catalog, schemeProblems, writeCommunities } from "../../src/config/communities";

type Rule = { description?: string; if?: { large_community?: string }; set?: Record<string, unknown>; then?: string; call?: string };
type Neighbor = Record<string, unknown>;

const network = {
    asn: 64500,
    sites: { "site-a": { number: 1 }, "site-b": {} },
    communities: {
        groups: { transit: { value: 1 }, exchange: { value: 2 } },
        learned_from_group: { code: 1 },
        learned_at_site: { code: 2 },
        learned_from_as: { code: 3 },
        do_not_announce_to_as: { code: 4 },
        do_not_announce_to_group: { code: 5 },
        prepend: { once: { code: 6 } },
        blackhole: { code: 7 },
    },
};

const write = (
    policy: object[],
    neighbors: Record<string, Neighbor>,
    neighbor_groups: Record<string, Neighbor> = {},
    site = "site-a",
    settings: object = network
) => {
    const bgp = { neighbors, neighbor_groups };
    const routing = { policies: { shared: policy } as Record<string, Rule[]>, bgp };
    const problems = writeCommunities(settings, { site, routing }, () => "");
    return { problems, policies: routing.policies, bgp };
};

const steps = (rules: Rule[]) => rules.map((rule) => rule.if?.large_community ?? rule.call ?? Object.keys(rule.set ?? {}).join(" "));

test("customers share one import policy, and their routes have no tag for the AS", () => {
    const customer = { role: "customer", import_policy: "shared" };
    const { problems, policies } = write([{ communities: "import" }, { then: "accept" }], {
        a: { ...customer, remote_as: 65550 },
        b: { ...customer, remote_as: 65551 },
    });

    expect(problems).toEqual([]);
    expect(Object.keys(policies)).toEqual(["shared"]);
    expect(policies.shared![0]!.set).toEqual({
        remove_standard_communities: ["64500:*"],
        remove_large_communities: ["64500:*:*"],
        add_large_communities: ["64500:2:1"],
    });
});

test("each AS gets a policy with its tag, and that policy calls the shared policy", () => {
    const transit = { communities: { groups: ["transit"] }, import_policy: "shared" };
    const { problems, policies, bgp } = write(
        [{ communities: "import", accept_requests: ["blackhole"] }, { then: "accept" }],
        {
            hurricane_electric: { remote_as: 6939, neighbor_group: "one" },
            cogent: { remote_as: 174, neighbor_group: "two" },
            lumen: { remote_as: 3356, neighbor_group: "two" },
        },
        { one: { ...transit }, two: { ...transit } }
    );

    expect(problems).toEqual([]);
    expect(Object.keys(policies)).toEqual(["shared", "shared-as6939", "shared-as174", "shared-as3356"]);
    expect(steps(policies.shared!)).toEqual(["64500:7:0", ""]);
    expect(steps(policies["shared-as174"]!)[1]).toBe("shared");
    expect(policies["shared-as174"]![0]!.set!.add_large_communities).toEqual(["64500:1:1", "64500:2:1", "64500:3:174"]);
    expect(bgp.neighbor_groups).toEqual({ one: { import_policy: "shared-as6939" }, two: { import_policy: "shared" } });
    expect(bgp.neighbors.hurricane_electric).toEqual({ remote_as: 6939, neighbor_group: "one" });
    expect(bgp.neighbors.cogent).toEqual({ remote_as: 174, neighbor_group: "two", import_policy: "shared-as174" });
});

test("an export rejects routes before it prepends, and removes the communities last", () => {
    const { policies, bgp } = write([{ communities: "export" }, { then: "accept" }], {
        a: { remote_as: 6939, export_policy: "shared", communities: { groups: ["transit"] } },
    });

    expect(steps(policies.shared!)).toEqual([
        "64500:7:0",
        "64500:4:0",
        "64500:4:6939",
        "64500:5:1",
        "64500:6:6939",
        "remove_standard_communities remove_large_communities",
        "",
    ]);
    expect(policies.shared!.slice(0, 4).every((rule) => rule.then === "reject")).toBe(true);
    expect(bgp.neighbors.a).not.toHaveProperty("communities");
});

test("an export to a customer ignores the requests for one AS", () => {
    const { policies } = write([{ communities: "export" }], { a: { remote_as: 65550, role: "customer", export_policy: "shared" } });

    expect(steps(policies.shared!)).toEqual(["64500:7:0", "64500:4:0", "remove_standard_communities remove_large_communities"]);
});

test("a neighbor with a blackhole community gets the route with it, but not a route that a request rejects", () => {
    const neighbor = (remote_as: number, blackhole?: string) => ({ remote_as, export_policy: "shared", communities: { blackhole } });
    const { policies } = write([{ communities: "export" }, { then: "accept" }], { a: neighbor(64501, "64501:666"), b: neighbor(6939) });

    const own = policies["shared-as64501"]!;
    expect(steps(own)).toEqual(["64500:4:0", "64500:4:64501", "64500:7:0", "64500:6:64501", "shared"]);
    expect(own[2]).toMatchObject({ set: { add_standard_communities: ["64501:666"] }, then: "accept" });
    expect(steps(policies.shared!).slice(0, 2)).toEqual(["64500:7:0", "64500:4:0"]);
});

test("an export to an iBGP neighbor only removes the communities, and it must have `keep_ours`", () => {
    const neighbors = () => ({ a: { remote_as: 64500, export_policy: "shared" } });

    expect(steps(write([{ communities: "export", keep_ours: false }], neighbors()).policies.shared!)).toEqual([
        "remove_standard_communities remove_large_communities",
    ]);
    expect(write([{ communities: "export", keep_ours: true }], neighbors()).policies.shared).toEqual([]);
    expect(write([{ communities: "export" }], neighbors()).problems).toEqual([
        "routing.policies.shared: a is iBGP (AS64500), but its communities export rule has no keep_ours. Write true to keep your tags and requests on the routes. Write false to remove them.",
    ]);
});

test("each incorrect use of a communities rule is a problem", () => {
    const a = { remote_as: 6939, import_policy: "shared" };
    const problem = (policy: object[], neighbors: Record<string, Neighbor>, site?: string) =>
        write(policy, neighbors, {}, site).problems.join("\n");

    expect(problem([{ communities: "import" }], {})).toContain("it is not the import policy of a neighbor");
    expect(problem([{ communities: "export" }], { a })).toContain("it is the import policy of a");
    expect(problem([{ communities: "import" }], { a }, "site-b")).toContain("the site site-b has no number");
    expect(problem([{ communities: "import", accept_requests: ["med"] }], { a })).toContain("med is not a request of communities");
    expect(problem([{ communities: "import" }], { a: { ...a, communities: { groups: ["ix"] } } })).toContain(
        "no group ix in communities.groups"
    );
    expect(problem([{ then: "accept" }, { communities: "import" }], { a, b: { ...a, remote_as: 174 } })).toContain(
        "must be the first rule"
    );
    expect(problem([{ communities: "import" }], { a, b: { ...a, role: "customer" } })).toContain("have different communities or roles");
});

test("a scheme without a necessary setting is a problem", () => {
    const communities = { learned_from_group: { code: 1 }, learned_at_site: { code: 2 }, custom_descriptions: { "64500:9:9": "x" } };

    expect(schemeProblems({ asn: 64500, sites: {}, communities })).toEqual([
        "communities.learned_from_group needs communities.groups.",
        "communities.learned_at_site needs a site with a number, in sites.",
        "communities.custom_descriptions: 64500:9:9 is not a community of the scheme. The catalog has 64500:2:nnn.",
    ]);
});

test("an export with `send_tags` removes only the requests, and the neighbor gets the tags", () => {
    const { policies } = write([{ communities: "export", send_tags: true }], { a: { remote_as: 6939, export_policy: "shared" } });

    expect(policies.shared!.at(-1)).toEqual({
        description: "Our requests stay inside our network",
        set: {
            remove_standard_communities: ["64500:*"],
            remove_large_communities: ["64500:4:*", "64500:5:*", "64500:6:*", "64500:7:*"],
        },
    });
});

test("an import without tags removes only the requests that the neighbor cannot send", () => {
    const { policies } = write([{ communities: "import", add_tags: false, accept_requests: ["prepend", "blackhole"] }], {
        a: { remote_as: 64500, import_policy: "shared" },
    });

    expect(policies.shared).toEqual([
        {
            description: "Requests it may not send taken off",
            set: { remove_standard_communities: ["64500:*"], remove_large_communities: ["64500:4:*", "64500:5:*"] },
        },
        { description: "Blackhole, asked by the neighbor", if: { large_community: "64500:7:0" }, set: { blackhole: true } },
    ]);
});

test("an import without tags that accepts all requests keeps the large communities of the route", () => {
    const accept_requests = ["do_not_announce_to_as", "do_not_announce_to_group", "prepend", "blackhole"];
    const { policies } = write([{ communities: "import", add_tags: false, accept_requests }], {
        a: { remote_as: 64500, import_policy: "shared" },
    });

    expect(policies.shared![0]!.set).toEqual({ remove_standard_communities: ["64500:*"] });
});

test("a neighbor with a large blackhole community gets the route with that large community", () => {
    const { policies } = write([{ communities: "export", keep_ours: true }], {
        a: { remote_as: 64501, export_policy: "shared", communities: { blackhole: "64501:666:0" } },
    });

    expect(policies.shared!.find((rule) => rule.description === "Blackhole passed on to AS64501")).toEqual({
        description: "Blackhole passed on to AS64501",
        if: { large_community: "64500:7:0" },
        set: { add_large_communities: ["64501:666:0"] },
        then: "accept",
    });
});

test("neighbors in different groups each get the requests for their groups in the policy of their AS", () => {
    const neighbor = (remote_as: number, group: string) => ({ remote_as, export_policy: "shared", communities: { groups: [group] } });
    const { policies } = write([{ communities: "export" }, { then: "accept" }], {
        a: neighbor(6939, "transit"),
        b: neighbor(64510, "exchange"),
    });

    expect(steps(policies["shared-as6939"]!)).toEqual(["64500:4:6939", "64500:5:1", "64500:6:6939", "shared"]);
    expect(steps(policies["shared-as64510"]!)).toEqual(["64500:4:64510", "64500:5:2", "64500:6:64510", "shared"]);
    expect(steps(policies.shared!)).not.toContain("64500:5:1");
});

test("a device cannot use communities if the network has none", () => {
    const a = { remote_as: 6939, import_policy: "shared" };
    const problems = (policy: object[], neighbor: Neighbor) => write(policy, { a: neighbor }, {}, "site-a", { asn: 64500 }).problems;

    expect(problems([{ then: "accept" }], { ...a, communities: { groups: ["transit"] } })).toEqual([
        "routing.bgp.neighbors.a.communities: also write communities in circuit.ts.",
    ]);
    expect(problems([{ communities: "import" }], a)).toEqual([
        "routing.policies.shared: for a communities rule, also write communities in circuit.ts.",
    ]);
});

test("a policy that Circuit cannot write for all its neighbors is a problem", () => {
    const a = { remote_as: 6939, export_policy: "shared" };
    const exports = [{ communities: "export", keep_ours: false }];

    expect(write([{ communities: "import" }, { communities: "export" }], { a: { ...a, import_policy: "shared" } }).problems[0]).toBe(
        "routing.policies.shared: this policy has communities rules for import and for export. Write one policy for import and one policy for export."
    );
    expect(write(exports, { a: { export_policy: "shared" } }).problems).toEqual([
        "routing.policies.shared: a has no remote_as, and a communities rule needs it.",
    ]);
    expect(write(exports, { a, b: { ...a, remote_as: 64500 } }).problems).toEqual([
        "routing.policies.shared: the rules of its ASes are different. Write one policy for each AS.",
    ]);
});

test("a policy with the name that Circuit must use is a problem", () => {
    const neighbor = (remote_as: number) => ({ remote_as, import_policy: "shared" });
    const policies = { shared: [{ communities: "import" }], "shared-as174": [{ then: "reject" }] };
    const routing = { policies, bgp: { neighbors: { a: neighbor(6939), b: neighbor(174) } } };

    expect(writeCommunities(network, { site: "site-a", routing }, () => "edge-01: ")).toEqual([
        "edge-01: routing.policies.shared: Circuit must make the policy shared-as174 for AS174, but the device has a different policy with that name.",
    ]);
});

test("the catalog uses the descriptions and the AS of the scheme", () => {
    const communities = {
        asn: 64501,
        groups: { transit: { value: 1, description: "an IP transit" }, exchange: { value: 2 } },
        learned_from_as: { code: 3 },
        do_not_announce_to_group: { code: 5, description: "Keep the route from" },
        prepend: { three_times: { code: 6 } },
        custom_descriptions: { "64501:5:2": "Keep the route from all exchanges" },
    };

    expect(catalog({ asn: 64500, sites: {}, communities })).toEqual([
        { community: "64501:3:nnn", description: "Learned from AS$0" },
        { community: "64501:5:1", description: "Keep the route from an IP transit" },
        { community: "64501:5:2", description: "Keep the route from all exchanges" },
        { community: "64501:6:nnn", description: "Prepend three times to AS$0" },
    ]);
    expect(catalog({ asn: 64500 })).toEqual([]);
    expect(schemeProblems({ asn: 64500 })).toEqual([]);
});
