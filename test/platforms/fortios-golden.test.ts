// The FortiOS devices of Circuit 0.x's examples, templates, and use cases, written in the v1 model.

import { describe, expect, test } from "bun:test";
import { FortiOs } from "../../src/platforms/fortios";
import { Fixtures } from "../fixtures";

const platform = new FortiOs();

/** Each 0.x path, by its start, as v1 writes it. The longest start that matches is replaced. */
const PATHS: Record<string, string> = {
    "ports.": "interfaces.ethernet.",
    "users.": "system.users.",
    "certificates.": "system.certificates.",
    vdoms: "system.vdoms",
    "vlans.": "switching.vlans.",
    stp: "switching.stp",
    "lldp.": "switching.lldp.",
    "acls.": "switching.acls.",
    "dhcp.": "services.dhcp_server.",
    "dhcp_relay.": "services.dhcp_relay.",
    flow_export: "monitoring.flow_export",
    vrfs: "routing.vrfs",
    "policies.": "routing.policies.",
    "prefix_sets.": "routing.prefix_sets.",
    "system.ip.": "system.ip_stack.",
    "system.transceiver_monitoring": "monitoring.transceivers",
    "system.logging.remote": "monitoring.syslog",
    "management.snmp": "monitoring.snmp",
    "management.native": "management.native_protocol",
    "routing.static": "routing.static_routes",
    "routing.rules": "routing.policy_routing",
    "routing.bgp.groups.": "routing.bgp.neighbor_groups.",
    "firewall.helpers": "firewall.conntrack_helpers",
};

function v1Path(old: string): string {
    const start = Object.keys(PATHS)
        .filter((key) => old.startsWith(key))
        .sort((a, b) => b.length - a.length)[0];
    return start ? PATHS[start] + old.slice(start.length) : old;
}

/** Fixtures whose render differs from 0.x's only in what a plan does not act on, each with the reason. */
const ALIKE: Record<string, string> = {
    "platforms--example-firewall": "the empty sections of logins through servers, which 0.x did not have",
    "platforms--example-transparent-firewall": "the empty sections of logins through servers, which 0.x did not have",
};

/** Sections v1 manages and 0.x did not. These fixtures leave them empty, and 0.x did not print them. */
const SINCE_V1 = ["router aspath-list"];

/** Interfaces in a VRF. Since decision 263 they answer only the services of their VRF, where 0.x had every service answer. */
const IN_VRF: Record<string, readonly string[]> = { "platforms--example-firewall": ["guests"] };

/** Fixtures with users of a role other than `admin`. Since decision 312 their profiles split `sysgrp` and `netgrp` into parts, where 0.x gave each group whole. */
const WITH_ROLES = ["platforms--example-firewall"];

/** The profiles of a render. */
const profilesOf = (render: string) => /config system accprofile\n[\s\S]*?\nend\n/.exec(render)?.[0] ?? "";

/** The `allowaccess` line of an interface in a render. */
const accessLine = (render: string, name: string) => {
    const line = new RegExp(`edit "${name}"\\n(?:(?! {4}next)[^\\n]*\\n)*?( {8}set allowaccess [^\\n]*\\n)`).exec(render)?.[1];
    if (!line) throw new Error(`no allowaccess on ${name}`);
    return line;
};

/** The render without the empty sections 0.x did not print. It also leaves out turning Option 82 off on a relay, which 0.x left on (TRAPS.md). An interface in a VRF gets the services 0.x gave it, and a role the profile 0.x gave it. */
function as0x(render: string, fixture: string): string {
    const sections = SINCE_V1.reduce((text, section) => text.replace(`config ${section}\nend\n`, ""), render);
    const relays = sections.replace(/^ *set dhcp-relay-agent-option disable\n/gm, "");
    const roles = WITH_ROLES.includes(fixture) ? relays.replace(profilesOf(relays), profilesOf(Fixtures.render(fixture))) : relays;
    return (IN_VRF[fixture] ?? []).reduce(
        (text, name) => text.replace(accessLine(text, name), accessLine(Fixtures.render(fixture), name)),
        roles
    );
}

describe("0.x's FortiOS devices", () => {
    const names = Fixtures.ofPlatform("fortios");

    test("there are some", () => {
        expect(names).toEqual(["platforms--example-firewall", "platforms--example-transparent-firewall"]);
    });

    for (const name of names) {
        test(`${name} renders what 0.x rendered`, () => {
            const rendered = as0x(platform.render(Fixtures.device(name)), name);

            if (!ALIKE[name]) {
                expect(rendered).toEqual(Fixtures.render(name));
                return;
            }

            const plan = platform.plan(rendered, Fixtures.render(name), { secrets: false, rollback: 10 });
            expect(plan.problems).toEqual([]);
            expect(plan.steps).toEqual([]);
        });

        test(`${name} is refused for what 0.x refused`, () => {
            expect(platform.unsupported(Fixtures.device(name))).toEqual(Fixtures.unsupported(name).map(v1Path));
        });
    }
});

test("a 0.x path is written as v1 names it", () => {
    expect(v1Path("ports.10g-1.speed 40g")).toBe("interfaces.ethernet.10g-1.speed 40g");
    expect(v1Path("system.ip.syn_cookies")).toBe("system.ip_stack.syn_cookies");
    expect(v1Path("routing.static 0.0.0.0/0.bfd")).toBe("routing.static_routes 0.0.0.0/0.bfd");
    expect(v1Path("routing.router_id")).toBe("routing.router_id");
});
