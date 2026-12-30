import type { Device } from "../../model";
import { Derive } from "../../core/derive";
import type { Plan, Step } from "../platform";
import { FortiOsLags } from "./lags";
import { FortiOsNames } from "./names";
import { FortiOsQos } from "./qos";
import { FortiOsNode, FortiOsTree } from "./tree";

type Scope = { kind: "global" } | { kind: "vdom"; vdom: string };

export class FortiOsVdoms {
    static readonly ROOT = "root";

    static readonly GLOBAL = new Set([
        "system global",
        'system replacemsg admin "pre_admin-disclaimer-text"',
        "system np6",
        "system accprofile",
        "system admin",
        "system interface",
        "system dns",
        "system ntp",
        "system snmp sysinfo",
        "system snmp community",
        "system snmp user",
        ...["", "2", "3", "4"].flatMap((number) => [`log syslogd${number} setting`, `log syslogd${number} filter`]),
        "system sflow",
        "system netflow",
        "system session-helper",
    ]);

    static readonly TUNNELS = "system interface, tunnels";

    static readonly SHAPING = "system interface, shaping";

    private static readonly INTERFACES = "system interface";

    private static readonly ADMINS = "system admin";

    static readonly MANAGEMENT_SECTIONS = [
        "firewall address",
        "firewall address6",
        "firewall addrgrp",
        "firewall addrgrp6",
        "firewall service custom",
        "router static",
        "router static6",
        "firewall local-in-policy",
        "firewall local-in-policy6",
    ] as const;

    static managementOf(device: Device): string | undefined {
        return device.system?.vdoms?.management.name;
    }

    static of(device: Device, name: string): string {
        const management = device.system?.vdoms?.management;
        if (!management) return FortiOsVdoms.ROOT;

        const lag = device.interfaces?.ethernet?.[name]?.in_lag;
        const holder = lag ?? name;
        return (management.interfaces as readonly string[]).includes(holder) ? management.name : FortiOsVdoms.ROOT;
    }

    static key(vdom: string, section: string): string {
        return `@${vdom} ${section}`;
    }

    static scopeOf(key: string): { scope: Scope; section: string } {
        const named = /^@(\S+) (.+)$/.exec(key);
        if (named) return { scope: { kind: "vdom", vdom: named[1]! }, section: named[2]! };

        return FortiOsVdoms.GLOBAL.has(key)
            ? { scope: { kind: "global" }, section: key }
            : { scope: { kind: "vdom", vdom: FortiOsVdoms.ROOT }, section: key };
    }

    static isMulti(tree: FortiOsNode): boolean {
        return tree.blocks.get("system global")?.settings.get("vdom-mode") === "multi-vdom";
    }

    static wrap(scope: Scope, lines: readonly string[]): string[] {
        return scope.kind === "global"
            ? ["config global", ...lines, "end"]
            : ["config vdom", `edit ${scope.vdom}`, ...lines, "next", "end"];
    }

    static named(vdom: string, text: string): string {
        return text.replace(/^config /gm, `config @${vdom} `);
    }

    static listed(text: string): string[] {
        return [...text.matchAll(/^name=([^/\s]+)\//gm)].map((match) => match[1]!);
    }

    static plan(desired: string, current: string, planOne: (desired: string, current: string) => Plan): Plan {
        const want = FortiOsTree.parse(desired);
        const have = FortiOsTree.parse(current);
        const wantMulti = FortiOsVdoms.isMulti(want);
        const haveMulti = FortiOsVdoms.isMulti(have);

        const refused = (problem: string): Plan => ({ steps: [], problems: [problem] });

        if (wantMulti && !haveMulti) {
            return refused(
                "The config has system.vdoms, but the device has only one VDOM. Enable multi-VDOM mode manually: `config system global`, `set vdom-mode multi-vdom`, `end`, then `y`. This moves all the configuration into root and closes all login sessions. The traffic does not stop."
            );
        }
        if (!wantMulti && haveMulti) {
            return refused(
                "The device has more than one VDOM, but the config has no system.vdoms. Write system.vdoms.management, or disable multi-VDOM mode manually."
            );
        }
        if (!wantMulti) return planOne(desired, current);

        const moved = FortiOsVdoms.moved(want, have);
        if (moved.length) {
            return refused(
                `${moved.map(({ name, from, to }) => `${name} from ${from} to ${to}`).join(", ")}: Move an interface to a different VDOM manually, because your login session can use that interface. Use the console, or a session on a different interface.`
            );
        }

        const scopes = new Map<string, { scope: Scope; want: FortiOsNode; have: FortiOsNode }>();
        const scopeFor = (scope: Scope) => {
            const name = scope.kind === "global" ? "" : scope.vdom;
            if (!scopes.has(name)) scopes.set(name, { scope, want: new FortiOsNode(), have: new FortiOsNode() });
            return scopes.get(name)!;
        };

        for (const [side, tree] of [
            ["want", want],
            ["have", have],
        ] as const) {
            for (const [key, block] of tree.blocks) {
                const { scope, section } = FortiOsVdoms.scopeOf(key);
                scopeFor(scope)[side].blocks.set(section, block);
            }
        }

        const global = scopes.get("");
        const globalPlan: Plan = global
            ? planOne(FortiOsTree.print(global.want), FortiOsTree.print(global.have))
            : { steps: [], problems: [] };
        const inScope = (scope: Scope, step: Step): Step => ({ ...step, send: FortiOsVdoms.wrap(scope, step.send) });
        const removal = (step: Step) => step.title.endsWith(", removed");
        const tunnels = (step: Step) => step.title === FortiOsVdoms.TUNNELS || step.title === FortiOsVdoms.SHAPING;
        const sections = [...FortiOsVdoms.GLOBAL];
        const later = (step: Step) =>
            tunnels(step) || sections.indexOf(step.title.split(",")[0]!) > sections.indexOf(FortiOsVdoms.INTERFACES);

        const vdomPlans = [...scopes.values()]
            .filter(({ scope }) => scope.kind === "vdom")
            .map(({ scope, want: wanted, have: had }) => ({ scope, plan: planOne(FortiOsTree.print(wanted), FortiOsTree.print(had)) }));
        const vdomSteps = vdomPlans.flatMap(({ scope, plan }) =>
            plan.steps.map((step) => inScope(scope, { ...step, title: `${scope.kind === "vdom" ? scope.vdom : ""}: ${step.title}` }))
        );
        const vdomRemoved = vdomSteps.filter(removal);

        const admins = (step: Step) => step.title.startsWith(FortiOsVdoms.ADMINS);
        const inGlobal = (steps: Step[]) => steps.map((step) => inScope({ kind: "global" }, step));
        const portsOfDeletedLag = (step: Step) => step.title === FortiOsLags.FREED_PORTS;
        const added = globalPlan.steps.filter((step) => !removal(step) && !portsOfDeletedLag(step));
        const removed = globalPlan.steps.filter(removal);

        return {
            problems: [...globalPlan.problems, ...vdomPlans.flatMap(({ plan }) => plan.problems)],
            steps: [
                ...inGlobal(added.filter((step) => !admins(step) && !later(step))),
                ...inGlobal(removed.filter(admins)),
                ...vdomSteps.filter((step) => !removal(step)),
                ...inGlobal(added.filter(tunnels)),
                ...inGlobal(added.filter((step) => later(step) && !tunnels(step) && !admins(step))),
                ...vdomRemoved,
                ...inGlobal(added.filter(admins)),
                ...inGlobal(removed.filter((step) => !admins(step))),
                ...inGlobal(globalPlan.steps.filter(portsOfDeletedLag)),
            ],
        };
    }

    private static moved(want: FortiOsNode, have: FortiOsNode): { name: string; from: string; to: string }[] {
        const wanted = want.blocks.get("system interface");
        const had = have.blocks.get("system interface");
        if (!wanted || !had) return [];

        return [...wanted.entries.entries()].flatMap(([name, { block }]) => {
            const from = had.entries.get(name)?.block.settings.get("vdom");
            const to = block.settings.get("vdom");
            return from && to && FortiOsTree.bare(from) !== FortiOsTree.bare(to)
                ? [{ name, from: FortiOsTree.bare(from), to: FortiOsTree.bare(to) }]
                : [];
        });
    }

    static separateTunnels(root: FortiOsNode): FortiOsNode {
        const interfaces = root.blocks.get("system interface");
        if (!interfaces) return root;

        const tunnels = new FortiOsNode();

        for (const [key, entry] of interfaces.entries) {
            const type = entry.block.settings.get("type");
            if (type !== "tunnel" && type !== "vxlan") continue;

            entry.block.settings.delete("interface");
            tunnels.entries.set(key, entry);
            interfaces.entries.delete(key);
        }

        const sections = [...root.blocks];
        root.blocks.clear();

        for (const [section, block] of sections) {
            root.blocks.set(section, block);
            if (section === "vpn ipsec phase2-interface") root.blocks.set(FortiOsVdoms.TUNNELS, tunnels);
        }

        if (!root.blocks.has(FortiOsVdoms.TUNNELS)) root.blocks.set(FortiOsVdoms.TUNNELS, tunnels);
        return root;
    }

    static separateShaping(root: FortiOsNode, held?: FortiOsNode): FortiOsNode {
        const shaping = new FortiOsNode();
        const interfaces = root.blocks.get(FortiOsVdoms.INTERFACES);

        for (const entry of interfaces?.entries.values() ?? []) {
            const settings = FortiOsQos.INTERFACE_SETTINGS.filter((setting) => entry.block.settings.has(setting));
            if (!settings.length) continue;

            const moved = shaping.entry(FortiOsTree.bare(entry.id));
            for (const setting of settings) {
                moved.set(setting, entry.block.settings.get(setting)!);
                entry.block.settings.delete(setting);
            }
        }

        for (const key of held?.blocks.get(FortiOsVdoms.SHAPING)?.entries.keys() ?? [])
            if (interfaces?.entries.has(key)) shaping.entry(key);

        const sections = [...root.blocks];
        root.blocks.clear();
        for (const [section, block] of sections) {
            root.blocks.set(section, block);
            if (section === "firewall shaping-profile") root.blocks.set(FortiOsVdoms.SHAPING, shaping);
        }

        if (!root.blocks.has(FortiOsVdoms.SHAPING)) root.blocks.set(FortiOsVdoms.SHAPING, shaping);
        return root;
    }

    static problems(device: Device): string[] {
        const management = device.system?.vdoms?.management;
        if (!management) return [];

        const found: string[] = [];
        const where = "system.vdoms.management";

        if (management.name === FortiOsVdoms.ROOT)
            found.push(`${where}.name: The name is root, but root is the VDOM of all the other configuration. Write a different name.`);

        for (const name of management.interfaces) {
            const lag = device.interfaces?.ethernet?.[name]?.in_lag;
            if (lag) found.push(`${where}.interfaces ${name}: This port is in LAG ${lag}. Write the name of the LAG, not of the port.`);
        }

        for (const route of management.static_routes ?? []) {
            const at = `${where}.static_routes ${route.prefix}`;
            if (!route.next_hop && !route.interface && !route.blackhole)
                found.push(`${at}: This route has no next hop. Write next_hop, interface, or blackhole.`);
            if (route.interface && !(management.interfaces as readonly string[]).includes(route.interface))
                found.push(
                    `${at}: This route goes through ${route.interface}, but that interface is not in this VDOM. Write an interface of the VDOM.`
                );
        }

        return found;
    }

    static gaps(device: Device): string[] {
        const management = device.system?.vdoms?.management;
        if (!management) return [];

        const found: string[] = [];
        const tunnels = FortiOsNames.interfacesOf(device).filter(({ kind }) => kind === "gre" || kind === "vxlan");
        if (tunnels.length)
            found.push(
                `system.vdoms with GRE or VXLAN tunnels (${tunnels.map(({ name }) => name).join(", ")}): FortiOS keeps these tunnels in a VDOM, and Circuit does not build that at this time. Remove the tunnels.`
            );
        const ipsec = [
            ...Object.entries(device.interfaces?.ipsec ?? {}).map(([name, tunnel]) => [`interfaces.ipsec.${name}`, tunnel] as const),
            ...Object.entries(device.firewall?.ipsec ?? {}).map(([name, tunnel]) => [`firewall.ipsec.${name}`, tunnel] as const),
            ...Object.entries(device.services?.ipsec_remote_access ?? {}).map(
                ([name, access]) => [`services.ipsec_remote_access.${name}`, access] as const
            ),
        ];
        for (const [where, tunnel] of ipsec) {
            const outgoing = tunnel && FortiOsNames.holderOf(device, tunnel.local_address);
            if (outgoing && FortiOsVdoms.of(device, outgoing) !== FortiOsVdoms.ROOT)
                found.push(
                    `${where}.local_address, on ${outgoing} in system.vdoms.management: A tunnel must be in root. Use an address on an interface of root.`
                );
        }
        if (FortiOsNames.isTransparent(device))
            found.push(
                "system.vdoms with a bridge: A bridge must have transparent mode, and Circuit does not build that with VDOMs at this time. Remove one of the two."
            );

        const inManagement = (name: string | undefined) =>
            name !== undefined && (management.interfaces as readonly string[]).includes(name);

        for (const route of device.routing?.static_routes ?? []) {
            if (inManagement(route.interface))
                found.push(
                    `routing.static_routes ${route.prefix} through ${route.interface}, in system.vdoms.management: Write this route in system.vdoms.management.static_routes.`
                );
        }
        for (const name of management.interfaces) {
            const vrf = Derive.settings(device, name)?.vrf;
            if (vrf)
                found.push(
                    `system.vdoms.management interface ${name} in VRF ${vrf}: Circuit does not build a VRF in the management VDOM. Remove vrf.`
                );
        }
        found.push(...FortiOsVdoms.rulesInManagement(device, inManagement));

        return found;
    }

    private static rulesInManagement(device: Device, inManagement: (name: string | undefined) => boolean): string[] {
        type Match = { in_interface?: unknown; out_interface?: unknown } | undefined;
        const ifOf = (where: string, rules: readonly { if?: Match }[] | undefined) =>
            (rules ?? []).map((rule, index) => [`${where}[${index}].if`, rule.if] as const);
        const matches: (readonly [string, Match])[] = [
            ...Object.entries(device.firewall?.filter ?? {}).flatMap(([chain, rules]) =>
                ifOf(`firewall.filter.${chain}.rules`, rules?.rules)
            ),
            ...ifOf("firewall.nat.source", device.firewall?.nat?.source),
            ...ifOf("firewall.nat.destination", device.firewall?.nat?.destination),
            ...ifOf("firewall.flood_limits", device.firewall?.flood_limits),
            ...ifOf("firewall.tcp_mss", device.firewall?.tcp_mss),
            ...ifOf("qos.marking", device.qos?.marking),
            ...(device.routing?.policy_routing ?? []).map((rule, index) => [`routing.policy_routing[${index}].match`, rule.match] as const),
        ];

        const found: string[] = [];
        for (const [where, match] of matches)
            for (const field of ["in_interface", "out_interface"] as const)
                for (const name of [match?.[field]].flat())
                    if (typeof name === "string" && inManagement(name))
                        found.push(
                            `${where}.${field} ${name}, in system.vdoms.management: Circuit writes this rule in root. Write an interface of root.`
                        );
        return found;
    }
}
