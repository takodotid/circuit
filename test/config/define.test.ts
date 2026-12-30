import { expect, test } from "bun:test";
import { circuit, literal, part, secret, secretFile } from "../../src/config/define";
import { policyRuleProblem } from "../../src/config/routing";

const untyped = part as (kind: string, value: unknown) => unknown;

test("part rejects an unknown type, and a value that is not a list of rules", () => {
    expect(() => untyped("vlan", [])).toThrow('part has no type "vlan". The types are device, policy, filter, nat, acl, policy-routing.');
    expect(() => untyped("policy", {})).toThrow("a policy part must be a list of rules.");
    expect(() => untyped("filter", {})).toThrow("a filter part must be a list of rules.");
    expect(() => untyped("acl", {})).toThrow("an acl part must be a list of rules.");
});

test("part shows the number of the incorrect rule, its key, and the nearest name", () => {
    expect(() => untyped("filter", [{ then: "accept" }, { if: { protocl: "tcp" }, then: "acept" }])).toThrow(
        /rule 2 of this filter part: if\.protocl: Circuit has no field with this name\..*protocol[^]*rule 2 of this filter part: then cannot be "acept" in a filter rule\. The nearest value is accept\./
    );
    expect(() => untyped("policy", [{ then: "accept" }, { sett: {} }])).toThrow(
        "rule 2 of this policy part: a rule has no sett (the nearest name is set)."
    );
});

test("a policy routing rule has no then, thus part rejects a rule that has it", () => {
    expect(() => untyped("policy-routing", [{ routing_table: "transit", then: "accept" }])).toThrow(
        "rule 1 of this policy-routing part: then: Circuit has no field with this name. The permitted names are description, match, routing_table, fallback."
    );
});

test("part gives the permitted values if the value of then is not near one of them", () => {
    expect(() => untyped("acl", [{ then: "log" }])).toThrow(
        'rule 1 of this acl part: then cannot be "log" in an acl rule. It can be accept, drop.'
    );
    expect(() => untyped("nat", [{ then: "log" }])).toThrow(
        'rule 1 of this nat part: then cannot be "log" in a nat rule. It can be masquerade, snat, dnat, nat64.'
    );
});

test("a device rejects a source that is not a map with hostnames as keys", () => {
    const network = circuit({ asn: 64500, sites: {} }) as unknown as { device: (device: object) => object };

    expect(() => network.device({ name: "edge-01", include: [[{ system: {} }]] })).toThrow(
        "edge-01: include[0] is a list, and not a source with hostnames as keys, such as tenants.parts."
    );
    expect(() => network.device({ name: "edge-01", include: [{}, "tenants"] })).toThrow(
        'edge-01: include[1] is "tenants", and not a source with hostnames as keys, such as tenants.parts.'
    );
});

test("each incorrect route policy rule has a problem that tells the correction", () => {
    const problems: [unknown, string][] = [
        ["accept", '"accept" is not a rule. A rule is { if, set, then }, or { call }.'],
        [{ communities: "in" }, 'communities must be import or export, and not "in".'],
        [{ communities: "import", then: "accept" }, "a communities import rule has no then. It accepts: accept_requests, add_tags."],
        [{ call: 1 }, "call must be the name of a policy."],
        [{ call: "a", then: "accept" }, "a call rule contains no other fields, but this one has then."],
        [{ then: "drop" }, 'then must be accept or reject, and not "drop".'],
        [{}, "the rule has no effect. It must have then, set, or the two fields."],
    ];

    for (const [rule, problem] of problems) expect(policyRuleProblem(rule)).toBe(problem);
    expect(policyRuleProblem({ set: { med: 1 } })).toBeUndefined();
});

test("a secret contains only its name or its path", () => {
    expect(secret("ADMIN")).toEqual({ secret: "ADMIN" });
    expect(secretFile("keys/edge-01.pem")).toEqual({ secret_file: "keys/edge-01.pem" });
});

test("`literal` does not change its value", () => {
    expect(literal(["transit", "exchange"])).toEqual(["transit", "exchange"]);
    expect(literal({ mtu: 9000 })).toEqual({ mtu: 9000 });
});
