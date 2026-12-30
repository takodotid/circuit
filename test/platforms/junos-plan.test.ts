import { expect, test } from "bun:test";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const aggregationSwitch = Fixtures.device("platforms--example-aggregation-switch");

test("the plan of example-aggregation-switch is empty after the device prints its config", () => {
    const adapter = Platforms.get("junos");
    const rendered = adapter.render(aggregationSwitch);
    const printed = [
        "set version 21.4R3-S8.5",
        "set system login user netops uid 2001",
        ...rendered
            .trim()
            .split("\n")
            .map((line) =>
                line
                    .replace(/plain-text-password-value \S+/, "encrypted-password <redacted>")
                    .replace(/authentication-password \S+/, "authentication-key <redacted>")
                    .replace(/privacy-password \S+/, "privacy-key <redacted>")
                    .replace(/^set snmp community \S+/, "set snmp community <redacted>")
                    .replace(/^set snmp contact (\S+)$/, 'set snmp contact "$1"')
            ),
    ].join("\n");

    expect(printed).not.toEqual(rendered);

    const plan = adapter.plan(rendered, printed, { secrets: false, rollback: 10 });
    expect(plan.steps.flatMap((step) => step.show)).toEqual([]);
});

test("if one family has the sources of a Junos service, the filter of the other family discards the service", () => {
    const adapter = Platforms.get("junos");
    const rendered = adapter.render({ ...aggregationSwitch, management: { allow: ["192.0.2.0/24"], ssh: {} } });
    const v6 = rendered.split("\n").filter((line) => line.includes("circuit-services-v6 term ssh"));

    expect(v6.length).toBeGreaterThan(0);
    expect(v6.every((line) => line.includes("term ssh-others"))).toBe(true);
});

test("a delete on Junos stops at an entry of a list, and not at the list", () => {
    const adapter = Platforms.get("junos");
    const desired = "set interfaces xe-0/0/1 description Host\n";
    const current = [
        "set interfaces xe-0/0/1 description Host",
        "set interfaces xe-0/0/1 unit 0 family ethernet-switching vlan members default",
        "set vlans default vlan-id 1",
        "set protocols lldp-med interface all",
    ].join("\n");

    const sent = adapter.plan(desired, current, { secrets: false, rollback: 10 }).steps.flatMap((step) => step.send);
    expect(sent).toEqual(["delete interfaces xe-0/0/1 unit 0", "delete vlans", "delete protocols"]);
});

test("if the secret of a Junos community changes, Circuit deletes the communities of the device first", () => {
    const adapter = Platforms.get("junos");
    const desired = "set snmp community <secret:COMMUNITY> authorization read-only\n";
    const current = "set snmp community <redacted> authorization read-only\n";

    expect(adapter.plan(desired, current, { secrets: false, rollback: 10 }).steps).toEqual([]);

    const sent = adapter.plan(desired, current, { secrets: true, rollback: 10 }).steps.flatMap((step) => step.send);
    expect(sent).toEqual(["delete snmp community <redacted>", "set snmp community <secret:COMMUNITY> authorization read-only"]);
});

test("Circuit deletes a Junos community that is not in the config by its redacted name", () => {
    const adapter = Platforms.get("junos");
    const desired = "set snmp location Amsterdam\n";
    const current = `${desired}set snmp community <redacted> authorization read-only\n`;

    const [step] = adapter.plan(desired, current, { secrets: false, rollback: 10 }).steps;
    expect(step).toEqual({
        title: "snmp community",
        show: ["- set snmp community <redacted> authorization read-only"],
        send: ["delete snmp community <redacted>"],
    });
});

test("if a statement of the config is deactivated on the device, Circuit activates it", () => {
    const adapter = Platforms.get("junos");
    const desired = "set protocols lldp interface all\n";
    const current = "set protocols lldp interface all\ndeactivate protocols lldp\n";

    const sent = adapter.plan(desired, current, { secrets: false, rollback: 10 }).steps.flatMap((step) => step.send);
    expect(sent).toEqual(["activate protocols lldp"]);
});

test("if a Junos policy changes, Circuit deletes it and sets it again in the correct sequence", () => {
    const adapter = Platforms.get("junos");
    const term = (name: string, action: string) => `set policy-options policy-statement in term ${name} then ${action}`;
    const current = [term("1", "reject"), term("2", "accept")].join("\n");
    const desired = [term("1", "reject"), term('"2 New"', "reject"), term("3", "accept")].join("\n");

    const sent = adapter.plan(desired, current, { secrets: false, rollback: 10 }).steps.flatMap((step) => step.send);
    expect(sent).toEqual(["delete policy-options policy-statement in", ...desired.split("\n")]);
});

test("a Junos prefix list from a registry keeps its entries", () => {
    const adapter = Platforms.get("junos");
    const desired = "set policy-options prefix-list customer\n# generated policy-options prefix-list customer\n";
    const current = "set policy-options prefix-list customer 198.18.0.0/16\nset policy-options prefix-list customer 198.19.0.0/16\n";

    expect(adapter.plan(desired, current, { secrets: false, rollback: 10 }).steps).toEqual([]);
});

test("the prefixes that the device originates get one term for each family", () => {
    const bgp = aggregationSwitch.routing!.bgp!;
    const originated = ["203.0.113.64/26", "2001:db8:100::/48"] as const;
    const device = { ...aggregationSwitch, routing: { ...aggregationSwitch.routing, bgp: { ...bgp, originated_prefixes: originated } } };
    const origin = Platforms.get("junos")
        .render(device)
        .split("\n")
        .filter((line) => line.includes("circuit-bgp-origin term networks"));

    expect(origin).toEqual([
        "set policy-options policy-statement circuit-bgp-origin term networks from route-filter 203.0.113.64/26 exact",
        "set policy-options policy-statement circuit-bgp-origin term networks then next policy",
        "set policy-options policy-statement circuit-bgp-origin term networks-v6 from route-filter 2001:db8:100::/48 exact",
        "set policy-options policy-statement circuit-bgp-origin term networks-v6 then next policy",
    ]);
});
