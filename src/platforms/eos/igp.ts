import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import { Secrets } from "../../core/secrets";
import type { Device, Family, Isis, Ospf, OspfArea, OspfInterface } from "../../model";
import { EosNames } from "./names";

export class EosIgp {
    private static readonly PROCESS = 1;

    private static readonly ISIS_INSTANCE = "circuit";

    private static readonly OSPF_FAMILIES: readonly Family[] = ["ipv4"];

    private static readonly DEFAULT_COST = 10;
    private static readonly DEFAULT_PRIORITY = 1;
    private static readonly DEFAULT_HELLO = 10;
    private static readonly DEFAULT_DEAD = 40;
    private static readonly DEFAULT_AREA_COST = 10;
    private static readonly DEFAULT_ISIS_METRIC = 10;

    private static readonly MAX_OSPFV2_INTERVAL = 8192;

    private static readonly MAX_AREA_COST = 65_535;

    private static readonly KEY_ID = { min: 1, max: 255 };

    private static readonly BFD_INTERVAL = { min: 50, max: 60_000 };
    private static readonly BFD_MULTIPLIER = { min: 3, max: 50 };

    private static readonly BFD_DEFAULT = { interval: 300, multiplier: 3 };

    private static readonly OSPFV2_MAX_LSA = 12_000;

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

    private static readonly ISIS_SIGNING = ["routing.isis", "routing.isis.levels.1", "routing.isis.levels.2"].flatMap((base) =>
        ["algorithm", "key"].map((key) => `${base}.authentication.${key}`)
    );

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

    static lines(device: Device): string[] {
        return [...EosIgp.bfd(device), ...EosIgp.isis(device), ...EosIgp.ospf(device)];
    }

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

    private static bfd(device: Device): string[] {
        const bfd = device.routing?.bfd;
        if (!bfd || (bfd.interval === EosIgp.BFD_DEFAULT.interval && bfd.multiplier === EosIgp.BFD_DEFAULT.multiplier)) return [];

        const timers = `interval ${bfd.interval} min-rx ${bfd.interval} multiplier ${bfd.multiplier}`;
        return ["router bfd", ...EosIgp.indented([`${timers} default`, `multihop ${timers}`])];
    }

    private static families(ospf: Ospf): readonly Family[] {
        return ospf.address_families ?? EosIgp.OSPF_FAMILIES;
    }

    private static ospf(device: Device): string[] {
        const ospf = device.routing?.ospf;
        if (!ospf) return [];

        const table = ospf.vrf === undefined ? "" : ` vrf ${ospf.vrf}`;
        return EosIgp.families(ospf).flatMap((family) => [
            `${family === "ipv4" ? "router ospf" : "ipv6 router ospf"} ${EosIgp.PROCESS}${table}`,
            ...EosIgp.indented(EosIgp.process(device, ospf, family)),
        ]);
    }

    private static process(device: Device, ospf: Ospf, family: Family): string[] {
        const routerId = device.routing?.router_id;
        const lines = routerId !== undefined && Address.family(routerId) === "ipv4" ? [`router-id ${routerId}`] : [];

        for (const [areaId, area] of Object.entries(ospf.areas)) lines.push(...EosIgp.area(areaId, area, family));

        for (const area of Object.values(ospf.areas)) {
            for (const [name, settings] of Object.entries(area.interfaces)) {
                const takes = family === "ipv6" || !device.interfaces?.loopback?.[name];
                if (settings?.passive && takes) lines.push(`passive-interface ${EosNames.of(device, name)}`);
            }
        }

        for (const source of ospf.redistribute ?? []) lines.push(`redistribute ${source}`);
        if (family === "ipv4") lines.push(`max-lsa ${EosIgp.OSPFV2_MAX_LSA}`);
        return lines;
    }

    private static area(id: string, area: OspfArea, family: Family): string[] {
        const lines: string[] = [];
        const noSummary = area.no_summaries && family === "ipv4" ? " no-summary" : "";
        if (area.type) lines.push(`area ${id} ${area.type}${noSummary}`);

        if (area.stub_default_cost !== undefined && area.stub_default_cost !== EosIgp.DEFAULT_AREA_COST)
            lines.push(`area ${id} default-cost ${area.stub_default_cost}`);

        for (const range of area.ranges ?? []) {
            if (Address.family(range.prefix) !== family) continue;

            const advertise = range.advertise ? "" : " not-advertise";
            const cost = range.cost === undefined ? "" : ` cost ${range.cost}`;
            lines.push(`area ${id} range ${Address.prefixOf(range.prefix)}${advertise}${cost}`);
        }

        return lines;
    }

    private static ospfOf(device: Device, name: string): { area: string; settings: OspfInterface } | undefined {
        for (const [area, { interfaces }] of Object.entries(device.routing?.ospf?.areas ?? {})) {
            const settings = interfaces[name];
            if (settings) return { area, settings };
        }

        return undefined;
    }

    private static isTunnel(device: Device, name: string): boolean {
        return device.interfaces?.gre?.[name] !== undefined;
    }

    static experimental(device: Device): string[] {
        const { ospf, isis } = device.routing ?? {};
        const inOspf = Object.entries(ospf?.areas ?? {}).flatMap(([id, { interfaces }]) =>
            Object.keys(interfaces).map((name) => ({ name, where: `routing.ospf.areas.${id}.interfaces.${name}` }))
        );
        const inIsis = Object.keys(isis?.interfaces ?? {}).map((name) => ({ name, where: `routing.isis.interfaces.${name}` }));
        return [...inOspf, ...inIsis].filter(({ name }) => EosIgp.isTunnel(device, name)).map(({ where }) => where);
    }

    private static printsCost(device: Device, name: string, family: Family, cost: number): boolean {
        const fromBandwidth = family === "ipv4" && Boolean(device.interfaces?.ethernet?.[name]);
        return fromBandwidth || EosIgp.isTunnel(device, name) || cost !== EosIgp.DEFAULT_COST;
    }

    private static ospfInterface(device: Device, name: string): string[] {
        const ospf = device.routing?.ospf;
        const found = EosIgp.ospfOf(device, name);
        if (!ospf || !found) return [];

        const { area, settings } = found;
        const families = EosIgp.families(ospf);
        const lines: string[] = [];

        for (const family of families) {
            const v2 = family === "ipv4";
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

    private static isis(device: Device): string[] {
        const isis = device.routing?.isis;
        if (!isis) return [];

        const body = [`net ${isis.net}`];
        if (isis.level_capability !== "level-1-2") body.push(`is-type ${isis.level_capability}`);
        if (isis.overload_bit) body.push("set-overload-bit");
        body.push(...EosIgp.signing(isis, ""));

        for (const family of isis.address_families) {
            const topology = family === "ipv6" && isis.multi_topology ? ["multi-topology"] : [];
            body.push(`address-family ${family} unicast`, ...EosIgp.indented(topology));
        }

        return [`router isis ${EosIgp.ISIS_INSTANCE}`, ...EosIgp.indented(body)];
    }

    private static signing(isis: Isis, prefix: string): string[] {
        if (isis.authentication)
            return [`${prefix}authentication mode md5`, `${prefix}authentication key 0 ${Secrets.marker(isis.authentication.key)}`];

        const signed = ([1, 2] as const).flatMap((level) => {
            const authentication = isis.levels?.[level]?.authentication;
            return authentication ? [{ level, key: authentication.key }] : [];
        });
        const modes =
            signed.length === 2
                ? [`${prefix}authentication mode md5`]
                : signed.map(({ level }) => `${prefix}authentication mode md5 level-${level}`);
        return [...modes, ...signed.map(({ level, key }) => `${prefix}authentication key 0 ${Secrets.marker(key)} level-${level}`)];
    }

    private static isisInterface(device: Device, name: string): string[] {
        const isis = device.routing?.isis;
        const settings = isis?.interfaces[name];
        if (!isis || !settings) return [];

        const lines = [`isis enable ${EosIgp.ISIS_INSTANCE}`];
        if (settings.metric !== undefined && (EosIgp.isTunnel(device, name) || settings.metric !== EosIgp.DEFAULT_ISIS_METRIC)) {
            lines.push(`isis metric ${settings.metric}`);
            if (isis.multi_topology) lines.push(`isis ipv6 metric ${settings.metric}`);
        }
        if (settings.network === "point-to-point") lines.push("isis network point-to-point");

        if (settings.passive) return [...lines, "isis passive"];
        if (settings.bfd) lines.push("isis bfd");
        return [...lines, ...EosIgp.signing(isis, "isis ")];
    }

    private static cannotRun(device: Device, name: string): string | undefined {
        const port = device.interfaces?.ethernet?.[name];
        const lag = device.interfaces?.lag?.[name];

        if (port && EosNames.isManagement(device, name))
            return `${name} is the management port, which runs no routing protocol. Write a port that routes.`;
        if (port?.in_lag) return `${name} is in LAG ${port.in_lag}, and the LAG routes for it. Write ${port.in_lag}.`;
        if (device.interfaces?.vxlan?.[name])
            return `${name} is a VXLAN segment. On EOS it bridges a VLAN and does not route. Write the VLAN interface of its access_vlan.`;
        if ((port && EosNames.isSwitched(port)) || (lag && EosNames.isSwitched(lag)))
            return `${name} switches. A routing protocol runs on a port that routes, a LAG, or a VLAN interface. Remove its VLANs, or write the VLAN interface.`;
        return undefined;
    }

    private static bfdRefusals(device: Device): string[] {
        const bfd = device.routing?.bfd;
        if (!bfd) return [];

        const found: string[] = [];
        const { min, max } = EosIgp.BFD_INTERVAL;
        if (bfd.interval < min || bfd.interval > max)
            found.push(`routing.bfd.interval ${bfd.interval}: EOS accepts ${min} to ${max} milliseconds. Write a number in that range.`);

        const multiplier = EosIgp.BFD_MULTIPLIER;
        if (bfd.multiplier < multiplier.min || bfd.multiplier > multiplier.max)
            found.push(
                `routing.bfd.multiplier ${bfd.multiplier}: EOS accepts ${multiplier.min} to ${multiplier.max}. Write a number in that range.`
            );
        return found;
    }

    private static routerIdRefusals(device: Device): string[] {
        const { router_id: id, ospf, bgp } = device.routing ?? {};
        if (id === undefined) return [];

        if (!ospf && !bgp)
            return [`routing.router_id ${id}: EOS accepts a router ID in OSPF or BGP only, and this device runs neither. Remove it.`];
        if (Address.family(id) !== "ipv4")
            return [
                `routing.router_id ${id}: OSPF and BGP accept a router ID of 32 bits. Write an IPv4 address, such as the address of the loopback.`,
            ];
        return [];
    }

    private static ospfRefusals(device: Device): string[] {
        const ospf = device.routing?.ospf;
        if (!ospf) return [];

        const found: string[] = [];
        const families = EosIgp.families(ospf);
        const v3 = families.includes("ipv6");

        if (v3 && device.routing?.router_id === undefined)
            found.push("routing.ospf.address_families ipv6: EOS starts OSPFv3 only with a router ID. Write routing.router_id.");

        for (const [areaId, area] of Object.entries(ospf.areas)) {
            const at = `routing.ospf.areas.${areaId}`;
            const largest = EosIgp.MAX_AREA_COST;

            if (area.no_summaries && v3)
                found.push(`${at}.no_summaries: EOS has no no-summary on an OSPFv3 area. Remove it, or remove ipv6 from address_families.`);
            if (area.stub_default_cost !== undefined && area.stub_default_cost > largest)
                found.push(`${at}.stub_default_cost ${area.stub_default_cost}: EOS accepts 1 to ${largest}. Write a cost in that range.`);

            (area.ranges ?? []).forEach((range, index) => {
                if (range.cost !== undefined && (range.cost < 1 || range.cost > largest))
                    found.push(
                        `${at}.ranges[${index}].cost ${range.cost}: EOS accepts 1 to ${largest}. Write a cost in that range. If you remove it, EOS announces the largest cost of the networks in the area.`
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
        if (reason) found.push(`${at}: ${reason}`);
        if (v3 && EosIgp.isTunnel(device, name))
            found.push(`${at}: Circuit does not build OSPFv3 on a GRE tunnel on EOS at this time. Remove ipv6 from address_families.`);

        const network = settings.network;
        if (network === "non-broadcast" || network === "point-to-multipoint")
            found.push(`${at}.network ${network}: EOS has no NBMA or point-to-multipoint links. Write broadcast or point-to-point.`);

        const largest = EosIgp.MAX_OSPFV2_INTERVAL;
        for (const key of ["hello_interval", "dead_interval"] as const) {
            const seconds = settings[key];
            if (v2 && seconds !== undefined && seconds > largest)
                found.push(
                    `${at}.${key} ${seconds}: OSPFv2 accepts 1 to ${largest} seconds. Write a smaller number, or remove ipv4 from address_families.`
                );
        }

        const { authentication } = settings;
        if (authentication && authentication.algorithm !== "md5")
            found.push(`${at}.authentication.algorithm ${authentication.algorithm}: EOS signs OSPFv2 with md5 keys only. Write md5.`);
        const ids = EosIgp.KEY_ID;
        if (authentication && (authentication.key_id < ids.min || authentication.key_id > ids.max))
            found.push(
                `${at}.authentication.key_id ${authentication.key_id}: EOS accepts ${ids.min} to ${ids.max}. Write a number in that range.`
            );

        if (settings.bfd && v3)
            found.push(`${at}.bfd: The EOS manual has no BFD command for OSPFv3. Remove bfd, or remove ipv6 from address_families.`);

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
                if (value !== undefined) found.push(`${at}.${key}: ${name} is a loopback, and has no adjacency. Remove ${key}.`);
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
                    `${where}.algorithm ${authentication.algorithm}: The EOS manual signs IS-IS with md5 or text keys only. Write hmac-md5.`
                );

        for (const [name, settings] of Object.entries(isis.interfaces)) {
            if (!settings) continue;

            const at = `routing.isis.interfaces.${name}`;
            const reason = EosIgp.cannotRun(device, name);
            if (reason) found.push(`${at}: ${reason}`);

            if (settings.bfd && !isis.address_families.includes("ipv4"))
                found.push(`${at}.bfd: EOS runs BFD only for the IPv4 routes of IS-IS. Remove bfd, or add ipv4 to address_families.`);
            if (settings.bfd && device.interfaces?.loopback?.[name])
                found.push(`${at}.bfd: ${name} is a loopback, and has no adjacency. Remove bfd.`);
        }

        return found;
    }
}
