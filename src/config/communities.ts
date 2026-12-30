import type { Community } from "./network";
import type { LargeCommunity, StandardCommunity } from "./routing";

/** One option of the scheme. */
export type CommunityOption = {
    /** The second number of `asn:code:value`. RFC 8195 calls it the function. */
    code: number;
    /** Your text for the option in the catalog. It replaces the text of Circuit. The documentation of each option shows the line that this text replaces. */
    description?: string;
};

/** A group of neighbors, such as `transit`. */
export type CommunityGroup = {
    /** The last number of a community for the group, such as the `2` of `64500:1:2`. Do not change it, because the neighbors write it into their routers. */
    value: number;
    /** The text for the group in the catalog, such as `an IP transit`. The default is its name with `a` or `an`, such as `a transit`. */
    description?: string;
};

/** The large communities of the network, `asn:code:value` (RFC 8092), as RFC 8195 uses them. Write only the options that the network has. Each option is an object with a `code`. It can also have a `description` for the catalog. */
export type CommunityScheme = {
    /** The first number of all communities. The default is the `asn` of the network. */
    asn?: number;
    /** The groups of neighbors, by name, such as `{ transit: { value: 1 }, exchange: { value: 2 } }`. A neighbor group shows the groups that it is in. The `_group` options need this field. */
    groups?: Readonly<Record<string, CommunityGroup>>;
    /** A tag for the groups of the neighbor that sent the route: `asn:code:<group value>`. `description` is the text before the group. The default is `Learned from`. */
    learned_from_group?: CommunityOption;
    /** A tag for the site that learned the route: `asn:code:<site number>`, with the `number` of the site from `sites`. `description` is the line for `nnn`. The default is `Learned at site $0`. */
    learned_at_site?: CommunityOption;
    /** A tag for the AS that sent the route: `asn:code:<asn>`. Circuit does not add it to the routes of a customer. Thus all customers can use one import policy. `description` is the line for `nnn`. The default is `Learned from AS$0`. */
    learned_from_as?: CommunityOption;
    /** A request not to announce a route to an AS, `asn:code:<asn>`, or to other networks, `asn:code:0`. `description` is the line for `nnn`. The default is `Do not announce to AS$0`. */
    do_not_announce_to_as?: CommunityOption;
    /** A request not to announce a route to the neighbors of a group: `asn:code:<group value>`. `description` is the text before the group. The default is `Do not announce to`. */
    do_not_announce_to_group?: CommunityOption;
    /** A request to prepend your AS one, two, or three times to an AS: `asn:code:<asn>`. Each `description` is the line for its `nnn`. The default is `Prepend once to AS$0`. */
    prepend?: { once?: CommunityOption; twice?: CommunityOption; three_times?: CommunityOption };
    /** A request to discard all traffic to the route: `asn:code:0`. A neighbor with a `blackhole` community gets the route with that community, and thus it also discards the traffic. Other eBGP neighbors do not get the route. `description` is the line for this request. The default is `Blackhole: dropped in AS<asn>`. */
    blackhole?: CommunityOption;
    /** Your text for some lines of the catalog. The key is the community as the catalog writes it: `{ "64500:2:0": "Learned at site-a" }`. */
    custom_descriptions?: Readonly<Record<string, string>>;
};

/** The options that a neighbor can use to send a request to your network. An import can accept them. */
export type CommunityRequest = "do_not_announce_to_as" | "do_not_announce_to_group" | "prepend" | "blackhole";

/** The requests of a scheme `C`. */
export type RequestsOf<C> = C extends object ? Extract<keyof C, CommunityRequest> : never;

/** The group names of a scheme `C`. */
export type GroupsOf<C> = C extends { readonly groups: infer G } ? keyof G & string : never;

/** The scheme `C`, with an error at each option without its related setting, and at each unknown key. A `_group` option needs `groups`. `learned_at_site` needs a site with a `number` (`Numbered`). The editor continues to show these options. */
export type SchemeCheck<C, Numbered extends boolean> = {
    [K in Exclude<keyof C, keyof CommunityScheme> & string]: `${K} is not an option of communities`;
} & (C extends {
    readonly groups: object;
}
    ? unknown
    : {
          learned_from_group?: "learned_from_group needs communities.groups";
          do_not_announce_to_group?: "do_not_announce_to_group needs communities.groups";
      }) &
    (Numbered extends true ? unknown : { learned_at_site?: "learned_at_site needs a site with a number, in sites" });

/** The communities of a neighbor or its group. `G` is the groups of the scheme. */
export type NeighborCommunities<G extends string> = {
    /** The groups that the neighbor is in, from the `communities.groups` of the network. Its routes get a tag for each group. A request for a group applies to this neighbor. */
    groups?: readonly ([G] extends [never] ? "write communities.groups in circuit.ts" : G)[];
    /** The blackhole community of the neighbor, if it accepts blackhole routes from your network, such as `64501:666`. The neighbor gets each route with a blackhole request, and this community is on that route. */
    blackhole?: StandardCommunity | LargeCommunity;
};

/**
 * A route policy rule for an import. Circuit writes it as two or more rules:
 *
 * 1. Remove the requests that the neighbor cannot send, the tags of your network, and your standard communities, `<asn>:*`.
 * 2. Tag the route with its source.
 *
 * `R` is the requests of the scheme.
 */
export type CommunitiesImport<R extends string> = {
    /** The rules for an import. */
    communities: "import";
    /** The requests that this neighbor can send. They stay on the route. Without this field, the rule removes all requests (RFC 7454). */
    accept_requests?: readonly R[];
    /** Tag the route with its source: the groups of the neighbor, the site, and the AS of the neighbor (not for a customer). The default is `true`. With `false`, the route keeps the tags that it has. Use `false` for iBGP, where a different router of your network set the tags. */
    add_tags?: boolean;
    /** A communities rule contains no other fields. */
    call?: never;
};

/**
 * A route policy rule for an export. Circuit writes it as two or more rules. Write it before the rules that accept. It obeys the requests on each route for this neighbor (do not announce, prepend, blackhole). Then it removes your communities.
 *
 * For a customer, the rule ignores a request for one AS, such as a prepend. For an iBGP neighbor, the rule only removes your communities, because your other routers obey the requests.
 */
export type CommunitiesExport = {
    /** The rules for an export. */
    communities: "export";
    /** Keep your communities on the route. The default is `false`. With `true`, the route keeps all tags and requests. An iBGP neighbor needs this field, and without it `circuit validate` fails. */
    keep_ours?: boolean;
    /** Keep your tags on the route, for a neighbor that must know the source of the route. The rule continues to remove the requests. The default is `false`. */
    send_tags?: boolean;
    /** A communities rule contains no other fields. */
    call?: never;
};

/** A route policy rule that Circuit writes from the scheme, if the network has `communities`. */
export type CommunitiesRule<R extends string> = CommunitiesImport<R> | CommunitiesExport;

type Json = any;

const PREPENDS = [
    ["once", 1],
    ["twice", 2],
    ["three_times", 3],
] as const;
const REQUESTS: CommunityRequest[] = ["do_not_announce_to_as", "do_not_announce_to_group", "prepend", "blackhole"];
const TAGS = ["learned_from_group", "learned_at_site", "learned_from_as"];

const article = (word: string) => `${/^[aeiou]/i.test(word) ? "an" : "a"} ${word}`;

const codesOf = (s: Json, names: string[]): number[] =>
    names.flatMap((n) =>
        n === "prepend" ? PREPENDS.flatMap(([p]) => (s.prepend?.[p] ? [s.prepend[p].code] : [])) : s[n] ? [s[n].code] : []
    );

export function catalog(network: Json): Community[] {
    const s = network.communities;
    if (!s) return [];
    const asn = s.asn ?? network.asn;
    const line = (option: Json, value: number | string, text: string) => ({
        community: `${asn}:${option.code}:${value}`,
        description: text,
    });
    const groups = Object.entries<Json>(s.groups ?? {});
    const named = (name: string, group: Json) => group.description ?? article(name);
    const sites = Object.entries<Json>(network.sites ?? {}).filter(([, site]) => site.number !== undefined);
    const o = s;
    const lines = [
        ...(o.learned_from_group
            ? groups.map(([n, g]) =>
                  line(o.learned_from_group, g.value, `${o.learned_from_group.description ?? "Learned from"} ${named(n, g)}`)
              )
            : []),
        ...(o.learned_at_site
            ? [
                  ...sites.map(([n, site]) => line(o.learned_at_site, site.number, `Learned at ${n}`)),
                  line(o.learned_at_site, "nnn", o.learned_at_site.description ?? "Learned at site $0"),
              ]
            : []),
        ...(o.learned_from_as ? [line(o.learned_from_as, "nnn", o.learned_from_as.description ?? "Learned from AS$0")] : []),
        ...(o.do_not_announce_to_as
            ? [
                  line(o.do_not_announce_to_as, 0, "Do not announce to other networks"),
                  line(o.do_not_announce_to_as, "nnn", o.do_not_announce_to_as.description ?? "Do not announce to AS$0"),
              ]
            : []),
        ...(o.do_not_announce_to_group
            ? groups.map(([n, g]) =>
                  line(
                      o.do_not_announce_to_group,
                      g.value,
                      `${o.do_not_announce_to_group.description ?? "Do not announce to"} ${named(n, g)}`
                  )
              )
            : []),
        ...PREPENDS.flatMap(([p]) =>
            o.prepend?.[p] ? [line(o.prepend[p], "nnn", o.prepend[p].description ?? `Prepend ${p.replace("_", " ")} to AS$0`)] : []
        ),
        ...(o.blackhole ? [line(o.blackhole, 0, o.blackhole.description ?? `Blackhole: dropped in AS${asn}`)] : []),
    ];
    return lines.map((l) => ({ ...l, description: s.custom_descriptions?.[l.community] ?? l.description }));
}

export function schemeProblems(network: Json): string[] {
    const s = network.communities;
    if (!s) return [];
    const found: string[] = [];
    for (const option of ["learned_from_group", "do_not_announce_to_group"])
        if (s[option] && !s.groups) found.push(`communities.${option} needs communities.groups.`);
    if (s.learned_at_site && !Object.values<Json>(network.sites ?? {}).some((site) => site.number !== undefined))
        found.push("communities.learned_at_site needs a site with a number, in sites.");
    const listed = new Set(catalog(network).map((l) => l.community));
    for (const community of Object.keys(s.custom_descriptions ?? {}))
        if (!listed.has(community))
            found.push(
                `communities.custom_descriptions: ${community} is not a community of the scheme. The catalog has ${[...listed].join(", ")}.`
            );
    return found;
}

type Peer = { asn: number; groups: string[]; blackhole?: string; customer: boolean; ibgp: boolean };

/** The rules for one neighbor. If one AS uses the policy, `all` has its rules. If more ASes use it, `own` runs before `shared`. */
type Written = { all: Json[]; own: Json[]; shared: Json[] };

function importRules(s: Json, asn: number, rule: Json, to: Peer, site: number | undefined, groupsShared: boolean): Written {
    const accepted: string[] = rule.accept_requests ?? [];
    const tags = rule.add_tags !== false;
    const off = codesOf(s, [...(tags ? TAGS : []), ...REQUESTS.filter((r) => !accepted.includes(r))]);
    const everything = tags && !REQUESTS.some((r) => accepted.includes(r) && (r === "prepend" ? s.prepend : s[r]));
    const asTag = !!s.learned_from_as && !to.customer;
    const add = tags
        ? [
              ...(s.learned_from_group ? to.groups.map((g) => `${asn}:${s.learned_from_group.code}:${s.groups[g].value}`) : []),
              ...(s.learned_at_site ? [`${asn}:${s.learned_at_site.code}:${site}`] : []),
              ...(asTag ? [`${asn}:${s.learned_from_as.code}:${to.asn}`] : []),
          ]
        : [];
    const set = {
        remove_standard_communities: [`${asn}:*`],
        ...(everything
            ? { remove_large_communities: [`${asn}:*:*`] }
            : off.length
              ? { remove_large_communities: off.map((c) => `${asn}:${c}:*`) }
              : {}),
        ...(add.length ? { add_large_communities: add } : {}),
    };
    const blackhole =
        accepted.includes("blackhole") && s.blackhole
            ? [
                  {
                      description: "Blackhole, asked by the neighbor",
                      if: { large_community: `${asn}:${s.blackhole.code}:0` },
                      set: { blackhole: true },
                  },
              ]
            : [];
    const ownTag = tags && (asTag || (!!s.learned_from_group && to.groups.length > 0 && !groupsShared));
    const tag = {
        description: !tags ? "Requests it may not send taken off" : ownTag ? `Learned from AS${to.asn}` : "Where it was learned",
        set,
    };
    return {
        all: [{ ...tag, description: tags && !to.customer ? `Learned from AS${to.asn}` : tag.description }, ...blackhole],
        own: ownTag ? [tag] : [],
        shared: [...(ownTag ? [] : [tag]), ...blackhole],
    };
}

function exportRules(s: Json, asn: number, rule: Json, to: Peer, groupsShared: boolean): Written {
    const requests = codesOf(s, REQUESTS);
    const ours = rule.keep_ours
        ? {}
        : {
              remove_standard_communities: [`${asn}:*`],
              remove_large_communities: rule.send_tags ? requests.map((c) => `${asn}:${c}:*`) : [`${asn}:*:*`],
          };
    const asks = (option: Json, value: number) => ({ large_community: `${asn}:${option.code}:${value}` });
    const dna = s.do_not_announce_to_as;
    const blackholed = s.blackhole ? [{ description: "Blackholed here, never announced", if: asks(s.blackhole, 0), then: "reject" }] : [];
    const anywhere = dna ? [{ description: "Asked not to be announced anywhere", if: asks(dna, 0), then: "reject" }] : [];
    const toAs =
        dna && !to.customer ? [{ description: `Asked not to be announced to AS${to.asn}`, if: asks(dna, to.asn), then: "reject" }] : [];
    const toGroups = s.do_not_announce_to_group
        ? to.groups.map((g) => ({
              description: `Asked not to be announced to ${g}`,
              if: asks(s.do_not_announce_to_group, s.groups[g].value),
              then: "reject",
          }))
        : [];
    const add =
        to.blackhole?.split(":").length === 3 ? { add_large_communities: [to.blackhole] } : { add_standard_communities: [to.blackhole] };
    const passOn =
        s.blackhole && to.blackhole
            ? [{ description: `Blackhole passed on to AS${to.asn}`, if: asks(s.blackhole, 0), set: { ...ours, ...add }, then: "accept" }]
            : [];
    const prepends = to.customer
        ? []
        : PREPENDS.flatMap(([p, times]) =>
              s.prepend?.[p]
                  ? [
                        {
                            description: `Asked to prepend ${p.replace("_", " ")} to AS${to.asn}`,
                            if: asks(s.prepend[p], to.asn),
                            set: { prepend: times },
                        },
                    ]
                  : []
          );
    const strip = rule.keep_ours
        ? []
        : [{ description: rule.send_tags ? "Our requests stay inside our network" : "Our communities stay inside our network", set: ours }];
    if (to.ibgp) return { all: strip, own: [], shared: strip };
    return {
        all: [...(passOn.length ? [] : blackholed), ...anywhere, ...toAs, ...toGroups, ...passOn, ...prepends, ...strip],
        own: passOn.length
            ? [...anywhere, ...toAs, ...toGroups, ...passOn, ...prepends]
            : [...toAs, ...(groupsShared ? [] : toGroups), ...prepends],
        shared: [...blackholed, ...anywhere, ...(groupsShared ? toGroups : []), ...strip],
    };
}

function neighborsOf(d: Json) {
    const bgp = d.routing?.bgp ?? {};
    return Object.entries<Json>(bgp.neighbors ?? {}).map(([name, x]) => {
        const group = x.neighbor_group ? bgp.neighbor_groups?.[x.neighbor_group] : undefined;
        const c = x.communities ?? group?.communities ?? {};
        return {
            name,
            x,
            group,
            asn: x.remote_as ?? group?.remote_as,
            groups: (c.groups ?? []) as string[],
            blackhole: c.blackhole as string | undefined,
            customer: (x.role ?? group?.role) === "customer",
            import: x.import_policy ?? group?.import_policy,
            export: x.export_policy ?? group?.export_policy,
        };
    });
}

const isCommunities = (rule: Json) => !!rule && typeof rule === "object" && "communities" in rule;

/** Replaces each `{ communities }` rule of a device with the rules for its neighbors, and gives the problems that it finds. */
export function writeCommunities(network: Json, d: Json, at: (map: object | undefined, kind: string, key: string) => string): string[] {
    const found: string[] = [];
    const policies = d.routing?.policies ?? {};
    const bgp = d.routing?.bgp ?? {};
    const neighbors = neighborsOf(d);
    const s = network.communities;
    const blocks = [
        ...Object.entries<Json>(bgp.neighbor_groups ?? {}).map(([n, g]) => ["neighbor_groups", n, g]),
        ...Object.entries<Json>(bgp.neighbors ?? {}).map(([n, x]) => ["neighbors", n, x]),
    ];
    for (const [kind, n, x] of blocks) {
        if (!x.communities) continue;
        const where = `${kind}.${n}`;
        const here = at(bgp[kind], kind, n);
        if (!s) found.push(`${here}routing.bgp.${where}.communities: also write communities in circuit.ts.`);
        else
            for (const g of x.communities.groups ?? [])
                if (!s.groups?.[g])
                    found.push(
                        `${here}routing.bgp.${where}.communities: no group ${g} in communities.groups. The groups are: ${Object.keys(s.groups ?? {}).join(", ") || "none"}.`
                    );
    }
    if (found.length) {
        for (const [, , x] of blocks) delete x.communities;
        return found;
    }

    for (const [p, rules] of Object.entries<Json[]>(policies)) {
        const written = rules.filter(isCommunities);
        if (!written.length) continue;
        const here = `${at(policies, "policies", p)}routing.policies.${p}`;
        if (!s) {
            found.push(`${here}: for a communities rule, also write communities in circuit.ts.`);
            continue;
        }
        const start = found.length;
        const kinds = [...new Set(written.map((r) => r.communities))];
        if (kinds.length > 1)
            found.push(
                `${here}: this policy has communities rules for import and for export. Write one policy for import and one policy for export.`
            );
        const kind: "import" | "export" = kinds[0];
        const other = kind === "import" ? "export" : "import";
        const wrong = neighbors.filter((n) => n[other] === p);
        if (wrong.length)
            found.push(
                `${here}: this policy has a communities ${kind} rule, but it is the ${other} policy of ${wrong.map((n) => n.name).join(", ")}.`
            );
        const users = neighbors.filter((n) => n[kind] === p);
        if (!users.length)
            found.push(
                `${here}: this policy has a communities rule, but it is not the ${kind} policy of a neighbor. Put the rule in the policy that the neighbor names, and not in a policy that a different policy calls.`
            );
        for (const rule of written) {
            for (const r of rule.accept_requests ?? [])
                if (!REQUESTS.includes(r) || !(r === "prepend" ? s.prepend : s[r]))
                    found.push(
                        `${here}: accept_requests: ${r} is not a request of communities. The requests are: ${REQUESTS.filter((q) => (q === "prepend" ? s.prepend : s[q])).join(", ") || "none"}.`
                    );
            if (kind === "import" && rule.add_tags !== false && s.learned_at_site && network.sites?.[d.site]?.number === undefined)
                found.push(
                    `${here}: learned_at_site tags each route with the number of the site, but the site ${d.site} has no number. Write its number in sites.`
                );
        }
        const ours = bgp.asn ?? network.asn;
        if (kind === "export")
            for (const n of users)
                if (n.asn === ours && written.some((r) => r.keep_ours === undefined))
                    found.push(
                        `${here}: ${n.name} is iBGP (AS${ours}), but its communities export rule has no keep_ours. Write true to keep your tags and requests on the routes. Write false to remove them.`
                    );
        for (const n of users) if (n.asn === undefined) found.push(`${here}: ${n.name} has no remote_as, and a communities rule needs it.`);

        const byAs = new Map<number, typeof users>();
        for (const n of users) byAs.set(n.asn, [...(byAs.get(n.asn) ?? []), n]);
        const peer = (asn: number): Peer => {
            const [n] = byAs.get(asn)!;
            return { asn, groups: n!.groups, blackhole: n!.blackhole, customer: n!.customer, ibgp: asn === ours };
        };
        for (const [asn, ns] of byAs)
            if (new Set(ns.map((n) => JSON.stringify([n.groups, n.blackhole, n.customer]))).size > 1)
                found.push(
                    `${here}: the neighbors of AS${asn} that use this policy (${ns.map((n) => n.name).join(", ")}) have different communities or roles. Give them one neighbor group.`
                );
        const ases = [...byAs.keys()];
        if (ases.length > 1 && (written.length > 1 || !isCommunities(rules[0])))
            found.push(
                `${here}: more than one AS uses this policy (${ases.map((a) => `AS${a}`).join(", ")}). Thus its communities rule must be the first rule, and you can write only one.`
            );
        if (found.length > start) continue;

        const site = network.sites?.[d.site]?.number;
        const asn = s.asn ?? network.asn;
        const groupsShared = new Set(users.map((n) => JSON.stringify(n.groups))).size === 1;
        const expand = (rule: Json, to: Peer) =>
            kind === "import" ? importRules(s, asn, rule, to, site, groupsShared) : exportRules(s, asn, rule, to, groupsShared);

        if (ases.length === 1) {
            policies[p] = rules.flatMap((r) => (isCommunities(r) ? expand(r, peer(ases[0]!)).all : [r]));
            continue;
        }

        const parts = ases.map((a) => ({ asn: a, ...expand(rules[0], peer(a)) }));
        if (new Set(parts.map((x) => JSON.stringify(x.shared))).size > 1) {
            found.push(`${here}: the rules of its ASes are different. Write one policy for each AS.`);
            continue;
        }
        policies[p] = [...parts[0]!.shared, ...rules.slice(1)];
        const field = kind === "import" ? "import_policy" : "export_policy";
        const fromGroup = new Map<object, Set<number>>();
        for (const u of users) if (u.x[field] === undefined) fromGroup.set(u.group, (fromGroup.get(u.group) ?? new Set()).add(u.asn));
        for (const { asn: a, own } of parts) {
            if (!own.length) continue;
            const name = `${p}-as${a}`;
            if (policies[name])
                found.push(
                    `${here}: Circuit must make the policy ${name} for AS${a}, but the device has a different policy with that name.`
                );
            policies[name] = [...own, { call: p }];
            for (const n of byAs.get(a)!) {
                if (n.x[field] !== undefined || fromGroup.get(n.group)!.size > 1) n.x[field] = name;
                else n.group[field] = name;
            }
        }
    }

    for (const [, , x] of blocks) delete x.communities;
    return found;
}
