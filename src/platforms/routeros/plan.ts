import type { ApplyOptions, Plan, Step } from "../platform";
import { RouterOsExport } from "./export";
import type { Command, Parsed } from "./export";
import { RouterOsSyntax } from "./syntax";

type MenuPlan = { first: Step[]; last: Step[] };

export class RouterOsPlan {
    static readonly INSTALL_CERTIFICATE = "#install-certificate ";

    private static readonly ETHERNET = "/interface ethernet";

    private static readonly BONDING = "/interface bonding";

    private static readonly BRIDGE_PORT = "/interface bridge port";

    private static readonly VRF = "/ip vrf";

    /** The plan adds entries in this sequence of menus, and removes them in the opposite sequence. */
    private static readonly ORDER = [
        "/certificate",
        "/certificate settings",
        "/certificate crl",
        "/ip pool",
        "/ipv6 pool",
        "/interface list",
        "/ppp",
        "/interface",
        "/interface bridge",
        "/interface ethernet",
        "/interface eoip",
        "/interface bonding",
        "/interface vlan",
        "/interface macvlan",
        "/interface gre",
        "/interface vxlan",
        "/interface wireguard",
        "/interface vrrp",
        "/interface pppoe-client",
        "/interface pppoe-server server",
        "/interface pppoe-server",
        "/interface bridge port",
        "/interface bridge vlan",
        "/interface bridge filter",
        "/interface bridge nat",
        "/interface list member",
        "/queue type",
        "/queue tree",
        "/queue simple",
        "/ip vrf",
        "/routing table",
        "/routing rule",
        "/ip address",
        "/ipv6 address",
        "/ip dhcp-server",
        "/ipv6 dhcp-server option",
        "/ipv6 dhcp-server",
        "/ip firewall address-list",
        "/ipv6 firewall address-list",
        "/ip firewall",
        "/ipv6 firewall",
        "/ip ipsec profile",
        "/ip ipsec proposal",
        "/ip ipsec mode-config",
        "/ip ipsec policy group",
        "/ip ipsec peer",
        "/ip ipsec identity",
        "/ip ipsec policy",
        "/routing rpki",
        "/routing filter rule",
        "/routing bgp instance",
        "/routing bgp connection",
        "/routing bgp vpn",
        "/routing bgp evpn",
        "/routing bgp vpls",
        "/routing ospf instance",
        "/routing ospf area",
        "/routing ospf area range",
        "/routing ospf interface-template",
        "/routing ospf static-neighbor",
        "/routing ospf interface",
        "/routing isis instance",
        "/routing isis interface-template",
        "/mpls interface",
        "/mpls ldp",
        "/mpls ldp interface",
        "/mpls ldp neighbor",
        "/mpls traffic-eng interface",
        "/mpls traffic-eng path",
        "/mpls traffic-eng tunnel",
        "/ip",
        "/ipv6",
        "/routing",
        "/interface ethernet switch",
        "/snmp community",
        "/snmp",
        "/tool",
        "/radius",
        "/user group",
        "/user",
        "/system logging action",
        "/system",
    ];

    private static readonly HAS_DYNAMIC_ENTRIES = new Set([
        "/ip route",
        "/ipv6 route",
        "/ip address",
        "/ipv6 address",
        "/ip arp",
        "/ip firewall address-list",
        "/ipv6 firewall address-list",
        "/ip firewall filter",
        "/ipv6 firewall filter",
        "/ip firewall nat",
        "/ipv6 firewall nat",
        "/ip firewall mangle",
        "/ipv6 firewall mangle",
        "/ip firewall raw",
        "/ipv6 firewall raw",
        "/ip dhcp-server lease",
        "/interface bridge vlan",
        "/routing ospf interface",
        "/ipv6 nd prefix",
        "/queue simple",
        "/mpls ldp neighbor",
    ]);

    private static readonly CHANGED_IN_PLACE = new Set(["/interface vlan"]);

    private static readonly FLAGS_SET = new Set([
        "/routing ospf area",
        "/routing ospf interface-template",
        "/routing isis interface-template",
    ]);

    /** A session uses a new value of these properties only after a restart. */
    private static readonly RESTART_ON: Record<string, string[]> = { "/routing bgp connection": ["routing-table"] };

    private static readonly REPLACED_ON_CHANGE = new Set(["/routing bgp evpn"]);

    private static readonly OSPF_INSTANCE = "/routing ospf instance";

    private static readonly SESSION_CLOSE_SECONDS = 30;

    private static readonly LDP_FILTERS = ["/mpls ldp accept-filter", "/mpls ldp advertise-filter"];

    private static readonly LDP_CLOSE_SECONDS = 15;

    private static readonly REMOVAL_WAIT_SECONDS: Record<string, number> = { "/ipv6 nd prefix": 30 };

    private static readonly MAKES_ENTRY_IN: Record<string, { menu: string; seconds: number }> = {
        "/ip vrf": { menu: "/routing table", seconds: 30 },
    };

    private static readonly ROUTES = new Set(["/ip route", "/ipv6 route"]);

    private static readonly LIST_PROPERTIES = new Set(["topics"]);

    private static readonly OLD_RULES = "frameworkOldRules";

    private readonly problems: string[] = [];

    private constructor(private readonly sendSecrets: boolean) {}

    static of(desired: string, current: string, options: Pick<ApplyOptions, "secrets">): Plan {
        const want = RouterOsExport.parse(desired);
        const have = RouterOsExport.parse(current);
        const planner = new RouterOsPlan(options.secrets);
        planner.problems.push(...RouterOsPlan.trafficEngineeringRemovals(want, have));

        const owned = (command: Command) => !(command.menu.endsWith("address-list") && want.generated.has(command.attrs.list ?? ""));
        const wantedByMenu = RouterOsPlan.byMenu([...want.commands.filter(owned), ...RouterOsPlan.unnamedPorts(want, have)]);
        const existingByMenu = RouterOsPlan.byMenu(have.commands.filter(owned));
        const bridgePorts = existingByMenu.get(RouterOsPlan.BRIDGE_PORT) ?? [];
        const joining = RouterOsPlan.joiningLag(wantedByMenu, bridgePorts);
        if (joining.length)
            existingByMenu.set(
                RouterOsPlan.BRIDGE_PORT,
                bridgePorts.filter((port) => !joining.includes(port))
            );
        const afterVrfs = planner.joiningAfterVrfs(wantedByMenu, existingByMenu);

        const menus = [...new Set([...wantedByMenu.keys(), ...existingByMenu.keys()])].sort(
            (a, b) => RouterOsPlan.rank(a) - RouterOsPlan.rank(b) || a.localeCompare(b)
        );
        const first: Step[] = [];
        const last: Step[] = [];

        for (const menu of menus) {
            const wanted = wantedByMenu.get(menu) ?? [];
            const existing = existingByMenu.get(menu) ?? [];

            let menuPlan: MenuPlan;
            if (menu === "/certificate") menuPlan = RouterOsPlan.certificates(wanted, existing);
            else if (RouterOsExport.ORDERED.has(menu)) menuPlan = planner.ordered(menu, wanted, existing);
            else {
                menuPlan = planner.entries(menu, wanted, existing);
                const settings = planner.settings(menu, wanted, existing);
                if (settings) menuPlan.first.unshift(settings);
            }

            if (menu === RouterOsPlan.BONDING && joining.length) first.push(RouterOsPlan.leavingBridge(joining));
            if (menu === RouterOsPlan.VRF) last.unshift(...afterVrfs);
            first.push(...menuPlan.first);
            last.unshift(...menuPlan.last);
        }

        const restart = RouterOsPlan.ldpRestart(want, first);
        if (restart) first.push(restart);

        return { steps: [...first, ...last], problems: planner.problems };
    }

    private static unnamedPorts(want: Parsed, have: Parsed): Command[] {
        const stated = new Set(
            want.commands.filter((command) => command.menu === RouterOsPlan.ETHERNET).map((command) => command.selector)
        );

        return have.ports
            .map((port) => RouterOsSyntax.port(port))
            .filter((selector) => !stated.has(selector))
            .map((selector): Command => ({ menu: RouterOsPlan.ETHERNET, verb: "set", selector, flags: [], attrs: { disabled: "yes" } }));
    }

    private static joiningLag(wanted: Map<string, Command[]>, bridgePorts: Command[]): Command[] {
        const members = new Set((wanted.get(RouterOsPlan.BONDING) ?? []).flatMap((lag) => (lag.attrs.slaves ?? "").split(",")));
        return bridgePorts.filter((port) => members.has(port.attrs.interface ?? ""));
    }

    private static leavingBridge(ports: Command[]): Step {
        const menu = RouterOsPlan.BRIDGE_PORT;
        return {
            title: menu,
            show: ports.map((port) => `- ${RouterOsExport.canonical(port)}`),
            send: ports.map((port) => `${menu} remove ${RouterOsPlan.find(menu, RouterOsExport.selector(port))}`),
        };
    }

    private static members(list: string | undefined): string[] {
        return (list ?? "").split(",").filter(Boolean);
    }

    private static leavingVrfs(wanted: Map<string, Command[]>, existing: Map<string, Command[]>): Set<string> {
        const kept = new Map(
            (wanted.get(RouterOsPlan.VRF) ?? []).map((vrf) => [vrf.attrs.name, RouterOsPlan.members(vrf.attrs.interfaces)])
        );
        const leaving = (vrf: Command) =>
            RouterOsPlan.members(vrf.attrs.interfaces).filter((name) => !kept.get(vrf.attrs.name)?.includes(name));
        return new Set((existing.get(RouterOsPlan.VRF) ?? []).flatMap(leaving));
    }

    /** A port can join a bridge or a LAG only after its VRF releases the port. */
    private joiningAfterVrfs(wanted: Map<string, Command[]>, existing: Map<string, Command[]>): Step[] {
        const leaving = RouterOsPlan.leavingVrfs(wanted, existing);
        if (!leaving.size) return [];

        const ports: Step = { title: `${RouterOsPlan.BRIDGE_PORT}, after the VRF releases the ports`, show: [], send: [] };
        const bridged = new Set((existing.get(RouterOsPlan.BRIDGE_PORT) ?? []).map((port) => port.attrs.interface));
        const joins = (port: Command) => leaving.has(port.attrs.interface ?? "") && !bridged.has(port.attrs.interface);
        const wantedPorts = wanted.get(RouterOsPlan.BRIDGE_PORT) ?? [];
        for (const port of wantedPorts.filter(joins)) {
            ports.show.push(`+ ${RouterOsExport.canonical(port)}`);
            ports.send.push(RouterOsPlan.line(RouterOsPlan.BRIDGE_PORT, "add", "", port.flags, port.attrs));
        }
        if (ports.send.length)
            wanted.set(
                RouterOsPlan.BRIDGE_PORT,
                wantedPorts.filter((port) => !joins(port))
            );

        const lags: Step = { title: `${RouterOsPlan.BONDING}, after the VRF releases the ports`, show: [], send: [] };
        const slavesNow = new Map(
            (existing.get(RouterOsPlan.BONDING) ?? []).map((lag) => [lag.attrs.name, RouterOsPlan.members(lag.attrs.slaves)])
        );
        const untilOut = (lag: Command): Command => {
            const slaves = RouterOsPlan.members(lag.attrs.slaves);
            const now = slavesNow.get(lag.attrs.name);
            const late = slaves.filter((slave) => leaving.has(slave) && !now?.includes(slave));
            if (!late.length) return lag;

            const early = slaves.filter((slave) => !late.includes(slave));
            if (!early.length && !now) {
                this.problems.push(
                    `/interface bonding ${lag.attrs.name}: The VRF must release each member of this LAG, ${late.join(", ")}, but a VRF does not release a LAG member. First apply with these ports out of the VRF and out of the LAG. Then apply with the LAG.`
                );
                return lag;
            }

            const selector = RouterOsPlan.find(RouterOsPlan.BONDING, RouterOsExport.selector(lag));
            lags.show.push(`~ ${JSON.stringify(RouterOsExport.identity(lag))} slaves=${lag.attrs.slaves}`);
            lags.send.push(RouterOsPlan.line(RouterOsPlan.BONDING, "set", selector, [], { slaves: lag.attrs.slaves! }));
            return { ...lag, attrs: { ...lag.attrs, slaves: (early.length ? early : now!).join(",") } };
        };
        const wantedLags = wanted.get(RouterOsPlan.BONDING);
        if (wantedLags) wanted.set(RouterOsPlan.BONDING, wantedLags.map(untilOut));

        return [ports, lags].filter((step) => step.send.length);
    }

    private static rank(menu: string): number {
        let best = RouterOsPlan.ORDER.length;
        let bestLength = 0;
        RouterOsPlan.ORDER.forEach((prefix, index) => {
            const matches = menu === prefix || menu.startsWith(`${prefix} `);
            if (matches && prefix.length > bestLength) {
                best = index;
                bestLength = prefix.length;
            }
        });
        return best;
    }

    private static quote(value: string): string {
        return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\$/g, "\\$")}"`;
    }

    private static value(raw: string): string {
        return /^[\w.:/@,!-]+$/.test(raw) ? raw : RouterOsPlan.quote(raw);
    }

    private static findValue(property: string, raw: string): string {
        if (RouterOsPlan.LIST_PROPERTIES.has(property)) return RouterOsPlan.quote(raw.split(",").join(";"));

        return /^[\w.:-]+$/.test(raw) ? raw : RouterOsPlan.quote(raw);
    }

    private static find(menu: string, id: Record<string, string>): string {
        const conditions = Object.entries(id).map(([property, raw]) => {
            const route = RouterOsPlan.ROUTES.has(menu);
            if (route && property === "routing-table" && raw === "main") return "(routing-table=main or !routing-table)";
            if (property === "vrf" && raw === "main") return "(vrf=main or !vrf)";
            if (route && property === "gateway" && raw === "") return "!gateway";
            return `${property}=${RouterOsPlan.findValue(property, raw)}`;
        });
        if (RouterOsPlan.HAS_DYNAMIC_ENTRIES.has(menu)) conditions.push("!dynamic");
        return `[ find ${conditions.join(" and ")} ]`;
    }

    private static waitForDynamic(menu: string, entry: Command): string | undefined {
        const seconds = RouterOsPlan.REMOVAL_WAIT_SECONDS[menu];
        if (seconds === undefined) return undefined;

        const conditions = Object.entries(RouterOsExport.selector(entry)).map(
            ([property, raw]) => `${property}=${RouterOsPlan.findValue(property, raw)}`
        );
        const dynamic = `[:len [${menu} find ${["dynamic", ...conditions].join(" and ")}]] > 0`;
        return `:local waited 0; :while (${dynamic} && $waited < ${seconds}) do={ :delay 1s; :set waited ($waited + 1) }`;
    }

    private static adding(menu: string, entry: Command): string[] {
        const add = RouterOsPlan.line(menu, "add", "", entry.flags, entry.attrs);
        const made = RouterOsPlan.MAKES_ENTRY_IN[menu];
        const name = entry.attrs.name;
        if (!made || name === undefined) return [add];

        const missing = `[:len [${made.menu} find name=${RouterOsPlan.findValue("name", name)}]] = 0`;
        return [add, `:local waited 0; :while (${missing} && $waited < ${made.seconds}) do={ :delay 1s; :set waited ($waited + 1) }`];
    }

    private static line(menu: string, verb: string, selector: string, flags: string[], attrs: Record<string, string>): string {
        const properties = Object.entries(attrs).map(([property, raw]) => `${property}=${RouterOsPlan.value(raw)}`);
        return [menu, verb, selector, ...flags, ...properties].filter(Boolean).join(" ");
    }

    private static setLines(menu: string, selector: string, update: Record<string, string>, flags: string[] = []): string[] {
        const cleared = (RouterOsExport.UNSET[menu] ?? []).filter((property) => update[property] === "");
        const values = Object.fromEntries(Object.entries(update).filter(([property]) => !cleared.includes(property)));
        const set = Object.keys(values).length || flags.length ? [RouterOsPlan.line(menu, "set", selector, flags, values)] : [];

        return [...cleared.map((property) => `${menu} unset ${selector} ${property}`), ...set];
    }

    private static trafficEngineeringRemovals(want: Parsed, have: Parsed): string[] {
        return have.commands.flatMap((command) => {
            if (command.menu !== RouterOsPlan.OSPF_INSTANCE || command.attrs["mpls-te-area"] === undefined) return [];
            const name = command.attrs.name ?? "";
            const wanted = want.commands.find((other) => other.menu === command.menu && other.attrs.name === name);
            if (wanted?.attrs["mpls-te-area"] !== undefined) return [];
            return [
                `${command.menu} ${name}: Circuit does not disable the traffic engineering of OSPF. In each test, this change crashed the routing process of RouterOS 7.24. Keep traffic_engineering on the area. As an alternative, disable it manually when all routing protocols of the router can restart. Then apply.`,
            ];
        });
    }

    private static untilSessionCloses(connection: Command): string {
        const [address = ""] = (connection.attrs["remote.address"] ?? "").split("/");
        const open = `[:len [/routing bgp session find where remote.address=${RouterOsPlan.findValue("remote.address", address)}]] > 0`;
        return `:local waited 0; :while (${open} and $waited < ${RouterOsPlan.SESSION_CLOSE_SECONDS}) do={ :delay 1s; :set waited ($waited + 1) }`;
    }

    private static ldpRestart(want: Parsed, first: readonly Step[]): Step | undefined {
        const changed = first.some((step) => RouterOsPlan.LDP_FILTERS.some((menu) => step.title.startsWith(`${menu},`)));
        const kept = want.commands.some((command) => command.menu === "/mpls ldp" && (command.attrs.vrf ?? "main") === "main");
        if (!changed || !kept) return undefined;

        const instance = RouterOsPlan.find("/mpls ldp", { vrf: "main" });
        const open = "[:len [/mpls ldp neighbor find where dynamic]] > 0";
        return {
            title: "/mpls ldp",
            show: [
                "~ restart LDP, because it uses new label filters only in new sessions. Its labels and pseudowires are down for a moment",
            ],
            send: [
                `/mpls ldp set ${instance} disabled=yes`,
                `:local waited 0; :while (${open} and $waited < ${RouterOsPlan.LDP_CLOSE_SECONDS}) do={ :delay 1s; :set waited ($waited + 1) }`,
                `/mpls ldp set ${instance} disabled=no`,
            ],
        };
    }

    private static describe(attrs: Record<string, string>): string {
        return Object.entries(attrs)
            .map(([property, raw]) => `${property}=${raw}`)
            .join(" ");
    }

    private static byMenu(commands: Command[]): Map<string, Command[]> {
        const groups = new Map<string, Command[]>();

        for (const command of commands) {
            const group = groups.get(command.menu) ?? [];
            group.push(command);
            groups.set(command.menu, group);
        }

        return groups;
    }

    private changes(wanted: Command, existing: Command | undefined, label: string): Record<string, string> {
        const want = RouterOsExport.normal(wanted);
        const have = existing ? RouterOsExport.normal(existing) : {};
        const result: Record<string, string> = {};

        for (const [property, desired] of Object.entries(want)) {
            if (have[property] !== desired) result[property] = desired;
        }

        for (const property of Object.keys(have)) {
            if (property in want) continue;
            if (RouterOsExport.isSecretMarker(wanted.attrs[property] ?? "")) continue;

            const clearedWith = RouterOsExport.CLEARED_WITH[wanted.menu]?.[property];
            if (clearedWith && !(clearedWith in want)) continue;
            if (RouterOsExport.MADE_BY_DEVICE[wanted.menu]?.includes(property)) continue;

            const fallback = RouterOsExport.defaultOf(wanted, property);
            if (fallback === undefined) {
                this.problems.push(
                    `${label}: The device has ${property}=${have[property]}, and Circuit does not know the default of this property. Add the default to DEFAULTS.`
                );
            } else {
                result[property] = fallback;
            }
        }

        if (this.sendSecrets) {
            for (const [property, raw] of Object.entries(wanted.attrs)) {
                if (RouterOsExport.SECRET_KEYS.has(property) || RouterOsExport.isSecretMarker(raw)) result[property] = raw;
            }
        }

        for (const [property, secret] of Object.entries(RouterOsExport.SECRET_WITH[wanted.menu] ?? {})) {
            const raw = wanted.attrs[secret];
            if (result[property] && raw !== undefined) result[secret] = raw;
        }

        return result;
    }

    private settings(menu: string, wanted: Command[], existing: Command[]): Step | undefined {
        const step: Step = { title: menu, show: [], send: [] };
        const wantedBySelector = new Map(wanted.filter((item) => item.verb === "set").map((item) => [item.selector, item]));
        const existingBySelector = new Map(existing.filter((item) => item.verb === "set").map((item) => [item.selector, item]));

        for (const selector of new Set([...wantedBySelector.keys(), ...existingBySelector.keys()])) {
            const want = wantedBySelector.get(selector);
            const have = existingBySelector.get(selector);
            const target = want ?? { ...have!, attrs: {} };
            const update = this.changes(target, have, `${menu} ${selector}`);
            if (!Object.keys(update).length) continue;

            step.show.push(`~ set ${selector} ${RouterOsPlan.describe(update)}`.replace(/\s+/g, " "));
            step.send.push(...RouterOsPlan.setLines(menu, selector, update));
        }

        return step.send.length ? step : undefined;
    }

    private entries(menu: string, wanted: Command[], existing: Command[]): MenuPlan {
        const result: MenuPlan = { first: [], last: [] };
        const changeStep: Step = { title: menu, show: [], send: [] };
        const removeStep: Step = { title: menu, show: [], send: [] };
        const key = (c: Command) => JSON.stringify(RouterOsExport.identity(c));

        const wantedEntries = wanted.filter((item) => item.verb === "add");
        const existingEntries = existing.filter((item) => item.verb === "add");

        const existingByKey = new Map<string, Command>();

        for (const entry of existingEntries) {
            const entryKey = key(entry);
            if (existingByKey.has(entryKey))
                this.problems.push(
                    `${menu}: Two entries have the same ${entryKey}. Thus Circuit cannot select only one of them. Remove one of them on the device.`
                );
            existingByKey.set(entryKey, entry);
        }

        const kept = new Set<string>();

        const wantedKeys = new Set(wantedEntries.map(key));
        const sameName = new Map(
            existingEntries
                .filter((entry) => entry.attrs.name !== undefined && !wantedKeys.has(key(entry)))
                .map((entry) => [entry.attrs.name!, entry])
        );

        for (const entry of wantedEntries) {
            const entryKey = key(entry);
            kept.add(entryKey);
            let current = existingByKey.get(entryKey);

            const namesake = !current && entry.attrs.name !== undefined ? sameName.get(entry.attrs.name) : undefined;
            if (namesake) {
                kept.add(key(namesake));

                if (RouterOsPlan.CHANGED_IN_PLACE.has(menu)) {
                    current = namesake;
                } else {
                    changeStep.show.push(`~ replace ${RouterOsExport.canonical(entry)}`);
                    changeStep.send.push(`${menu} remove ${RouterOsPlan.find(menu, RouterOsExport.selector(namesake))}`);
                    changeStep.send.push(...RouterOsPlan.adding(menu, entry));
                    continue;
                }
            }

            if (!current) {
                changeStep.show.push(`+ ${RouterOsExport.canonical(entry)}`);
                const wait = RouterOsPlan.waitForDynamic(menu, entry);
                if (wait) changeStep.send.push(wait);
                changeStep.send.push(...RouterOsPlan.adding(menu, entry));
                continue;
            }

            const flagsDiffer = [...entry.flags].sort().join() !== [...current.flags].sort().join();
            if (flagsDiffer && !RouterOsPlan.FLAGS_SET.has(menu)) {
                changeStep.show.push(`~ replace ${RouterOsExport.canonical(entry)}`);
                removeStep.send.push(`${menu} remove ${RouterOsPlan.find(menu, RouterOsExport.selector(current))}`);
                changeStep.send.push(RouterOsPlan.line(menu, "add", "", entry.flags, entry.attrs));
                continue;
            }

            const update = this.changes(entry, current, `${menu} ${entryKey}`);
            const flags = [
                ...entry.flags.filter((flag) => !current.flags.includes(flag)),
                ...current.flags.filter((flag) => !entry.flags.includes(flag)).map((flag) => `!${flag}`),
            ];
            if (!Object.keys(update).length && !flags.length) continue;

            const selector = RouterOsPlan.find(menu, RouterOsExport.selector(current));
            if (RouterOsPlan.REPLACED_ON_CHANGE.has(menu)) {
                changeStep.show.push(`~ replace ${RouterOsExport.canonical(entry)}`);
                changeStep.send.push(`${menu} remove ${selector}`);
                changeStep.send.push(...RouterOsPlan.adding(menu, entry));
                continue;
            }

            const restartsOn = (RouterOsPlan.RESTART_ON[menu] ?? []).filter((property) => property in update);
            if (restartsOn.length) {
                changeStep.show.push(
                    `~ ${entryKey} ${RouterOsPlan.describe(update)} (the session restarts, because it uses a new ${restartsOn.join(" and ")} only after a restart)`
                );
                changeStep.send.push(...RouterOsPlan.setLines(menu, selector, { disabled: "yes", ...update }));
                changeStep.send.push(RouterOsPlan.untilSessionCloses(current));
                changeStep.send.push(RouterOsPlan.line(menu, "set", selector, [], { disabled: "no" }));
                continue;
            }

            changeStep.show.push(`~ ${entryKey} ${[...flags, RouterOsPlan.describe(update)].join(" ").trim()}`);
            changeStep.send.push(...RouterOsPlan.setLines(menu, selector, update, flags));
        }

        const removed = existingEntries.filter((entry) => !kept.has(key(entry)));
        const wholeLists = new Set<string>();
        if (menu.endsWith("address-list")) {
            for (const entry of removed) {
                const list = entry.attrs.list!;
                if (!wantedEntries.some((candidate) => candidate.attrs.list === list)) wholeLists.add(list);
            }
        }

        for (const list of wholeLists) {
            const count = removed.filter((entry) => entry.attrs.list === list).length;
            removeStep.show.push(`- list ${list}, ${count} entr${count === 1 ? "y" : "ies"}`);
            removeStep.send.push(`${menu} remove [ find list=${RouterOsPlan.quote(list)} and !dynamic ]`);
        }

        for (const entry of RouterOsPlan.onOthersFirst(menu, removed)) {
            if (wholeLists.has(entry.attrs.list ?? "")) continue;

            removeStep.show.push(`- ${RouterOsExport.canonical(entry)}`);
            removeStep.send.push(`${menu} remove ${RouterOsPlan.find(menu, RouterOsExport.selector(entry))}`);
        }

        if (changeStep.send.length) result.first.push(changeStep);
        if (removeStep.send.length) result.last.push(removeStep);
        return result;
    }

    private static onOthersFirst(menu: string, removed: Command[]): Command[] {
        if (menu !== "/interface vlan") return removed;

        const parentOf = new Map(removed.map((entry) => [entry.attrs.name, entry.attrs.interface]));
        const depth = (entry: Command): number => {
            let count = 0;
            for (let on = entry.attrs.interface; on !== undefined && parentOf.has(on) && count < removed.length; on = parentOf.get(on))
                count++;
            return count;
        };
        return [...removed].sort((a, b) => depth(b) - depth(a));
    }

    private static certificates(wanted: Command[], existing: Command[]): MenuPlan {
        const menu = "/certificate";
        const result: MenuPlan = { first: [], last: [] };
        const install: Step = { title: menu, show: [], send: [] };
        const remove: Step = { title: menu, show: [], send: [] };
        const existingByName = new Map(existing.map((item) => [item.attrs.name, item]));
        const wantedNames = new Set(wanted.map((item) => item.attrs.name));
        const renamed = new Set<string>();

        for (const entry of wanted) {
            const name = entry.attrs.name!;
            const current = existingByName.get(name);
            if (current && RouterOsExport.canonical(current) === RouterOsExport.canonical(entry)) continue;

            const sameCertificate = existing.find(
                (item) =>
                    !wantedNames.has(item.attrs.name) &&
                    !renamed.has(item.attrs.name!) &&
                    item.attrs.fingerprint === entry.attrs.fingerprint &&
                    item.attrs["private-key"] === entry.attrs["private-key"]
            );

            if (!current && sameCertificate) {
                const oldName = sameCertificate.attrs.name!;
                renamed.add(oldName);
                install.show.push(`~ rename ${oldName} to ${name}`);
                install.send.push(`${menu} set [ find name=${RouterOsPlan.quote(oldName)} ] name=${RouterOsPlan.quote(name)}`);
                continue;
            }

            install.show.push(`${current ? "~" : "+"} install ${name}`);
            if (current) install.send.push(`${menu} remove [ find name=${RouterOsPlan.quote(name)} ]`);
            install.send.push(RouterOsPlan.INSTALL_CERTIFICATE + name);
        }

        for (const entry of existing) {
            if (wantedNames.has(entry.attrs.name) || renamed.has(entry.attrs.name!)) continue;

            remove.show.push(`- ${entry.attrs.name}`);
            remove.send.push(`${menu} remove [ find name=${RouterOsPlan.quote(entry.attrs.name!)} ]`);
        }

        if (install.send.length) result.first.push(install);
        if (remove.send.length) result.last.push(remove);
        return result;
    }

    private ordered(menu: string, wanted: Command[], existing: Command[]): MenuPlan {
        const result: MenuPlan = { first: [], last: [] };
        const secret = (item: Command) =>
            Object.entries(item.attrs).some(
                ([property, raw]) => RouterOsExport.SECRET_KEYS.has(property) || RouterOsExport.isSecretMarker(raw)
            );
        const same =
            wanted.map((item) => RouterOsExport.canonical(item)).join("\n") ===
            existing.map((item) => RouterOsExport.canonical(item)).join("\n");
        if (same && !(this.sendSecrets && wanted.some(secret))) return result;

        const oldRules = RouterOsPlan.OLD_RULES;
        const where = RouterOsPlan.HAS_DYNAMIC_ENTRIES.has(menu) ? " where !dynamic" : "";
        const hasChains = [...wanted, ...existing].some((item) => item.attrs.chain !== undefined);
        const keptChains = new Set(wanted.map((item) => item.attrs.chain ?? ""));
        const droppedChains = [...new Set(existing.map((item) => item.attrs.chain ?? ""))].filter((chain) => !keptChains.has(chain));
        const chainStep = (chain: string, show: string[]): Step => {
            const selector = `[ find chain=${RouterOsPlan.quote(chain)}${RouterOsPlan.HAS_DYNAMIC_ENTRIES.has(menu) ? " and !dynamic" : ""} ]`;
            return { title: `${menu} chain ${chain}`, show, send: [`${menu} remove ${selector}`] };
        };

        if (hasChains && !wanted.length) {
            for (const chain of droppedChains) {
                const rules = existing.filter((item) => (item.attrs.chain ?? "") === chain);
                result.last.push(
                    chainStep(
                        chain,
                        rules.map((item) => `- ${RouterOsExport.canonical(item)}`)
                    )
                );
            }
            return result;
        }

        let removeOld = `${menu} remove $${oldRules}`;
        if (hasChains) {
            const keep = [...keptChains].map((chain) => RouterOsPlan.quote(chain)).join(";");
            const inKeptChain = `[:typeof [:find $keep [${menu} get $id chain]]] != "nil"`;
            removeOld = `:local keep {${keep}}; :foreach id in=$${oldRules} do={ :if (${inKeptChain}) do={ ${menu} remove $id } }`;
        }

        const send = [
            `:global ${oldRules} [${menu} find${where}]`,
            ...wanted.map((item) => RouterOsPlan.line(menu, "add", "", item.flags, item.attrs)),
            `:global ${oldRules}; ${removeOld}; /system script environment remove [find name="${oldRules}"]`,
        ];
        const show = [
            ...existing.map((item) => `- ${RouterOsExport.canonical(item)}`),
            ...wanted.map((item) => `+ ${RouterOsExport.canonical(item)}`),
        ];
        result.first.push({ title: `${menu}, in the sequence of the config`, show, send });

        if (hasChains) {
            for (const chain of droppedChains) result.last.push(chainStep(chain, [`- chain ${chain}`]));
        }

        return result;
    }
}
