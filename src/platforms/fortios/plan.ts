import type { ApplyOptions, Plan, Step } from "../platform";
import { FortiOsDos } from "./dos";
import { FortiOsFactory } from "./factory";
import { FortiOsNp6 } from "./np6";
import { FortiOsFirewall } from "./firewall";
import { FortiOsLags } from "./lags";
import type { Swaps } from "./lags";
import { FortiOsQos } from "./qos";
import { FortiOsRender } from "./render";
import { FortiOsRouting } from "./routing";
import { FortiOsShaping } from "./shaping";
import { FortiOsSoftClear } from "./soft-clear";
import { FortiOsNode, FortiOsTree } from "./tree";
import type { Entry } from "./tree";
import { FortiOsVdoms } from "./vdoms";

type Table = {
    factory?: readonly string[];
    ordered?: true;
    numbered?: { keys: readonly (readonly string[])[]; prefix?: string };
    byContent?: true;
    created?: (entry: FortiOsNode) => readonly string[];
    fixed?: readonly string[];
    distinct?: true;
    removedFirst?: true;
    builtIn?: true;
    swaps?: Swaps;
};

type Context = { section: string; secrets: boolean };

type Diff = { send: string[]; show: string[]; removals: string[]; removed: string[] };

type Release = { freed: Set<string>; gone: Set<string>; trims: { id: string; members: string[] }[]; swaps: Swaps; deferred: Set<string> };

export class FortiOsPlan {
    private static readonly BY_COMMENTS: Table["numbered"] = { keys: [["comments"]] };

    private static readonly ORDERED: Table = { ordered: true, numbered: FortiOsPlan.BY_COMMENTS };

    private static readonly ROUTES: Table = { numbered: { keys: [["comment"]] }, distinct: true };

    private static readonly TABLES: Record<string, Table> = {
        "system interface": {
            factory: ["modem", "ssl.root", ...[0, 1, 2, 3, 4, 5, 6, 7].flatMap((chip) => [`npu${chip}_vlink0`, `npu${chip}_vlink1`])],
            created: (entry) => {
                if (entry.settings.get("type") === "aggregate") return ["device-identification", "lldp-transmission"];
                if (entry.settings.has("interface") && !entry.settings.has("type")) return ["device-identification", "role"];
                return [];
            },
            fixed: ["type", "interface"],
        },
        "system accprofile": { factory: ["prof_admin"] },
        "user group": { factory: ["SSO_Guest_Users", "Guest-group"] },
        "vpn certificate local": { factory: FortiOsFactory.CERTIFICATES },
        "system session-helper": { byContent: true },
        "firewall address": { factory: FortiOsFactory.ADDRESSES },
        "firewall address6": { factory: ["SSLVPN_TUNNEL_IPv6_ADDR1", "all", "none"] },
        "firewall addrgrp": { factory: ["G Suite", "Microsoft Office 365"] },
        "firewall service custom": { factory: FortiOsFactory.SERVICES },
        "firewall policy": FortiOsPlan.ORDERED,
        "firewall policy6": FortiOsPlan.ORDERED,
        "firewall policy64": FortiOsPlan.ORDERED,
        [FortiOsDos.SECTIONS.ipv4]: FortiOsPlan.ORDERED,
        [FortiOsDos.SECTIONS.ipv6]: FortiOsPlan.ORDERED,
        "firewall shaper traffic-shaper": { factory: FortiOsShaping.FACTORY_SHAPERS },
        "firewall shaping-policy": { ordered: true, numbered: { keys: [["name"]] } },
        "firewall local-in-policy": FortiOsPlan.ORDERED,
        "firewall local-in-policy6": FortiOsPlan.ORDERED,
        "firewall central-snat-map": FortiOsPlan.ORDERED,
        "firewall acl": { numbered: FortiOsPlan.BY_COMMENTS },
        "firewall acl6": { numbered: FortiOsPlan.BY_COMMENTS },
        "firewall vip": { numbered: { keys: [["comment"], ["extintf", "extip", "protocol", "extport"]], prefix: "dnat-" } },
        "router static": FortiOsPlan.ROUTES,
        "router static6": FortiOsPlan.ROUTES,
        "system proxy-arp": { numbered: { keys: [["interface", "ip"]] } },
        "system dhcp server": { numbered: { keys: [["interface", "default-gateway", "netmask"]] }, removedFirst: true },
        [FortiOsNp6.SECTION]: { builtIn: true },
    };

    private static readonly IGNORED = new Set(["uuid", "snmp-index"]);

    private static readonly IGNORED_IN: Record<string, readonly string[]> = {
        "system global": ["cfg-save", "cfg-revert-timeout", "alias"],
    };

    private static readonly KEPT: Record<string, readonly string[]> = {
        "vpn certificate local": ["certificate", "private-key"],
        "vpn certificate ca": ["ca"],
        "vpn certificate crl": ["http-url"],
    };

    private static readonly DENY = { action: "deny" };

    private static readonly OSPF_DEFAULTS = {
        advertise: "enable",
        "default-cost": "10",
        "nssa-default-information-originate-metric": "10",
        "hello-interval": "10",
        "dead-interval": "40",
    };

    private static readonly DEFAULTS: Record<string, Record<string, string>> = {
        "system global": {
            "admin-ssh-port": "22",
            "admin-sport": "443",
            "admin-port": "80",
            "admin-telnet-port": "23",
            "admin-ssh-grace-time": "120",
        },
        "system settings": { "bfd-desired-min-tx": "250", "bfd-required-min-rx": "250", "bfd-detect-mult": "3" },
        "system interface": { mtu: "1500" },
        "system snmp community": { "query-v2c-port": "161" },
        "system snmp user": { "query-port": "161" },
        "system dhcp server": { "dns-service": "specify" },
        "vpn ipsec phase1-interface": { peertype: "peer" },
        "vpn ipsec phase1": { peertype: "peer" },
        "router ospf": FortiOsPlan.OSPF_DEFAULTS,
        "router ospf6": FortiOsPlan.OSPF_DEFAULTS,
        "router isis": { "is-type": "level-1-2" },
        "firewall ippool": { "block-size": "128", "num-blocks-per-user": "8" },
        "system nat64": { "nat64-prefix": "64:ff9b::/96" },
        "firewall policy": FortiOsPlan.DENY,
        "firewall policy6": FortiOsPlan.DENY,
        "firewall policy64": FortiOsPlan.DENY,
        "firewall shaping-profile": {
            priority: "high",
            "guaranteed-bandwidth-percentage": "0",
            "maximum-bandwidth-percentage": "1",
            limit: String(FortiOsQos.DEPTH.default),
        },
        "firewall shaping-policy": { tos: "0x00", "diffservcode-forward": "000000" },
        "firewall local-in-policy": FortiOsPlan.DENY,
        "firewall local-in-policy6": FortiOsPlan.DENY,
        [FortiOsNp6.SECTION]: FortiOsNp6.DEFAULTS,
        [FortiOsDos.SECTIONS.ipv4]: FortiOsDos.DEFAULTS,
        [FortiOsDos.SECTIONS.ipv6]: FortiOsDos.DEFAULTS,
    };

    static readonly SECRET_KEYS = new Set(["private-key", "key-string"]);

    private static readonly CERTIFICATES = new Set(["certificate", "ca"]);

    private static readonly FIRST = new Set(["ntpsync", "auth-keychain-l1", "auth-keychain-l2", "tos"]);

    private static readonly SHARED = "guaranteed-bandwidth-percentage";

    private static readonly RESET_BY: Record<string, readonly string[]> = { "quarantine-log": ["quarantine"] };

    private static readonly LISTS = new Set([
        "allowaccess",
        "ip6-allowaccess",
        "member",
        "srcintf",
        "dstintf",
        "srcaddr",
        "dstaddr",
        "service",
        "src-filter",
        "dhcp-relay-ip",
    ]);

    private static readonly NAMES_INTERFACE = new Set([
        "device",
        "interface",
        "srcintf",
        "dstintf",
        "intf",
        "extintf",
        "update-source",
        "passive-interface",
        "phase1name",
    ]);

    private static readonly KEYED_BY_INTERFACE = new Set(["system dns-server"]);

    private static readonly INTERFACE_TABLES = new Set([
        "system interface",
        "system gre-tunnel",
        "system vxlan",
        "system pppoe-interface",
        "vpn ipsec phase1-interface",
    ]);

    private static readonly HELD_BY: Record<string, string> = { interface: "server-mode" };

    private static isSecret(value: string): boolean {
        return /<secret:|<redacted>/.test(value) || value.startsWith("ENC ");
    }

    private static canonical(key: string, value: string): string {
        if (value === FortiOsTree.UNSET) return FortiOsTree.UNSET;
        if (FortiOsPlan.isSecret(value) || FortiOsPlan.SECRET_KEYS.has(key)) return "<secret>";
        if (FortiOsPlan.CERTIFICATES.has(key)) return FortiOsTree.bare(value).replace(/\s+/g, "");

        const words = FortiOsTree.words(value).map(FortiOsTree.bare);
        return (FortiOsPlan.LISTS.has(key) ? words.sort() : words).join(" ");
    }

    private static changesFixed(table: Table | undefined, before: FortiOsNode, after: FortiOsNode): boolean {
        const value = (block: FortiOsNode, key: string) => FortiOsPlan.canonical(key, block.settings.get(key) ?? "");
        return (table?.fixed ?? []).some((key) => value(before, key) !== value(after, key));
    }

    private static isFactory(table: Table | undefined, entry: Entry): boolean {
        return table?.factory?.includes(FortiOsTree.bare(entry.id)) ?? false;
    }

    static clean(text: string): string {
        const root = FortiOsTree.parse(text);

        for (const [key, block] of root.blocks) {
            const { section } = FortiOsVdoms.scopeOf(key);
            const table = FortiOsPlan.TABLES[section];

            for (const [name, entry] of block.entries) if (FortiOsPlan.isFactory(table, entry)) block.entries.delete(name);
            for (const key of FortiOsPlan.IGNORED_IN[section] ?? []) block.settings.delete(key);
            FortiOsPlan.dropIgnored(block);

            const kept = FortiOsPlan.KEPT[section];
            if (!kept) continue;

            for (const { block: entry } of block.entries.values()) {
                for (const key of entry.settings.keys()) if (!kept.includes(key)) entry.settings.delete(key);
                entry.blocks.clear();
            }
        }

        return FortiOsTree.print(root);
    }

    private static dropIgnored(block: FortiOsNode): void {
        for (const key of block.settings.keys()) if (FortiOsPlan.IGNORED.has(key)) block.settings.delete(key);
        for (const child of block.blocks.values()) FortiOsPlan.dropIgnored(child);
        for (const { block: entry } of block.entries.values()) FortiOsPlan.dropIgnored(entry);
    }

    private static labelOf(path: string[]): string {
        return path.length ? `${path.join(" ")}: ` : "";
    }

    private static shown(sign: "+" | "-", path: string[], block: FortiOsNode): string[] {
        const label = FortiOsPlan.labelOf(path);
        const lines = FortiOsTree.lines(block).map((line) => `${sign} ${label}${line.trim()}`);
        return lines.length ? lines : [`${sign} ${path.join(" ")}`];
    }

    private static creation(entry: Entry, table: Table | undefined, id = entry.id): string[] {
        const unset = (table?.created?.(entry.block) ?? []).filter((key) => !entry.block.settings.has(key)).map((key) => `unset ${key}`);
        return [`edit ${id}`, ...FortiOsTree.lines(entry.block).map((line) => line.trim()), ...unset, "next"];
    }

    private static compare(
        path: string[],
        want: FortiOsNode,
        have: FortiOsNode,
        table: Table | undefined,
        top: boolean,
        context: Context
    ): Diff {
        const send: string[] = [];
        const show: string[] = [];
        const removals: string[] = [];
        const removed: string[] = [];
        const label = FortiOsPlan.labelOf(path);

        const nested = (header: string, wanted: FortiOsNode, held: FortiOsNode) => {
            const diff = FortiOsPlan.compare([...path, header], wanted, held, undefined, false, context);
            if (!diff.send.length) return;

            send.push(`config ${header}`, ...diff.send, "end");
            show.push(...diff.show);
        };

        const unset = (key: string, old: string) => {
            send.push(`unset ${key}`);
            show.push(`- ${label}set ${key} ${old}`);
        };

        const gone = [...have.settings].filter(([key]) => !want.settings.has(key) && !FortiOsPlan.IGNORED.has(key));
        for (const [key, old] of gone) if (FortiOsPlan.FIRST.has(key)) unset(key, old);

        for (const [header, child] of [...have.blocks].reverse()) if (!want.blocks.has(header)) nested(header, new FortiOsNode(), child);

        for (const [key, old] of gone.reverse()) if (!FortiOsPlan.FIRST.has(key)) unset(key, old);

        const sent = new Set<string>();
        for (const [key, value] of want.settings) {
            const old = have.settings.get(key);
            const current = old ?? FortiOsPlan.DEFAULTS[context.section]?.[key];
            const same = current !== undefined && FortiOsPlan.canonical(key, current) === FortiOsPlan.canonical(key, value);
            const reset = (FortiOsPlan.RESET_BY[key] ?? []).some((setting) => sent.has(setting));
            if (same && !reset && !(context.secrets && value.includes("<secret:"))) continue;

            sent.add(key);
            send.push(value === FortiOsTree.UNSET ? `unset ${key}` : `set ${key} ${value}`);
            if (old !== undefined && !same) show.push(`- ${label}set ${key} ${old}`);
            show.push(`+ ${label}set ${key} ${value}`);
        }

        for (const [header, child] of want.blocks) nested(header, child, have.blocks.get(header) ?? new FortiOsNode());

        const entries = table?.byContent
            ? FortiOsPlan.byContent(path, want, have)
            : table?.numbered
              ? FortiOsPlan.numbered(path, want, have, table, table.numbered, context)
              : FortiOsPlan.byId(path, want, have, table, context);
        const sharing = !top && [...have.entries.values()].some((entry) => entry.block.settings.has(FortiOsPlan.SHARED));
        if (sharing) {
            send.push(...entries.removals);
            show.push(...entries.removed);
        }
        send.push(...entries.send);
        show.push(...entries.show);

        if (top) {
            removals.push(...entries.removals);
            removed.push(...entries.removed);
        } else if (!sharing) {
            send.push(...entries.removals);
            show.push(...entries.removed);
        }

        return { send, show, removals, removed };
    }

    private static byId(path: string[], want: FortiOsNode, have: FortiOsNode, table: Table | undefined, context: Context): Diff {
        const send: string[] = [];
        const show: string[] = [];
        const removals: string[] = [];
        const removed: string[] = [];

        const raised = ([key, entry]: [string, Entry]) => {
            const share = (block: FortiOsNode | undefined) => Number(block?.settings.get(FortiOsPlan.SHARED) ?? 0);
            return share(entry.block) - share(have.entries.get(key)?.block);
        };
        const ordered = [...want.entries].sort((a, b) => raised(a) - raised(b));

        for (const [key, entry] of ordered) {
            const old = have.entries.get(key) ?? (table?.builtIn ? { id: entry.id, block: new FortiOsNode() } : undefined);
            const where = [...path, FortiOsTree.bare(entry.id)];

            const replaced = old && FortiOsPlan.changesFixed(table, old.block, entry.block);

            if (!old || replaced) {
                if (old) {
                    send.push(`delete ${old.id}`);
                    show.push(...FortiOsPlan.shown("-", where, old.block));
                }

                send.push(...FortiOsPlan.creation(entry, table));
                show.push(...FortiOsPlan.shown("+", where, entry.block));
                continue;
            }

            const last = table?.swaps?.get(key);
            if (last) {
                const members = `${entry.block.settings.get("member")} ${FortiOsTree.quote(last)}`;
                send.push(`edit ${entry.id}`, `set member ${members}`, "next");
                show.push(`+ ${FortiOsPlan.labelOf(where)}set member ${members}`);
                old.block.settings.set("member", members);
            }

            const diff = FortiOsPlan.compare(where, entry.block, old.block, undefined, false, context);
            if (!diff.send.length) continue;

            send.push(`edit ${entry.id}`, ...diff.send, "next");
            show.push(...diff.show);
        }

        if (table?.builtIn) {
            for (const [key, entry] of have.entries) {
                if (want.entries.has(key)) continue;

                const diff = FortiOsPlan.compare(
                    [...path, FortiOsTree.bare(entry.id)],
                    new FortiOsNode(),
                    entry.block,
                    undefined,
                    false,
                    context
                );
                if (!diff.send.length) continue;

                send.push(`edit ${entry.id}`, ...diff.send, "next");
                show.push(...diff.show);
            }

            return { send, show, removals, removed };
        }

        const gone = [...have.entries].filter(([key, entry]) => !want.entries.has(key) && !FortiOsPlan.isFactory(table, entry));
        gone.sort(([, a], [, b]) => Number(b.block.settings.has("interface")) - Number(a.block.settings.has("interface")));

        for (const [, entry] of gone) {
            removals.push(`delete ${entry.id}`);
            removed.push(...FortiOsPlan.shown("-", [...path, FortiOsTree.bare(entry.id)], entry.block));
        }

        return { send, show, removals, removed };
    }

    private static numbered(
        path: string[],
        want: FortiOsNode,
        have: FortiOsNode,
        table: Table,
        numbered: NonNullable<Table["numbered"]>,
        context: Context
    ): Diff {
        const send: string[] = [];
        const show: string[] = [];

        const pattern = new RegExp(`^${numbered.prefix ?? ""}(\\d+)$`);
        const numberOf = (entry: Entry) => Number(pattern.exec(FortiOsTree.bare(entry.id))?.[1] ?? NaN);

        const held = [...have.entries.values()].filter((entry) => !FortiOsPlan.isFactory(table, entry));
        const kept = new Map<string, Entry>();
        const unmatched = new Set(held.filter((entry) => Number.isInteger(numberOf(entry))));

        const keep = (key: string, old: Entry) => {
            kept.set(key, old);
            unmatched.delete(old);
        };

        const alike = Map.groupBy(unmatched, (old) => FortiOsPlan.signature(old.block, context.section));
        const same = (entry: Entry, old: Entry) => !FortiOsPlan.compare([], entry.block, old.block, undefined, false, context).send.length;

        for (const [key, entry] of want.entries) {
            const candidates = alike.get(FortiOsPlan.signature(entry.block, context.section)) ?? [];
            const index = candidates.findIndex((old) => same(entry, old));
            if (index !== -1) keep(key, candidates.splice(index, 1)[0]!);
        }

        for (const settings of numbered.keys) {
            const valueOf = (entry: Entry) => {
                const parts = settings.map((setting) => FortiOsPlan.canonical(setting, entry.block.settings.get(setting) ?? ""));
                return parts.some(Boolean) ? parts.join("\n") : undefined;
            };

            const changed = Map.groupBy(
                [...want.entries].filter(([key]) => !kept.has(key)),
                ([, entry]) => valueOf(entry)
            );
            const left = Map.groupBy(unmatched, valueOf);

            for (const [value, entries] of changed) {
                const old = left.get(value);
                if (value !== undefined && entries.length === 1 && old?.length === 1) keep(entries[0]![0], old[0]!);
            }
        }

        let next = Math.max(0, ...[...have.entries.values()].map(numberOf).filter(Number.isInteger)) + 1;
        const wanted: string[] = [];
        const replaced: string[] = [];

        for (const [key, entry] of want.entries) {
            const old = kept.get(key);

            if (!old) {
                const name = `${numbered.prefix ?? ""}${next++}`;
                const id = numbered.prefix ? FortiOsTree.quote(name) : name;
                wanted.push(id);
                send.push(...FortiOsPlan.creation(entry, table, id));
                show.push(...FortiOsPlan.shown("+", [...path, name], entry.block));
                continue;
            }

            wanted.push(old.id);

            const where = [...path, FortiOsTree.bare(old.id)];
            const diff = FortiOsPlan.compare(where, entry.block, old.block, undefined, false, context);
            if (!diff.send.length) continue;

            if (table.distinct) {
                replaced.push(`delete ${old.id}`);
                send.push(...FortiOsPlan.creation(entry, table, old.id));
                show.push(...FortiOsPlan.shown("-", where, old.block), ...FortiOsPlan.shown("+", where, entry.block));
                continue;
            }

            send.push(`edit ${old.id}`, ...diff.send, "next");
            show.push(...diff.show);
        }

        const keptEntries = new Set(kept.values());

        if (table.ordered) {
            const order = held.filter((entry) => keptEntries.has(entry)).map((entry) => entry.id);
            const moved = FortiOsPlan.moves(wanted, order);
            send.push(...moved);
            show.push(...moved.map((line) => `+ ${FortiOsPlan.labelOf(path)}${line}`));
        }

        const gone = held.filter((entry) => !keptEntries.has(entry));
        const removals = gone.map((entry) => `delete ${entry.id}`);
        const removed = gone.flatMap((entry) => FortiOsPlan.shown("-", [...path, FortiOsTree.bare(entry.id)], entry.block));

        if (table.distinct) return { send: [...replaced, ...removals, ...send], show: [...removed, ...show], removals: [], removed: [] };
        if (table.removedFirst) return { send: [...removals, ...send], show: [...removed, ...show], removals: [], removed: [] };
        return { send, show, removals, removed };
    }

    private static moves(wanted: readonly string[], held: readonly string[]): string[] {
        const order = [...held, ...wanted.filter((id) => !held.includes(id))];
        const send: string[] = [];

        for (let index = 0; index < wanted.length; index++) {
            const id = wanted[index]!;
            if (order[index] === id) continue;

            send.push(index === 0 ? `move ${id} before ${order[0]}` : `move ${id} after ${wanted[index - 1]}`);
            order.splice(order.indexOf(id), 1);
            order.splice(index, 0, id);
        }

        return send;
    }

    private static signature(block: FortiOsNode, section = ""): string {
        const defaults = FortiOsPlan.DEFAULTS[section] ?? {};
        const isDefault = (key: string, value: string) =>
            defaults[key] !== undefined && FortiOsPlan.canonical(key, defaults[key]) === FortiOsPlan.canonical(key, value);

        return [...block.settings]
            .filter(([key, value]) => !isDefault(key, value))
            .map(([key, value]) => `${key} ${FortiOsPlan.canonical(key, value)}`)
            .sort()
            .join("\n");
    }

    private static byContent(path: string[], want: FortiOsNode, have: FortiOsNode): Diff {
        const send: string[] = [];
        const show: string[] = [];
        const removals: string[] = [];
        const removed: string[] = [];

        const unmatched = [...have.entries.values()];
        const added: Entry[] = [];

        for (const entry of want.entries.values()) {
            const index = unmatched.findIndex((old) => FortiOsPlan.signature(old.block) === FortiOsPlan.signature(entry.block));
            if (index !== -1) unmatched.splice(index, 1);
            else added.push(entry);
        }

        let next = Math.max(0, ...[...have.entries.keys()].map(Number).filter(Number.isInteger)) + 1;

        for (const entry of added) {
            const id = String(next++);
            send.push(...FortiOsPlan.creation(entry, undefined, id));
            show.push(...FortiOsPlan.shown("+", [...path, id], entry.block));
        }

        for (const entry of unmatched) {
            removals.push(`delete ${entry.id}`);
            removed.push(...FortiOsPlan.shown("-", [...path, FortiOsTree.bare(entry.id)], entry.block));
        }

        return { send, show, removals, removed };
    }

    private static interfacesNamed(block: FortiOsNode): string[] {
        return [...block.settings]
            .filter(([key]) => FortiOsPlan.NAMES_INTERFACE.has(key))
            .flatMap(([, value]) => FortiOsTree.words(value).map(FortiOsTree.bare));
    }

    private static released(want: FortiOsNode, have: FortiOsNode): Release {
        const interfaces = have.blocks.get("system interface") ?? new FortiOsNode();
        const wanted = want.blocks.get("system interface") ?? new FortiOsNode();
        const members = FortiOsLags.membersOf;

        const freed = new Set<string>();
        const gone = new Set<string>();
        const trims: Release["trims"] = [];
        const deferred = new Set<string>();

        const changesSpeed = (port: string) => {
            const speed = (block: FortiOsNode | undefined) => FortiOsPlan.canonical("speed", block?.settings.get("speed") ?? "");
            return speed(interfaces.entries.get(port)?.block) !== speed(wanted.entries.get(port)?.block);
        };

        for (const [key, entry] of wanted.entries) {
            const before = interfaces.entries.get(key)?.block;
            for (const member of members(entry.block)) if (!members(before).includes(member)) freed.add(member);

            if (before && FortiOsPlan.changesFixed(FortiOsPlan.TABLES["system interface"], before, entry.block)) freed.add(key);
        }

        const lags = [...interfaces.entries]
            .filter(([, entry]) => entry.block.settings.get("type") === "aggregate")
            .map(([key, entry]) => {
                const before = members(entry.block);
                const after = members(wanted.entries.get(key)?.block);
                return { key, entry, before, after, kept: before.filter((port) => after.includes(port) && !changesSpeed(port)) };
            });
        const swaps = FortiOsLags.swaps(
            lags.filter(({ kept }) => !kept.length),
            new Set([...wanted.entries.values()].flatMap(({ block }) => members(block)))
        );

        for (const { key, entry, before, kept } of lags) {
            if (kept.length === before.length) continue;

            const last = swaps.get(key);
            if (last) {
                if (before.length > 1) trims.push({ id: entry.id, members: [last] });
                continue;
            }

            if (kept.length && wanted.entries.has(key)) {
                trims.push({ id: entry.id, members: kept });
                continue;
            }

            if (!wanted.entries.has(key) && !before.some((member) => freed.has(member))) {
                for (const member of before) deferred.add(member);
                continue;
            }

            freed.add(key);
            gone.add(key);
        }

        const pair = (block: FortiOsNode) => {
            const vlan = block.settings.get("vlanid");
            const parent = block.settings.get("interface");
            return vlan && parent ? `${FortiOsTree.bare(parent)}|${vlan}` : undefined;
        };
        const taken = new Set([...wanted.entries.values()].map((entry) => pair(entry.block)).filter((key) => key !== undefined));
        for (const [key, entry] of interfaces.entries) {
            const held = pair(entry.block);
            if (wanted.entries.has(key) || !held || !taken.has(held)) continue;

            freed.add(key);
            gone.add(key);
        }

        let grew = true;

        while (grew) {
            grew = false;

            for (const [section, block] of have.blocks) {
                if (!FortiOsPlan.INTERFACE_TABLES.has(section)) continue;

                for (const [key, entry] of block.entries) {
                    if (freed.has(key) || !FortiOsPlan.interfacesNamed(entry.block).some((name) => freed.has(name))) continue;

                    freed.add(key);
                    grew = true;
                }
            }
        }

        return { freed, gone, trims, swaps, deferred };
    }

    private static release(
        block: FortiOsNode,
        path: string[],
        freed: Set<string>,
        gone: Set<string>,
        isEntry: boolean
    ): { send: string[]; show: string[] } {
        const send: string[] = [];
        const show: string[] = [];
        const label = FortiOsPlan.labelOf(path);

        if (!isEntry) {
            for (const [key, value] of [...block.settings]) {
                if (!FortiOsPlan.NAMES_INTERFACE.has(key) || !FortiOsTree.words(value).some((word) => freed.has(FortiOsTree.bare(word))))
                    continue;

                const holder = FortiOsPlan.HELD_BY[key];
                if (holder && block.settings.has(holder)) {
                    send.push(`unset ${holder}`);
                    show.push(`- ${label}set ${holder} ${block.settings.get(holder)}`, `- ${label}set ${key} ${value}`);
                    block.settings.delete(holder);
                    block.settings.delete(key);
                    continue;
                }

                send.push(`unset ${key}`);
                show.push(`- ${label}set ${key} ${value}`);
                block.settings.delete(key);
            }
        }

        for (const [header, child] of block.blocks) {
            const inner = FortiOsPlan.release(child, [...path, header], freed, gone, false);
            if (inner.send.length) send.push(`config ${header}`, ...inner.send, "end");
            show.push(...inner.show);
        }

        const entries = [...block.entries].sort(
            ([, a], [, b]) => Number(b.block.settings.has("interface")) - Number(a.block.settings.has("interface"))
        );

        for (const [key, entry] of entries) {
            const where = [...path, FortiOsTree.bare(entry.id)];
            const named = FortiOsPlan.interfacesNamed(entry.block).some((name) => freed.has(name));

            if (named || gone.has(key)) {
                send.push(`delete ${entry.id}`);
                show.push(...FortiOsPlan.shown("-", where, entry.block));
                block.entries.delete(key);
                continue;
            }

            const inner = FortiOsPlan.release(entry.block, where, freed, gone, true);
            if (inner.send.length) send.push(`edit ${entry.id}`, ...inner.send, "next");
            show.push(...inner.show);
        }

        return { send, show };
    }

    private static movedAddresses(want: FortiOsNode, have: FortiOsNode): Step | undefined {
        const wanted = want.blocks.get("system interface");
        const held = have.blocks.get("system interface");
        if (!wanted || !held) return undefined;

        const send: string[] = [];
        const show: string[] = [];
        const same = (key: string, a: string | undefined, b: string | undefined) =>
            FortiOsPlan.canonical(key, a ?? "") === FortiOsPlan.canonical(key, b ?? "");

        for (const [key, entry] of held.entries) {
            const after = wanted.entries.get(key)?.block;
            const before = entry.block;
            const lines: string[] = [];
            const label = FortiOsPlan.labelOf([FortiOsTree.bare(entry.id)]);

            const primaryMoves = before.settings.has("ip") && !same("ip", before.settings.get("ip"), after?.settings.get("ip"));
            const secondaries = before.blocks.get("secondaryip");
            const keptSecondaries = after?.blocks.get("secondaryip");
            const goneSecondaries = [...(secondaries?.entries ?? [])].filter(
                ([id, secondary]) =>
                    primaryMoves ||
                    !same("ip", secondary.block.settings.get("ip"), keptSecondaries?.entries.get(id)?.block.settings.get("ip"))
            );

            if (goneSecondaries.length) {
                lines.push("config secondaryip", ...goneSecondaries.map(([, secondary]) => `delete ${secondary.id}`), "end");
                for (const [id, secondary] of goneSecondaries) {
                    show.push(`- ${label}secondaryip ${FortiOsTree.bare(secondary.id)}: set ip ${secondary.block.settings.get("ip")}`);
                    secondaries!.entries.delete(id);
                }
            }

            if (primaryMoves) {
                lines.push("unset ip");
                show.push(`- ${label}set ip ${before.settings.get("ip")}`);
                before.settings.delete("ip");
            }

            const ipv6 = before.blocks.get("ipv6");
            const keptIpv6 = after?.blocks.get("ipv6");
            const extra = ipv6?.blocks.get("ip6-extra-addr");
            const goneExtra = [...(extra?.entries ?? [])].filter(([id]) => !keptIpv6?.blocks.get("ip6-extra-addr")?.entries.has(id));
            const v6Lines: string[] = [];

            if (goneExtra.length) {
                v6Lines.push("config ip6-extra-addr", ...goneExtra.map(([, address]) => `delete ${address.id}`), "end");
                for (const [id, address] of goneExtra) {
                    show.push(`- ${label}ipv6 ip6-extra-addr ${FortiOsTree.bare(address.id)}`);
                    extra!.entries.delete(id);
                }
            }

            if (
                ipv6?.settings.has("ip6-address") &&
                !same("ip6-address", ipv6.settings.get("ip6-address"), keptIpv6?.settings.get("ip6-address"))
            ) {
                v6Lines.push("unset ip6-address");
                show.push(`- ${label}ipv6: set ip6-address ${ipv6.settings.get("ip6-address")}`);
                ipv6.settings.delete("ip6-address");
            }

            if (v6Lines.length) lines.push("config ipv6", ...v6Lines, "end");
            if (lines.length) send.push(`edit ${entry.id}`, ...lines, "next");
        }

        return send.length
            ? { title: "system interface, addresses that move", show, send: ["config system interface", ...send, "end"] }
            : undefined;
    }

    static of(desired: string, current: string, options: Pick<ApplyOptions, "secrets">): Plan {
        const have = FortiOsVdoms.separateShaping(FortiOsVdoms.separateTunnels(FortiOsTree.parse(FortiOsPlan.clean(current))));
        const want = FortiOsVdoms.separateShaping(FortiOsVdoms.separateTunnels(FortiOsTree.parse(desired)), have);
        FortiOsPlan.keepUnfetched(want, have);
        FortiOsPlan.keepExternal(want, have);
        for (const section of FortiOsRender.OPTIONAL_SECTIONS)
            if (have.blocks.has(section) && !want.blocks.has(section)) want.blocks.set(section, new FortiOsNode());

        const steps: Step[] = [];
        const removals: Step[] = [];

        const renamed = FortiOsLags.renamed(want, have);
        const { freed, gone, trims, swaps, deferred } = FortiOsPlan.released(want, have);
        const late = FortiOsPlan.deferredPorts(want, have, deferred, options.secrets);
        const first = FortiOsPlan.releaseAll(have, freed, gone);

        if (trims.length) {
            const interfaces = have.blocks.get("system interface")!;
            const send = trims.flatMap(({ id, members }) => [`edit ${id}`, `set member ${FortiOsTree.quoteAll(members)}`, "next"]);
            const show = trims.map(({ id, members }) => `+ ${FortiOsTree.bare(id)}: set member ${FortiOsTree.quoteAll(members)}`);
            first.push({ title: "system interface, ports removed from a LAG", show, send: ["config system interface", ...send, "end"] });

            for (const { id, members } of trims)
                interfaces.entries.get(FortiOsTree.bare(id))!.block.settings.set("member", FortiOsTree.quoteAll(members));
        }

        if (swaps.size) FortiOsLags.order(want.blocks.get("system interface")!, swaps);

        const moved = FortiOsPlan.movedAddresses(want, have);
        if (moved) first.push(moved);

        for (const [section, block] of want.blocks) {
            const part = section === FortiOsVdoms.TUNNELS || section === FortiOsVdoms.SHAPING;
            const header = part ? "system interface" : section;
            const context = { section: header, secrets: options.secrets };
            const table = part
                ? undefined
                : header === "system interface"
                  ? { ...FortiOsPlan.TABLES[header], swaps }
                  : FortiOsPlan.TABLES[header];
            const diff = FortiOsPlan.compare([], block, have.blocks.get(section) ?? new FortiOsNode(), table, true, context);

            if (diff.send.length) steps.push({ title: section, show: diff.show, send: [`config ${header}`, ...diff.send, "end"] });

            if (diff.removals.length && !part) {
                removals.unshift({ title: `${section}, removed`, show: diff.removed, send: [`config ${header}`, ...diff.removals, "end"] });
            }
        }

        const opmode = (root: FortiOsNode) => root.blocks.get("system settings")?.settings.get("opmode");
        const problems = [
            ...renamed,
            ...(opmode(have) === "transparent" && opmode(want) !== "transparent"
                ? [
                      "The device is in transparent mode, and the config has no bridge. Change the mode manually: in `config system settings`, write `set opmode nat` with an address and an interface. Then make the plan again.",
                  ]
                : []),
        ];

        const changed = (section: string, name: string) => {
            const wanted = want.blocks.get(section)?.entries.get(name)?.block;
            const held = have.blocks.get(section)?.entries.get(name)?.block;
            if (!wanted || !held) return wanted !== held;

            return FortiOsPlan.compare([], wanted, held, undefined, false, { section, secrets: false }).send.length > 0;
        };

        return { steps: [...first, ...steps, ...removals, ...late, ...FortiOsSoftClear.steps(want, have, changed)], problems };
    }

    private static releaseAll(have: FortiOsNode, freed: Set<string>, gone: Set<string>): Step[] {
        if (!freed.size) return [];

        const steps: Step[] = [];

        for (const section of [...have.blocks.keys()].reverse()) {
            const block = have.blocks.get(section)!;

            if (section === FortiOsVdoms.TUNNELS) {
                for (const key of [...block.entries.keys()]) if (freed.has(key)) block.entries.delete(key);
                continue;
            }

            const { send, show } = FortiOsPlan.release(
                block,
                [],
                freed,
                FortiOsPlan.KEYED_BY_INTERFACE.has(section) ? freed : section === "system interface" ? gone : new Set(),
                false
            );
            if (send.length) steps.push({ title: `${section}, released`, show, send: [`config ${section}`, ...send, "end"] });
        }

        return steps;
    }

    private static keepUnfetched(want: FortiOsNode, have: FortiOsNode): void {
        for (const table of Object.values(FortiOsRouting.PREFIX_LIST)) {
            const wanted = want.blocks.get(table)?.entries;

            for (const [key, entry] of wanted ?? []) {
                if (!FortiOsTree.bare(entry.block.settings.get("comments") ?? "").startsWith(FortiOsRouting.UNFETCHED)) continue;

                const held = have.blocks.get(table)?.entries.get(key);
                if (held) wanted!.set(key, held);
            }
        }
    }

    private static keepExternal(want: FortiOsNode, have: FortiOsNode): void {
        const tables = { "firewall addrgrp": "firewall address", "firewall addrgrp6": "firewall address6" };

        for (const [groups, addresses] of Object.entries(tables)) {
            for (const [key, entry] of want.blocks.get(groups)?.entries ?? []) {
                if (FortiOsTree.bare(entry.block.settings.get("comment") ?? "") !== FortiOsFirewall.EXTERNAL_COMMENT) continue;

                const members = have.blocks.get(groups)?.entries.get(key)?.block.settings.get("member");
                if (members === undefined) continue;
                entry.block.settings.set("member", members);

                for (const member of FortiOsTree.words(members).map(FortiOsTree.bare)) {
                    const held = have.blocks.get(addresses)?.entries.get(member);
                    const wanted = want.block(addresses).entries;
                    if (held && !wanted.has(member)) wanted.set(member, held);
                }
            }
        }
    }

    private static deferredPorts(want: FortiOsNode, have: FortiOsNode, ports: Set<string>, secrets: boolean): Step[] {
        const wanted = want.blocks.get("system interface");
        const held = have.blocks.get("system interface");
        if (!ports.size || !wanted || !held) return [];

        const later = { want: new FortiOsNode(), have: new FortiOsNode() };

        for (const port of ports) {
            const after = wanted.entries.get(port);
            const before = held.entries.get(port);
            if (!after || !before) continue;

            later.want.entries.set(port, after);
            later.have.entries.set(port, before);
            wanted.entries.delete(port);
            held.entries.delete(port);
        }

        const diff = FortiOsPlan.compare([], later.want, later.have, FortiOsPlan.TABLES["system interface"], true, {
            section: "system interface",
            secrets,
        });
        if (!diff.send.length) return [];

        return [
            {
                title: FortiOsLags.FREED_PORTS,
                show: diff.show,
                send: ["config system interface", ...diff.send, "end"],
            },
        ];
    }
}
