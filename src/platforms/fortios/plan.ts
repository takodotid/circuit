// A setting only the device holds is unset, which returns it to its default. A table entry only the device holds is deleted, unless the factory put it there.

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

/** How the plan treats the entries of one table. */
type Table = {
    /** Entries the factory holds. The plan neither reads nor removes them. */
    factory?: readonly string[];
    /** The device keeps the entries in an order of their own, which `move` changes. */
    ordered?: true;
    /** An entry is known by what it holds, or else by the first of `keys` that only it holds, such as its description. A new entry's name is `prefix` and a number the device does not use. */
    numbered?: { keys: readonly (readonly string[])[]; prefix?: string };
    /** An entry is known by what it holds, not by its number. */
    byContent?: true;
    /** Settings the device gives an entry it creates. They are unset when the render does not hold them. */
    created?: (entry: FortiOsNode) => readonly string[];
    /** Settings an entry keeps for life. A change deletes the entry and creates it again. */
    fixed?: readonly string[];
    /** Every entry that changes or goes is deleted before any is created. The device refuses a static route the same as another, `Duplicated entry`, even for a moment. */
    distinct?: true;
    /** Every entry that goes is deleted before any is created or changed. A DHCP server whose range another server holds is refused: `object set operator error, -526 discard the setting`. */
    removedFirst?: true;
    /** The device holds every entry itself, such as one for each NP6 chip, and none is created or deleted. An entry on one side only is compared with an empty one, which sets or unsets what it holds. */
    builtIn?: true;
    /** The LAGs whose every port changes, each with the old port it keeps until the new ones are in. */
    swaps?: Swaps;
};

/** What a comparison needs to know beyond the blocks: the section it is in, and whether to send every secret. */
type Context = { section: string; secrets: boolean };

/** What one block's comparison sends and what a reviewer reads, then the entries it deletes and their lines for the reviewer. */
type Diff = { send: string[]; show: string[]; removals: string[]; removed: string[] };

/** What changes before anything else: interfaces freed, LAGs that let some ports go, and the ports of LAGs that go, changed after everything else. `swaps` holds the LAGs that change every port, in the order they do. */
type Release = { freed: Set<string>; gone: Set<string>; trims: { id: string; members: string[] }[]; swaps: Swaps; deferred: Set<string> };

export class FortiOsPlan {
    /** An entry known by what it holds, or else by its description. */
    private static readonly BY_COMMENTS: Table["numbered"] = { keys: [["comments"]] };

    private static readonly ORDERED: Table = { ordered: true, numbered: FortiOsPlan.BY_COMMENTS };

    /** A static route known by what it holds, or else by its description. Many routes share a destination, so that is no key. */
    private static readonly ROUTES: Table = { numbered: { keys: [["comment"]] }, distinct: true };

    /** Tables whose entries need more than a plain comparison, by section. */
    private static readonly TABLES: Record<string, Table> = {
        // A new aggregate comes with device identification and LLDP of its own, a new VLAN interface, which uses no type, with device identification and a role.
        "system interface": {
            // In multi-VDOM mode the device shows the links between VDOMs each NP6 chip has, two per chip.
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
        // A session takes the first shaping policy that matches it.
        "firewall shaping-policy": { ordered: true, numbered: { keys: [["name"]] } },
        "firewall local-in-policy": FortiOsPlan.ORDERED,
        "firewall local-in-policy6": FortiOsPlan.ORDERED,
        "firewall central-snat-map": FortiOsPlan.ORDERED,
        "firewall acl": { numbered: FortiOsPlan.BY_COMMENTS },
        "firewall acl6": { numbered: FortiOsPlan.BY_COMMENTS },
        // A virtual IP that changes is also known by the address it answers on.
        "firewall vip": { numbered: { keys: [["comment"], ["extintf", "extip", "protocol", "extport"]], prefix: "dnat-" } },
        "router static": FortiOsPlan.ROUTES,
        "router static6": FortiOsPlan.ROUTES,
        // An entry has no description: it is known by its interface and address.
        "system proxy-arp": { numbered: { keys: [["interface", "ip"]] } },
        // A server serves one network, which it is known by.
        "system dhcp server": { numbered: { keys: [["interface", "default-gateway", "netmask"]] }, removedFirst: true },
        [FortiOsNp6.SECTION]: { builtIn: true },
    };

    /** Settings the device keeps for itself: an object's UUID and an interface's SNMP index. */
    private static readonly IGNORED = new Set(["uuid", "snmp-index"]);

    /** Settings of one section the device keeps for itself: how changes are saved, which `apply` sets while it works, and the alias it gives itself at every start. */
    private static readonly IGNORED_IN: Record<string, readonly string[]> = {
        "system global": ["cfg-save", "cfg-revert-timeout", "alias"],
    };

    /** In a certificate's entry, the settings that matter: its text and its key. The device prints others it decides for itself. */
    private static readonly KEPT: Record<string, readonly string[]> = {
        "vpn certificate local": ["certificate", "private-key"],
        "vpn certificate ca": ["ca"],
        // A list's entry also holds the list the device fetched, and where it keeps it.
        "vpn certificate crl": ["http-url"],
    };

    /** A policy denies unless told otherwise. */
    private static readonly DENY = { action: "deny" };

    /** An OSPF area's, a range's, and an interface's settings, as `show full-configuration` printed them on FortiOS 6.2.2. */
    private static readonly OSPF_DEFAULTS = {
        advertise: "enable",
        "default-cost": "10",
        "nssa-default-information-originate-metric": "10",
        "hello-interval": "10",
        "dead-interval": "40",
    };

    /** Defaults the device does not print, by section. A config may state one, such as SSH on port 22. The render states some because other settings exist only while they hold: `dns-server1` needs `dns-service specify`, and `send-deny-packet` needs `action deny`. */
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
        // A new tunnel takes any peer, and prints it. One with certificates takes this CA's peer, and doesn't print it.
        "vpn ipsec phase1-interface": { peertype: "peer" },
        "vpn ipsec phase1": { peertype: "peer" },
        "router ospf": FortiOsPlan.OSPF_DEFAULTS,
        "router ospf6": FortiOsPlan.OSPF_DEFAULTS,
        "router isis": { "is-type": "level-1-2" },
        "firewall ippool": { "block-size": "128", "num-blocks-per-user": "8" },
        // RFC 6052's well-known prefix.
        "system nat64": { "nat64-prefix": "64:ff9b::/96" },
        "firewall policy": FortiOsPlan.DENY,
        "firewall policy6": FortiOsPlan.DENY,
        "firewall policy64": FortiOsPlan.DENY,
        // A shaping entry's, as `show full-configuration` printed them on 6.2.2.
        "firewall shaping-profile": {
            priority: "high",
            "guaranteed-bandwidth-percentage": "0",
            "maximum-bandwidth-percentage": "1",
            limit: String(FortiOsQos.DEPTH.default),
        },
        // The DSCP of best effort, `cs0`.
        "firewall shaping-policy": { tos: "0x00", "diffservcode-forward": "000000" },
        "firewall local-in-policy": FortiOsPlan.DENY,
        "firewall local-in-policy6": FortiOsPlan.DENY,
        [FortiOsNp6.SECTION]: FortiOsNp6.DEFAULTS,
        [FortiOsDos.SECTIONS.ipv4]: FortiOsDos.DEFAULTS,
        [FortiOsDos.SECTIONS.ipv6]: FortiOsDos.DEFAULTS,
    };

    /** Settings whose value is a secret wherever they appear: a certificate's key, which the device prints encrypted, and a key chain's key, which it prints in clear. */
    static readonly SECRET_KEYS = new Set(["private-key", "key-string"]);

    /** Settings holding a certificate's text, compared without its line breaks. */
    private static readonly CERTIFICATES = new Set(["certificate", "ca"]);

    /** Settings undone first. NTP refuses to delete its last server while `ntpsync` is on. IS-IS hides a level's key chain once its MD5 mode goes, and a shaping policy its `tos` once its mask goes. Any other goes after the nested lists. */
    private static readonly FIRST = new Set(["ntpsync", "auth-keychain-l1", "auth-keychain-l2", "tos"]);

    /** A setting the entries of a table share out: a shaping profile's guaranteed percents, whose sum the device checks at each `next`, `Sum of 'guaranteed-bandwidth-percentage' of all shaping-entries > 100%`. */
    private static readonly SHARED = "guaranteed-bandwidth-percentage";

    /** Settings the device sets again when another is set, each with the settings that do it, so the plan sends them again after those. `set quarantine attacker` turns a DoS anomaly's `quarantine-log` to `disable`. */
    private static readonly RESET_BY: Record<string, readonly string[]> = { "quarantine-log": ["quarantine"] };

    /** Settings holding a list in no particular order. */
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

    /** Settings that name an interface: an entry's own, or a list a section holds, such as OSPF's passive interfaces or the interfaces NTP answers on. */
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

    /** Tables whose entries are named after an interface, so that releasing the interface deletes its entry: `The vxlan device is currently used` otherwise. */
    private static readonly KEYED_BY_INTERFACE = new Set(["system dns-server"]);

    /** The tables whose entries are interfaces, so that releasing one frees what names it. */
    private static readonly INTERFACE_TABLES = new Set([
        "system interface",
        "system gre-tunnel",
        "system vxlan",
        "system pppoe-interface",
        "vpn ipsec phase1-interface",
    ]);

    /**
     * Lists of interfaces that exist only while a setting is on, by the list. NTP serves only on interfaces it uses, so its list cannot be emptied while it serves, `There aren't any interfaces with NTP server enabled`; turning it off hides the list and lets go of them.
     */
    private static readonly HELD_BY: Record<string, string> = { interface: "server-mode" };

    /** A value that is a secret: a marker in the render, a cipher or a redaction in the read. */
    private static isSecret(value: string): boolean {
        return /<secret:|<redacted>/.test(value) || value.startsWith("ENC ");
    }

    /** A value in the form both sides compare in: words without quotes, a secret as one word, a list sorted. */
    private static canonical(key: string, value: string): string {
        if (value === FortiOsTree.UNSET) return FortiOsTree.UNSET;
        if (FortiOsPlan.isSecret(value) || FortiOsPlan.SECRET_KEYS.has(key)) return "<secret>";
        if (FortiOsPlan.CERTIFICATES.has(key)) return FortiOsTree.bare(value).replace(/\s+/g, "");

        const words = FortiOsTree.words(value).map(FortiOsTree.bare);
        return (FortiOsPlan.LISTS.has(key) ? words.sort() : words).join(" ");
    }

    /** Whether an entry changes a setting it keeps for life, so it must be created again. */
    private static changesFixed(table: Table | undefined, before: FortiOsNode, after: FortiOsNode): boolean {
        const value = (block: FortiOsNode, key: string) => FortiOsPlan.canonical(key, block.settings.get(key) ?? "");
        return (table?.fixed ?? []).some((key) => value(before, key) !== value(after, key));
    }

    private static isFactory(table: Table | undefined, entry: Entry): boolean {
        return table?.factory?.includes(FortiOsTree.bare(entry.id)) ?? false;
    }

    /** The configuration as the plan reads it: factory entries and the device's own settings left out. */
    static clean(text: string): string {
        const root = FortiOsTree.parse(text);

        for (const [section, block] of root.blocks) {
            const table = FortiOsPlan.TABLES[section];

            for (const [key, entry] of block.entries) if (FortiOsPlan.isFactory(table, entry)) block.entries.delete(key);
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

    /** The words before a line a reviewer reads, naming the entry and block it sits in. */
    private static labelOf(path: string[]): string {
        return path.length ? `${path.join(" ")}: ` : "";
    }

    /** A block's lines as reviewer lines, each with its place. An entry that holds nothing, such as an extra IPv6 address, is its own line. */
    private static shown(sign: "+" | "-", path: string[], block: FortiOsNode): string[] {
        const label = FortiOsPlan.labelOf(path);
        const lines = FortiOsTree.lines(block).map((line) => `${sign} ${label}${line.trim()}`);
        return lines.length ? lines : [`${sign} ${path.join(" ")}`];
    }

    /** The lines that create an entry, with the settings the device adds unset when the render does not hold them. */
    private static creation(entry: Entry, table: Table | undefined, id = entry.id): string[] {
        const unset = (table?.created?.(entry.block) ?? []).filter((key) => !entry.block.settings.has(key)).map((key) => `unset ${key}`);
        return [`edit ${id}`, ...FortiOsTree.lines(entry.block).map((line) => line.trim()), ...unset, "next"];
    }

    /**
     * `table` applies to the block's entries, and `top` sends their removal to the end of the plan. What goes is undone before what comes is set, since a setting can hide another: `send-deny-packet` exists only while a policy denies. A nested list goes before the settings, since one such as `secondary-IP` can hide the list and keep its entries hidden.
     */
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

        // In reverse, so a list that uses another, such as OSPF's networks naming its areas, goes first.
        for (const [header, child] of [...have.blocks].reverse()) if (!want.blocks.has(header)) nested(header, new FortiOsNode(), child);

        // In reverse, so a setting that shows others, such as port forwarding, goes after them.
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
        // A deleted entry gives its share back before the others take more.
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

        // Entries that lower their share go before those that raise it, so the sum never passes 100 on the way.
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

        // An interface on another goes before the one it sits on.
        const gone = [...have.entries].filter(([key, entry]) => !want.entries.has(key) && !FortiOsPlan.isFactory(table, entry));
        gone.sort(([, a], [, b]) => Number(b.block.settings.has("interface")) - Number(a.block.settings.has("interface")));

        for (const [, entry] of gone) {
            removals.push(`delete ${entry.id}`);
            removed.push(...FortiOsPlan.shown("-", [...path, FortiOsTree.bare(entry.id)], entry.block));
        }

        return { send, show, removals, removed };
    }

    /**
     * The render numbers entries by their place, but on the device each keeps the number it was created with. So an entry that holds the same as one on the device keeps that one's number, one that changes is edited under its own number, and any other is new.
     */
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

        // The number in a name the render gives, such as 7 in `dnat-7`. An entry named otherwise is never kept.
        const pattern = new RegExp(`^${numbered.prefix ?? ""}(\\d+)$`);
        const numberOf = (entry: Entry) => Number(pattern.exec(FortiOsTree.bare(entry.id))?.[1] ?? NaN);

        const held = [...have.entries.values()].filter((entry) => !FortiOsPlan.isFactory(table, entry));
        const kept = new Map<string, Entry>();
        const unmatched = new Set(held.filter((entry) => Number.isInteger(numberOf(entry))));

        const keep = (key: string, old: Entry) => {
            kept.set(key, old);
            unmatched.delete(old);
        };

        // Only entries with the same signature can hold the same, so an entry is compared with those alone.
        const alike = Map.groupBy(unmatched, (old) => FortiOsPlan.signature(old.block, context.section));
        const same = (entry: Entry, old: Entry) => !FortiOsPlan.compare([], entry.block, old.block, undefined, false, context).send.length;

        for (const [key, entry] of want.entries) {
            const candidates = alike.get(FortiOsPlan.signature(entry.block, context.section)) ?? [];
            const index = candidates.findIndex((old) => same(entry, old));
            if (index !== -1) keep(key, candidates.splice(index, 1)[0]!);
        }

        // An entry that changes is found by the first key that no other entry left to match shares.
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

        // A number no entry on the device holds, not even one deleted at the end.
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

        // Deleted last, so every entry the render keeps stays on the device through the whole change.
        const gone = held.filter((entry) => !keptEntries.has(entry));
        const removals = gone.map((entry) => `delete ${entry.id}`);
        const removed = gone.flatMap((entry) => FortiOsPlan.shown("-", [...path, FortiOsTree.bare(entry.id)], entry.block));

        if (table.distinct) return { send: [...replaced, ...removals, ...send], show: [...removed, ...show], removals: [], removed: [] };
        if (table.removedFirst) return { send: [...removals, ...send], show: [...removed, ...show], removals: [], removed: [] };
        return { send, show, removals, removed };
    }

    /** `wanted` is in the render's order, and `held` holds the kept entries in the device's. New entries start at the end. */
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

    /** An entry's settings in the form two entries compare in, whatever their numbers. A setting at its section's default is left out, as the device does not print it. */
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

    /** Entries matched by what they hold. One the device holds and the render does not is deleted; one the render adds takes a number the device does not use. */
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

    /**
     * What goes before anything else changes. A port joins a LAG only while nothing names it, and its speed cannot change while it is in one. Whatever names a freed interface is deleted first, or unset when a list names it, and set again later if the render holds it.
     */
    private static released(want: FortiOsNode, have: FortiOsNode): Release {
        const interfaces = have.blocks.get("system interface") ?? new FortiOsNode();
        const wanted = want.blocks.get("system interface") ?? new FortiOsNode();
        const members = FortiOsLags.membersOf;

        const freed = new Set<string>();
        const gone = new Set<string>();
        const trims: Release["trims"] = [];
        const deferred = new Set<string>();

        // A port in a LAG keeps its speed until it leaves.
        const changesSpeed = (port: string) => {
            const speed = (block: FortiOsNode | undefined) => FortiOsPlan.canonical("speed", block?.settings.get("speed") ?? "");
            return speed(interfaces.entries.get(port)?.block) !== speed(wanted.entries.get(port)?.block);
        };

        // A port that joins a LAG is freed, and so is an interface whose type or parent changes, which is created again.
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

            // The device keeps a LAG, and what uses it, while one port stays. So the last old port leaves once the new ones are in.
            const last = swaps.get(key);
            if (last) {
                if (before.length > 1) trims.push({ id: entry.id, members: [last] });
                continue;
            }

            // A LAG that keeps some of its ports lets the others go first. A port whose speed changes leaves, and joins again later.
            if (kept.length && wanted.entries.has(key)) {
                trims.push({ id: entry.id, members: kept });
                continue;
            }

            // A LAG that goes, and whose ports join no other, goes with the rest, after what names it. Its ports change after that.
            if (!wanted.entries.has(key) && !before.some((member) => freed.has(member))) {
                for (const member of before) deferred.add(member);
                continue;
            }

            // A LAG whose ports join another goes first.
            freed.add(key);
            gone.add(key);
        }

        // The device holds one VLAN interface per VLAN ID and parent. When another entry takes the pair under a new name, the old one goes first, with what names it.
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

        // An interface or tunnel freed this way frees what names it in turn.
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

    /**
     * The lines, inside one block, that release what names a freed interface: an entry that uses one is deleted, and a list a block holds that uses one is unset. The device's tree loses them too, so the plan creates or sets them again. An interface the release deletes itself is in `gone`.
     */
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

                // A list that exists only while a setting is on goes with it, and lets go of what it uses.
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

        // An interface on another goes before the one it sits on.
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

    /**
     * Addresses that leave an interface, taken off before any is set: the device refuses an address in a subnet another interface still holds, `Subnets overlap`. A primary address that changes takes the secondary ones with it, since they hang on it.
     */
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

    /**
     * What changes, by section, in the order the render lists them. Entries that go are deleted last, in the reverse order, so an address goes only after the policies that name it. A secret cannot be read back to compare, so it is sent when its entry is new, or with `secrets` set.
     */
    static of(desired: string, current: string, options: Pick<ApplyOptions, "secrets">): Plan {
        const have = FortiOsVdoms.separateShaping(FortiOsVdoms.separateTunnels(FortiOsTree.parse(FortiOsPlan.clean(current))));
        const want = FortiOsVdoms.separateShaping(FortiOsVdoms.separateTunnels(FortiOsTree.parse(desired)), have);
        FortiOsPlan.keepUnfetched(want, have);
        FortiOsPlan.keepExternal(want, have);
        // A section the config doesn't use is still planned when the device has it, so its entries are removed.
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
            first.push({ title: "system interface, ports leaving a LAG", show, send: ["config system interface", ...send, "end"] });

            for (const { id, members } of trims)
                interfaces.entries.get(FortiOsTree.bare(id))!.block.settings.set("member", FortiOsTree.quoteAll(members));
        }

        if (swaps.size) FortiOsLags.order(want.blocks.get("system interface")!, swaps);

        const moved = FortiOsPlan.movedAddresses(want, have);
        if (moved) first.push(moved);

        for (const [section, block] of want.blocks) {
            // A tunnel's interface goes with its tunnel, and an interface's scheduler settings are unset, never deleted.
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

        // Leaving transparent mode needs an address and an interface for it, which the config of a device without a bridge does not say.
        const opmode = (root: FortiOsNode) => root.blocks.get("system settings")?.settings.get("opmode");
        const problems = [
            ...renamed,
            ...(opmode(have) === "transparent" && opmode(want) !== "transparent"
                ? [
                      "the device runs in transparent mode and the config has no bridge; leave transparent mode by hand, `set opmode nat` with an address and an interface under `config system settings`, then plan again",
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

    /** Release what names a freed interface, section by section from the last. */
    private static releaseAll(have: FortiOsNode, freed: Set<string>, gone: Set<string>): Step[] {
        if (!freed.size) return [];

        const steps: Step[] = [];

        for (const section of [...have.blocks.keys()].reverse()) {
            const block = have.blocks.get(section)!;

            // A tunnel's interface goes with its tunnel, which the release deletes.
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

    /** A prefix list from a registry that the render did not fetch, as Studio renders it, stays as the device holds it. */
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

    /** A group whose members are written outside Circuit keeps the members the device holds, and the addresses they are. A new one holds the render's. */
    private static keepExternal(want: FortiOsNode, have: FortiOsNode): void {
        const tables = { "firewall addrgrp": "firewall address", "firewall addrgrp6": "firewall address6" };

        for (const [groups, addresses] of Object.entries(tables)) {
            for (const [key, entry] of want.blocks.get(groups)?.entries ?? []) {
                if (FortiOsTree.bare(entry.block.settings.get("comment") ?? "") !== FortiOsFirewall.EXTERNAL) continue;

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

    /** The ports of a LAG that goes, taken out of the main comparison and changed in a step of their own once the LAG is deleted. */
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
                title: "system interface, ports of a LAG that went",
                show: diff.show,
                send: ["config system interface", ...diff.send, "end"],
            },
        ];
    }
}
