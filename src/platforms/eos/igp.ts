import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import { Secrets } from "../../core/secrets";
import type { Device, Family, Isis, Ospf, OspfArea, OspfInterface } from "../../model";
import { EosNames } from "./names";

/** OSPF, IS-IS, and the BFD timers on EOS 4.29 with the multi-agent routing model: `router ospf`, `ipv6 router ospf`, and `router isis`. The switch printed each form the same under ribd. */
export class EosIgp {
    /** The ID of the OSPFv2 and of the OSPFv3 instance. Circuit runs one OSPF in one table, and an ID is local to the router. */
    private static readonly PROCESS = 1;

    /** The name of the IS-IS instance, which is local to the router. EOS runs one instance per VRF. */
    private static readonly ISIS_INSTANCE = "circuit";

    /** The versions OSPF runs when the config says none: OSPFv2. */
    private static readonly OSPF_FAMILIES: readonly Family[] = ["ipv4"];

    /** What EOS does when a setting is not written, so it doesn't print it. */
    private static readonly DEFAULT_COST = 10;
    private static readonly DEFAULT_PRIORITY = 1;
    private static readonly DEFAULT_HELLO = 10;
    private static readonly DEFAULT_DEAD = 40;
    private static readonly DEFAULT_AREA_COST = 10;
    private static readonly DEFAULT_ISIS_METRIC = 10;

    /** The most seconds OSPFv2 takes for a hello or dead interval. OSPFv3 takes up to 65535, as Circuit does. */
    private static readonly MAX_OSPFV2_INTERVAL = 8192;

    /** The costs EOS takes for an area's default route and for a range. */
    private static readonly MAX_AREA_COST = 65_535;

    /** The IDs of an OSPFv2 message-digest key. */
    private static readonly KEY_ID = { min: 1, max: 255 };

    /** What EOS takes for BFD's interval in milliseconds, and for its multiplier. */
    private static readonly BFD_INTERVAL = { min: 50, max: 60_000 };
    private static readonly BFD_MULTIPLIER = { min: 3, max: 50 };

    /** BFD's timers at EOS's default, which `router bfd` doesn't print. */
    private static readonly BFD_DEFAULT = { interval: 300, multiplier: 3 };

    /** OSPFv2's LSA limit at EOS's default, which `router ospf` prints anyway. */
    private static readonly OSPFV2_MAX_LSA = 12_000;

    /** Settings of an OSPF interface. EOS has a command for each of them, but none for NBMA or point-to-multipoint links, which its manual lists as unsupported. */
    private static readonly OSPF_INTERFACE_KEYS = [
        "cost",
        "passive",
        "network",
        "priority",
        "hello_interval",
        "dead_interval",
        "bfd",
        "authentication.algorithm",
        "authentication.key_id",
        "authentication.key",
    ];

    private static readonly ISIS_INTERFACE_KEYS = ["metric", "passive", "network", "bfd"];

    /** Where IS-IS keeps a key: for every level, or for one. HMAC-MD5 takes no key ID, and the others aren't built, so `key_id` is refused by its name. */
    private static readonly ISIS_SIGNING = ["routing.isis", "routing.isis.levels.1", "routing.isis.levels.2"].flatMap((base) =>
        ["algorithm", "key"].map((key) => `${base}.authentication.${key}`)
    );

    /**
     * Not rendered, so the allowlist refuses them as not built: OSPF virtual links and traffic engineering, and the neighbors of NBMA and point-to-multipoint links, which EOS doesn't run. No EOS manual page names a command that leaks level 2 routes into level 1, so `level2_to_level1` is not built either.
     */
    static readonly RENDERED: readonly string[] = [
        "routing.router_id",
        "routing.bfd.interval",
        "routing.bfd.multiplier",
        ...["address_families", "vrf", "redistribute"].map((key) => `routing.ospf.${key}`),
        ...["type", "no_summaries", "stub_default_cost"].map((key) => `routing.ospf.areas.*.${key}`),
        ...["prefix", "advertise", "cost"].map((key) => `routing.ospf.areas.*.ranges[].${key}`),
        ...EosIgp.OSPF_INTERFACE_KEYS.map((key) => `routing.ospf.areas.*.interfaces.*.${key}`),
        ...["net", "level_capability", "address_families", "multi_topology", "overload_bit"].map((key) => `routing.isis.${key}`),
        ...EosIgp.ISIS_SIGNING,
        ...EosIgp.ISIS_INTERFACE_KEYS.map((key) => `routing.isis.interfaces.*.${key}`),
    ];

    /** BFD's timers, then IS-IS, then OSPF: each a block at the top level. */
    static lines(device: Device): string[] {
        return [...EosIgp.bfd(device), ...EosIgp.isis(device), ...EosIgp.ospf(device)];
    }

    /** What a port or an interface takes from OSPF, then from IS-IS. */
    static interfaceLines(device: Device, name: string): string[] {
        return [...EosIgp.ospfInterface(device, name), ...EosIgp.isisInterface(device, name)];
    }

    static refused(device: Device): string[] {
        return [
            ...EosIgp.bfdRefusals(device),
            ...EosIgp.routerIdRefusals(device),
            ...EosIgp.ospfRefusals(device),
            ...EosIgp.isisRefusals(device),
        ];
    }

    private static indented(lines: readonly string[]): string[] {
        return lines.map((line) => `${EosNames.INDENT}${line}`);
    }

    /** The timers for every session without an interface of its own, and for the multihop sessions of BGP. Circuit's interval is also the shortest gap the device asks its neighbor to use. EOS prints neither line at its default. */
    private static bfd(device: Device): string[] {
        const bfd = device.routing?.bfd;
        if (!bfd || (bfd.interval === EosIgp.BFD_DEFAULT.interval && bfd.multiplier === EosIgp.BFD_DEFAULT.multiplier)) return [];

        const timers = `interval ${bfd.interval} min-rx ${bfd.interval} multiplier ${bfd.multiplier}`;
        return ["router bfd", ...EosIgp.indented([`${timers} default`, `multihop ${timers}`])];
    }

    private static families(ospf: Ospf): readonly Family[] {
        return ospf.address_families ?? EosIgp.OSPF_FAMILIES;
    }

    /** OSPFv2 is `router ospf`, and OSPFv3 `ipv6 router ospf`, each an instance of its own in the OSPF's table. */
    private static ospf(device: Device): string[] {
        const ospf = device.routing?.ospf;
        if (!ospf) return [];

        const table = ospf.vrf === undefined ? "" : ` vrf ${ospf.vrf}`;
        return EosIgp.families(ospf).flatMap((family) => [
            `${family === "ipv4" ? "router ospf" : "ipv6 router ospf"} ${EosIgp.PROCESS}${table}`,
            ...EosIgp.indented(EosIgp.process(device, ospf, family)),
        ]);
    }

    /** One instance's lines: its router ID, each area's type, default route, and ranges of the instance's family, the passive interfaces, and what it redistributes. */
    private static process(device: Device, ospf: Ospf, family: Family): string[] {
        const routerId = device.routing?.router_id;
        // OSPF's router ID is 32 bits: the unsupported check refuses an IPv6 one.
        const lines = routerId !== undefined && Address.family(routerId) === "ipv4" ? [`router-id ${routerId}`] : [];

        for (const [areaId, area] of Object.entries(ospf.areas)) lines.push(...EosIgp.area(areaId, area, family));

        for (const area of Object.values(ospf.areas)) {
            for (const [name, settings] of Object.entries(area.interfaces)) {
                // OSPFv2's `passive-interface` has no loopback: a loopback has no neighbor to form an adjacency with anyway.
                const takes = family === "ipv6" || !device.interfaces?.loopback?.[name];
                if (settings?.passive && takes) lines.push(`passive-interface ${EosNames.of(device, name)}`);
            }
        }

        for (const source of ospf.redistribute ?? []) lines.push(`redistribute ${source}`);
        if (family === "ipv4") lines.push(`max-lsa ${EosIgp.OSPFV2_MAX_LSA}`);
        return lines;
    }

    /** An area's lines. EOS prints the area ID in dotted form, as Circuit writes it. OSPFv3's `stub` and `nssa` have no `no-summary`: the unsupported check refuses it. */
    private static area(id: string, area: OspfArea, family: Family): string[] {
        const lines: string[] = [];
        const noSummary = area.no_summaries && family === "ipv4" ? " no-summary" : "";
        if (area.type) lines.push(`area ${id} ${area.type}${noSummary}`);

        if (area.stub_default_cost !== undefined && area.stub_default_cost !== EosIgp.DEFAULT_AREA_COST)
            lines.push(`area ${id} default-cost ${area.stub_default_cost}`);

        // Each range is a prefix of one family, and goes to the instance of that family. A range that is advertised says nothing, as that is its default.
        for (const range of area.ranges ?? []) {
            if (Address.family(range.prefix) !== family) continue;

            const advertise = range.advertise ? "" : " not-advertise";
            const cost = range.cost === undefined ? "" : ` cost ${range.cost}`;
            lines.push(`area ${id} range ${Address.prefixOf(range.prefix)}${advertise}${cost}`);
        }

        return lines;
    }

    /** The area that holds the port or interface, with its settings. */
    private static ospfOf(device: Device, name: string): { area: string; settings: OspfInterface } | undefined {
        for (const [area, { interfaces }] of Object.entries(device.routing?.ospf?.areas ?? {})) {
            const settings = interfaces[name];
            if (settings) return { area, settings };
        }

        return undefined;
    }

    /** Whether EOS prints a cost. Its own is 10, but an Ethernet port under OSPFv2 takes it from the reference bandwidth, so there it prints whatever is written. */
    private static printsCost(device: Device, name: string, family: Family, cost: number): boolean {
        const fromBandwidth = family === "ipv4" && Boolean(device.interfaces?.ethernet?.[name]);
        return fromBandwidth || cost !== EosIgp.DEFAULT_COST;
    }

    /** The interface joins its area for each version OSPF runs, and EOS prints a setting at its default for none. A message-digest key is sent in clear and printed as a hash. */
    private static ospfInterface(device: Device, name: string): string[] {
        const ospf = device.routing?.ospf;
        const found = EosIgp.ospfOf(device, name);
        if (!ospf || !found) return [];

        const { area, settings } = found;
        const families = EosIgp.families(ospf);
        const lines: string[] = [];

        for (const family of families) {
            const v2 = family === "ipv4";
            // An interface that joins OSPFv3 with `ipv6 ospf 1 area` takes every other OSPFv3 setting in that style too: `ospfv3 cost` is refused there.
            const command = v2 ? "ip ospf" : "ipv6 ospf";
            lines.push(v2 ? `ip ospf area ${area}` : `ipv6 ospf ${EosIgp.PROCESS} area ${area}`);

            if (settings.cost !== undefined && EosIgp.printsCost(device, name, family, settings.cost))
                lines.push(`${command} cost ${settings.cost}`);
            if (settings.network === "point-to-point") lines.push(`${command} network point-to-point`);
            if (settings.priority !== undefined && settings.priority !== EosIgp.DEFAULT_PRIORITY)
                lines.push(`${command} priority ${settings.priority}`);
            if (settings.hello_interval !== undefined && settings.hello_interval !== EosIgp.DEFAULT_HELLO)
                lines.push(`${command} hello-interval ${settings.hello_interval}`);
            if (settings.dead_interval !== undefined && settings.dead_interval !== EosIgp.DEFAULT_DEAD)
                lines.push(`${command} dead-interval ${settings.dead_interval}`);
        }

        // Circuit signs OSPFv2 only, and EOS has no BFD command for OSPFv3: the unsupported check refuses both with it.
        if (families.includes("ipv4")) {
            const { authentication } = settings;
            if (authentication)
                lines.push(
                    "ip ospf authentication message-digest",
                    `ip ospf message-digest-key ${authentication.key_id} md5 0 ${Secrets.marker(authentication.key)}`
                );
            if (settings.bfd) lines.push("ip ospf neighbor bfd");
        }

        return lines;
    }

    /** The instance: its NET, its level unless it runs both, the overload bit, the key that signs its LSPs, and each family's block, with the topology IPv6 runs in. */
    private static isis(device: Device): string[] {
        const isis = device.routing?.isis;
        if (!isis) return [];

        const body = [`net ${isis.net}`];
        // Both levels is EOS's own: it prints nothing for it.
        if (isis.level_capability !== "level-1-2") body.push(`is-type ${isis.level_capability}`);
        if (isis.overload_bit) body.push("set-overload-bit");
        body.push(...EosIgp.signing(isis, ""));

        for (const family of isis.address_families) {
            const topology = family === "ipv6" && isis.multi_topology ? ["multi-topology"] : [];
            body.push(`address-family ${family} unicast`, ...EosIgp.indented(topology));
        }

        return [`router isis ${EosIgp.ISIS_INSTANCE}`, ...EosIgp.indented(body)];
    }

    /**
     * The commands that sign IS-IS: `prefix` is empty for the instance, whose key signs LSPs and sequence number packets, and `isis ` for an interface, whose key signs hellos. A key for every level has no level after it. EOS prints the key as a hash with type 7.
     */
    private static signing(isis: Isis, prefix: string): string[] {
        if (isis.authentication)
            return [`${prefix}authentication mode md5`, `${prefix}authentication key 0 ${Secrets.marker(isis.authentication.key)}`];

        const signed = ([1, 2] as const).flatMap((level) => {
            const authentication = isis.levels?.[level]?.authentication;
            return authentication ? [{ level, key: authentication.key }] : [];
        });
        // Every key here is MD5, and EOS prints one mode without a level when both levels have it.
        const modes =
            signed.length === 2
                ? [`${prefix}authentication mode md5`]
                : signed.map(({ level }) => `${prefix}authentication mode md5 level-${level}`);
        return [...modes, ...signed.map(({ level, key }) => `${prefix}authentication key 0 ${Secrets.marker(key)} level-${level}`)];
    }

    /** The interface joins the instance. A passive interface sends no hello and forms no adjacency, so it has no key to sign hellos with and no neighbor for BFD. */
    private static isisInterface(device: Device, name: string): string[] {
        const isis = device.routing?.isis;
        const settings = isis?.interfaces[name];
        if (!isis || !settings) return [];

        const lines = [`isis enable ${EosIgp.ISIS_INSTANCE}`];
        if (settings.metric !== undefined && settings.metric !== EosIgp.DEFAULT_ISIS_METRIC) {
            lines.push(`isis metric ${settings.metric}`);
            // With a topology of its own, IPv6 has a metric of its own too.
            if (isis.multi_topology) lines.push(`isis ipv6 metric ${settings.metric}`);
        }
        if (settings.network === "point-to-point") lines.push("isis network point-to-point");

        if (settings.passive) return [...lines, "isis passive"];
        if (settings.bfd) lines.push("isis bfd");
        return [...lines, ...EosIgp.signing(isis, "isis ")];
    }

    /** Why EOS can't run OSPF or IS-IS on the port or interface, or nothing when it can. */
    private static cannotRun(device: Device, name: string): string | undefined {
        const port = device.interfaces?.ethernet?.[name];
        const lag = device.interfaces?.lag?.[name];

        if (port && EosNames.isManagement(name)) return `${name} is the management port, which routes no protocol: write a routed port`;
        if (port?.in_lag) return `${name} is in LAG ${port.in_lag}, which carries the routing: write ${port.in_lag}`;
        // No switch has printed OSPF or IS-IS on a Tunnel interface, so the render writes none there.
        if (device.interfaces?.gre?.[name])
            return `${name} is a GRE tunnel, where OSPF and IS-IS are not built on EOS yet: remove ${name} here, and route through the tunnel with routing.static_routes`;
        if (device.interfaces?.vxlan?.[name])
            return `${name} is a VXLAN segment, which bridges a VLAN and routes nothing on EOS: write the VLAN interface of its access_vlan`;
        if ((port && EosNames.isSwitched(port)) || (lag && EosNames.isSwitched(lag)))
            return `${name} switches, and a protocol runs on a routed port, a LAG, or a VLAN interface: remove its VLANs, or write the VLAN interface`;
        return undefined;
    }

    private static bfdRefusals(device: Device): string[] {
        const bfd = device.routing?.bfd;
        if (!bfd) return [];

        const found: string[] = [];
        const { min, max } = EosIgp.BFD_INTERVAL;
        if (bfd.interval < min || bfd.interval > max)
            found.push(`routing.bfd.interval ${bfd.interval}, EOS takes ${min} to ${max} milliseconds: write one in that range`);

        const multiplier = EosIgp.BFD_MULTIPLIER;
        if (bfd.multiplier < multiplier.min || bfd.multiplier > multiplier.max)
            found.push(
                `routing.bfd.multiplier ${bfd.multiplier}, EOS takes ${multiplier.min} to ${multiplier.max}: write one in that range`
            );
        return found;
    }

    /** EOS takes a router ID inside OSPF and BGP, IS-IS has none, and both take a 32-bit one. */
    private static routerIdRefusals(device: Device): string[] {
        const { router_id: id, ospf, bgp } = device.routing ?? {};
        if (id === undefined) return [];

        if (!ospf && !bgp)
            return [`routing.router_id ${id}, EOS takes a router ID inside OSPF or BGP, and this device runs neither: remove it`];
        if (Address.family(id) !== "ipv4")
            return [`routing.router_id ${id}, OSPF and BGP take a router ID of 32 bits: write an IPv4 address, such as the loopback's`];
        return [];
    }

    private static ospfRefusals(device: Device): string[] {
        const ospf = device.routing?.ospf;
        if (!ospf) return [];

        const found: string[] = [];
        const families = EosIgp.families(ospf);
        const v3 = families.includes("ipv6");

        if (v3 && device.routing?.router_id === undefined)
            found.push("routing.ospf.address_families ipv6, EOS starts OSPFv3 only with a router ID: write routing.router_id");

        for (const [areaId, area] of Object.entries(ospf.areas)) {
            const at = `routing.ospf.areas.${areaId}`;
            const largest = EosIgp.MAX_AREA_COST;

            if (area.no_summaries && v3)
                found.push(`${at}.no_summaries, EOS has no no-summary on an OSPFv3 area: remove it, or remove ipv6 from address_families`);
            if (area.stub_default_cost !== undefined && area.stub_default_cost > largest)
                found.push(`${at}.stub_default_cost ${area.stub_default_cost}, EOS takes 1 to ${largest}: write a cost in that range`);

            (area.ranges ?? []).forEach((range, index) => {
                if (range.cost !== undefined && (range.cost < 1 || range.cost > largest))
                    found.push(
                        `${at}.ranges[${index}].cost ${range.cost}, EOS takes 1 to ${largest}: write a cost in that range, or remove it to announce the largest cost of the area's networks`
                    );
            });

            for (const [name, settings] of Object.entries(area.interfaces))
                if (settings) found.push(...EosIgp.ospfInterfaceRefusals(device, ospf, `${at}.interfaces.${name}`, name, settings));
        }

        return found;
    }

    private static ospfInterfaceRefusals(device: Device, ospf: Ospf, at: string, name: string, settings: OspfInterface): string[] {
        const found: string[] = [];
        const families = EosIgp.families(ospf);
        const v2 = families.includes("ipv4");
        const v3 = families.includes("ipv6");

        const reason = EosIgp.cannotRun(device, name);
        if (reason) found.push(`${at}, ${reason}`);

        const network = settings.network;
        if (network === "non-broadcast" || network === "point-to-multipoint")
            found.push(`${at}.network ${network}, EOS has no NBMA or point-to-multipoint links: write broadcast or point-to-point`);

        const largest = EosIgp.MAX_OSPFV2_INTERVAL;
        for (const key of ["hello_interval", "dead_interval"] as const) {
            const seconds = settings[key];
            if (v2 && seconds !== undefined && seconds > largest)
                found.push(
                    `${at}.${key} ${seconds}, OSPFv2 takes 1 to ${largest} seconds: write less, or remove ipv4 from address_families`
                );
        }

        const { authentication } = settings;
        if (authentication && authentication.algorithm !== "md5")
            found.push(`${at}.authentication.algorithm ${authentication.algorithm}, EOS signs OSPFv2 with md5 keys only: write md5`);
        const ids = EosIgp.KEY_ID;
        if (authentication && (authentication.key_id < ids.min || authentication.key_id > ids.max))
            found.push(`${at}.authentication.key_id ${authentication.key_id}, EOS takes ${ids.min} to ${ids.max}: write one in that range`);

        if (settings.bfd && v3)
            found.push(`${at}.bfd, EOS's manual has no BFD command for OSPFv3: remove bfd, or remove ipv6 from address_families`);

        // A loopback forms no adjacency. EOS takes only an area and a cost there under OSPFv2, and under OSPFv3 also a network type and a priority.
        if (device.interfaces?.loopback?.[name]) {
            const unused: readonly (readonly [string, unknown])[] = [
                ["hello_interval", settings.hello_interval],
                ["dead_interval", settings.dead_interval],
                ["authentication", settings.authentication],
                ["bfd", settings.bfd],
                ...(v2
                    ? ([
                          ["network", settings.network],
                          ["priority", settings.priority],
                      ] as const)
                    : []),
            ];
            for (const [key, value] of unused)
                if (value !== undefined) found.push(`${at}.${key}, ${name} is a loopback, which forms no adjacency: remove ${key}`);
        }

        return found;
    }

    private static isisRefusals(device: Device): string[] {
        const isis = device.routing?.isis;
        if (!isis) return [];

        const found: string[] = [];
        for (const { where, authentication } of Derive.isisAuthentications(device))
            if (authentication.algorithm !== "hmac-md5")
                found.push(
                    `${where}.algorithm ${authentication.algorithm}, EOS's manual signs IS-IS with md5 or text keys only: write hmac-md5`
                );

        for (const [name, settings] of Object.entries(isis.interfaces)) {
            if (!settings) continue;

            const at = `routing.isis.interfaces.${name}`;
            const reason = EosIgp.cannotRun(device, name);
            if (reason) found.push(`${at}, ${reason}`);

            // The manual puts IS-IS BFD on IPv4 routes.
            if (settings.bfd && !isis.address_families.includes("ipv4"))
                found.push(`${at}.bfd, EOS runs BFD for IS-IS IPv4 routes only: remove bfd, or add ipv4 to address_families`);
            if (settings.bfd && device.interfaces?.loopback?.[name])
                found.push(`${at}.bfd, ${name} is a loopback, which forms no adjacency: remove bfd`);
        }

        return found;
    }
}
