import { expect, test } from "bun:test";
import type { Device, PppoeClient } from "../../src/model";
import { FortiOs } from "../../src/platforms/fortios";

const platform = new FortiOs();
const options = { secrets: false, rollback: 10 };

const INTERNET: PppoeClient = {
    interface: "sfp-5",
    description: "Hurricane Electric",
    user: "branch-1",
    password: { secret: "ISP_PASSWORD" },
    service_name: "as6939",
};

function firewall(clients: Record<string, PppoeClient>, management = false): Device {
    return {
        name: "fw-01",
        site: "lab",
        platform: "fortios",
        model: "FG-3700D",
        connection: { host: "127.0.0.1", user: "netops" },
        system: {
            users: { netops: { role: "admin", password: { secret: "EXAMPLE_NETOPS_PASSWORD" } } },
            ...(management && { vdoms: { management: { name: "mgmt", interfaces: ["mgmt-1"] } } }),
        },
        interfaces: {
            ethernet: {
                "mgmt-1": { description: "Out-of-band", addresses: ["192.0.2.4/24"] },
                "sfp-5": { description: "ONT" },
                "sfp-6": { description: "Office", addresses: ["198.51.100.1/24"] },
            },
            pppoe_client: clients,
        },
        routing: {
            vrfs: { internet: {} },
            static_routes: Object.entries(clients).map(([name, client]) => ({
                prefix: "0.0.0.0/0",
                interface: name,
                ...(client.vrf && { vrf: client.vrf }),
            })),
        },
    };
}

test("a client becomes an entry of `system pppoe-interface`, and its interface gets no default route from the server", () => {
    const rendered = platform.render(firewall({ internet: { ...INTERNET, slaac: true, vrf: "internet" } }));

    expect(rendered).toContain(
        [
            "config system pppoe-interface",
            '    edit "internet"',
            "        set ipv6 enable",
            '        set device "port5"',
            '        set username "branch-1"',
            '        set password "<secret:ISP_PASSWORD>"',
            '        set service-name "as6939"',
            "    next",
            "end",
        ].join("\n")
    );
    expect(rendered).toContain(
        [
            '    edit "internet"',
            '        set vdom "root"',
            "        set vrf 1",
            "        set mode pppoe",
            "        set type tunnel",
            '        set description "Hurricane Electric"',
            "        set defaultgw disable",
            '        set interface "port5"',
            "        set icmp-send-redirect disable",
            "        config ipv6",
            "            set autoconf enable",
            "        end",
            "    next",
        ].join("\n")
    );
    expect(rendered).toContain('config router static\n    edit 1\n        set device "internet"');
    expect(platform.experimental(firewall({ internet: INTERNET }))).toContain("interfaces.pppoe_client.internet");
    expect(platform.unsupported(firewall({ internet: INTERNET }))).toEqual([]);
});

test("the plan changes the interface of a client after its entry, and deletes the entry after its route", () => {
    const desired = platform.render(firewall({ internet: INTERNET }));
    const current = platform.render(firewall({}));

    const added = platform.plan(desired, current, options);
    expect(added.steps.map((step) => step.title)).toEqual(["system pppoe-interface", "system interface, tunnels", "router static"]);
    expect(added.steps[1]!.send).toContain("set defaultgw disable");
    expect(platform.plan(desired, desired, options).steps).toEqual([]);

    const removed = platform.plan(current, desired, options);
    expect(removed.steps.map((step) => step.title)).toEqual(["router static", "system pppoe-interface, removed"]);
    expect(removed.steps[1]!.send).toEqual(["config system pppoe-interface", 'delete "internet"', "end"]);
});

test("with more than one VDOM, the entry is in root and its interface is global", () => {
    const desired = platform.render(firewall({ internet: INTERNET }, true));
    const current = platform.render(firewall({}, true));

    const plan = platform.plan(desired, current, options);
    expect(plan.problems).toEqual([]);
    expect(plan.steps.map((step) => step.title)).toEqual([
        "root: system pppoe-interface",
        "root: router static",
        "system interface, tunnels",
    ]);
    expect(plan.steps[0]!.send.slice(0, 3)).toEqual(["config vdom", "edit root", "config system pppoe-interface"]);
    expect(plan.steps[2]!.send.slice(0, 2)).toEqual(["config global", "config system interface"]);
    expect(platform.plan(desired, desired, options).steps).toEqual([]);
});

test("to disable IPv6 on a session, the plan changes only the entry, because the device then does not show the interface settings", () => {
    const desired = platform.render(firewall({ internet: INTERNET }));
    const current = platform.render(firewall({ internet: { ...INTERNET, slaac: true } }));

    const sent = platform.plan(desired, current, options).steps.flatMap((step) => step.send);
    expect(sent).toEqual(["config system pppoe-interface", 'edit "internet"', "unset ipv6", "next", "end"]);
});

test("Circuit rejects each PPPoE setting that FortiOS cannot have", () => {
    const device = firewall(
        {
            internet: { ...INTERNET, mtu: 1492, prefix_delegation: { interfaces: { "sfp-6": "::1" } } },
            "hurricane-electric": INTERNET,
            oob: { ...INTERNET, interface: "mgmt-1" },
        },
        true
    );
    device.routing!.static_routes = [{ prefix: "::/0", interface: "internet" }];

    expect(platform.unsupported(device)).toEqual([
        "interfaces.pppoe_client.hurricane-electric: The name of an interface has a maximum of 15 characters on FortiOS. Write a shorter name.",
        "interfaces.pppoe_client.internet.mtu: A PPPoE interface of FortiOS has no MTU setting, and `set mtu` gives `command parse error`. Remove mtu.",
        "interfaces.pppoe_client.internet.prefix_delegation: Circuit does not build this on FortiOS. FortiOS must have the position of the /64 in the delegated prefix, `ip6-subnet`, and the config does not have it. Remove prefix_delegation.",
        "interfaces.pppoe_client.oob, mgmt-1 in system.vdoms.management: A PPPoE client must be in root. Remove it from the management VDOM.",
        "routing.static_routes ::/0, through interfaces.pppoe_client.internet: FortiOS 6.2 accepts no IPv6 route through a PPPoE interface. Remove the route.",
    ]);
});
