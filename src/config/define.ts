import type { Adapter, AdapterKeys, AdapterModels, PartKeys } from "./adapter";
import type { IP, Secret } from "./common";
import type { AnyDevice, AnyPort, Device, DevicePart, Names, Part } from "./device";
import type { FilterRule, NatRule } from "./firewall";
import type { Port } from "./interfaces";
import type { Model, Platform, PortName, ProjectModels } from "./models";
import type { CommunitiesExport, CommunitiesImport, GroupsOf, RequestsOf } from "./communities";
import type { NetworkFacts, NetworkSettings, Prefixes, Site } from "./network";
import { ACL_RULE, ACTIONS, closest, FILTER_RULE, NAT_RULE, ROUTING_RULE, unknownKeyHelp, unknownKeys } from "./keys";
import type { Shape } from "./keys";
import { caller, innerCaller, made, mark, mergeAll, resolve, ruleList, writtenAt } from "./merge";
import type { Before, Clash, Merged } from "./merge";
import { policyRuleProblem } from "./routing";
import type { CallRule, PolicyRule, RouteRule, RoutingRule } from "./routing";
import type { AclRule } from "./switching";

/** A secret, by its name. Do not write its value in the project. Circuit reads the value when it connects to the device, from the secrets file of the network or from the environment. If the value is an `op://` reference, Circuit reads it from 1Password. */
export const secret = (name: string): Secret => ({ secret: name });

/** A secret in a file, such as a private key in PEM. Circuit reads the file when it connects to the device. The path starts at the root of the project. Keep the file out of git. */
export const secretFile = (path: string): Secret => ({ secret_file: path });

/** A network with its devices: `at` is the line that made each one, and `file` is the file of the device. */
export type Registered = { network: object; at: string; devices: { device: AnyDevice; at: string; file: string }[] };

/** The data that Circuit checks after it reads all devices: `reading` is the device file that it reads at this time. */
export const registry = {
    networks: [] as Registered[],
    sources: [] as { source: object; device: string; file: string; network: object }[],
    rules: [] as { rules: readonly object[]; file: string }[],
    reading: "",
};

type CheckedPorts<Ports extends string, ModelPorts extends string, M extends string, P> = {
    [K in Ports]?: K extends ModelPorts ? P : `${K} is not a port of ${M}`;
};

type Declared<
    Pt extends string,
    L extends string,
    VI extends string,
    I extends string,
    V extends string,
    A extends string,
    P extends string,
    S extends string,
    G extends string,
    T extends string,
    F extends string,
    AS extends string,
    IS extends string,
    U extends string,
    C extends string,
    QC extends string,
    SC extends string,
    AG extends string,
> = {
    port: Pt;
    lag: L;
    vlanInterface: VI;
    interface: I;
    vlan: V;
    acl: A;
    policy: P;
    prefixSet: S;
    neighborGroup: G;
    table: T;
    vrf: F;
    addressSet: AS;
    interfaceSet: IS;
    user: U;
    certificate: C;
    qosClass: QC;
    scheduler: SC;
    adminGroup: AG;
    anyInterface: Pt | L | VI | I;
};

type KeysAt<D, G extends string, K extends string> = D extends { readonly [g in G]?: infer Group }
    ? K extends keyof NonNullable<Group>
        ? keyof NonNullable<NonNullable<Group>[K]> & string
        : never
    : never;

type NamesOf<D> = {
    port: KeysAt<D, "interfaces", "ethernet">;
    lag: KeysAt<D, "interfaces", "lag">;
    vlanInterface: KeysAt<D, "interfaces", "vlan_interface">;
    interface: KeysAt<
        D,
        "interfaces",
        "bridge" | "loopback" | "gre" | "vxlan" | "ipsec" | "wireguard" | "eoip" | "pseudowire" | "pppoe_client"
    >;
    vlan: KeysAt<D, "switching", "vlans">;
    acl: KeysAt<D, "switching", "acls">;
    policy: KeysAt<D, "routing", "policies">;
    prefixSet: KeysAt<D, "routing", "prefix_sets">;
    neighborGroup: D extends { readonly routing?: { readonly bgp?: { readonly neighbor_groups?: infer G } } } ? keyof G & string : never;
    table: KeysAt<D, "routing", "tables">;
    vrf: KeysAt<D, "routing", "vrfs">;
    addressSet: KeysAt<D, "firewall", "address_sets">;
    interfaceSet: KeysAt<D, "firewall", "interface_sets">;
    user: KeysAt<D, "system", "users">;
    certificate: KeysAt<D, "system", "certificates">;
    qosClass: KeysAt<D, "qos", "classes">;
    scheduler: KeysAt<D, "qos", "schedulers">;
    adminGroup: D extends { readonly routing?: { readonly mpls?: { readonly rsvp_te?: { readonly admin_groups?: infer A } } } }
        ? keyof A & string
        : never;
    anyInterface: KeysAt<
        D,
        "interfaces",
        | "ethernet"
        | "lag"
        | "vlan_interface"
        | "bridge"
        | "loopback"
        | "gre"
        | "vxlan"
        | "ipsec"
        | "wireguard"
        | "eoip"
        | "pseudowire"
        | "pppoe_client"
    >;
};

type EthernetOf<P extends string, M extends string, N extends Names, Net extends NetworkFacts> = CheckedPorts<
    N["port"],
    PortName<P, M, Net["models"]>,
    M,
    Port<NoInfer<N["vlan"]>, NoInfer<N["acl"]>, NoInfer<N["lag"]>, NoInfer<N["vrf"]>, NoInfer<N["table"]>, NoInfer<N["scheduler"]>>
>;

type All<Own extends Names, Parts extends readonly object[]> = {
    [K in keyof Names]: Own[K] | NamesOf<Merged<Parts>>[K];
};

type PartOf<S, Name extends string> = S extends { readonly [K in Name]: infer P } ? P : {};

type PartsOf<Sources extends readonly object[], Name extends string> = { [I in keyof Sources]: PartOf<Sources[I], Name> };

/**
 * Declares one device of this network, in its file in `sites/`. Circuit imports the file, and the call adds the device to this network:
 *
 * ```ts
 * export default as64500.device({ name: "switch-02", site: "site-b", ... });
 * export default as64500.device({ name: "edge-01", include: [tenants.parts], site: "site-a", ... });
 * ```
 *
 * `site` is one of the `sites` of the network. Some fields are only available if the network has a related setting:
 *
 * - `untrusted: true` on a VLAN: the check `untrusted_vlans`.
 * - `communities` of a neighbor, and a `{ communities }` rule of a policy: the `communities` of the network, with its groups and requests.
 *
 * `include` lists the sources of the device, such as the tenants. A source is an object with hostnames as keys, and each value is a part. The device gets the part with its `name` from each source, and merges it as `merge` does. If Circuit finds one of these problems, it stops. The editor shows the problems when it can:
 *
 * - Two sources write different values for one field.
 * - Two sources write the same rule list.
 * - A hostname is not a device of the network.
 *
 * A field accepts only the names that the device and its parts declare, such as VLANs, interfaces, sets, ACLs, and policies. The port names come from the model.
 */
export type DeviceOf<Sites extends string, Net extends NetworkFacts> = <
    const Name extends string,
    const P extends Platform | (keyof Net["keys"] & string),
    const M extends Model<P, Net["models"]>,
    const Sources extends readonly object[] = [],
    const Ports extends string = never,
    const Lags extends string = never,
    const VlanInterfaces extends string = never,
    const OtherInterfaces extends string = never,
    const Vlans extends string = never,
    const Acls extends string = never,
    const Policies extends string = never,
    const PrefixSets extends string = never,
    const NeighborGroups extends string = never,
    const Tables extends string = never,
    const Vrfs extends string = never,
    const AddressSets extends string = never,
    const InterfaceSets extends string = never,
    const Users extends string = never,
    const Certificates extends string = never,
    const QosClasses extends string = never,
    const Schedulers extends string = never,
    const AdminGroups extends string = never,
>(
    device: {
        /** The site of the device, from the `sites` of the network. It is also the site of the device in NetBox, and its group in LibreNMS. */
        site: Sites;
        /** The sources that the device gets parts from. Write this field directly after `name`: `include: [tenants.parts]`. Each source is an object with hostnames as keys. The device gets the part with its `name` from each source, in this sequence, and merges the part into its fields. */
        include?: {
            [I in keyof Sources]: Sources[I] & {
                readonly [K in Name]?: Clash<PartOf<Sources[I], Name>, Before<PartsOf<Sources, Name>, I>> &
                    Part<
                        All<
                            Declared<
                                Ports,
                                Lags,
                                VlanInterfaces,
                                OtherInterfaces,
                                Vlans,
                                Acls,
                                Policies,
                                PrefixSets,
                                NeighborGroups,
                                Tables,
                                Vrfs,
                                AddressSets,
                                InterfaceSets,
                                Users,
                                Certificates,
                                QosClasses,
                                Schedulers,
                                AdminGroups
                            >,
                            PartsOf<Sources, Name>
                        >,
                        EthernetOf<
                            P,
                            M,
                            All<
                                Declared<
                                    Ports,
                                    Lags,
                                    VlanInterfaces,
                                    OtherInterfaces,
                                    Vlans,
                                    Acls,
                                    Policies,
                                    PrefixSets,
                                    NeighborGroups,
                                    Tables,
                                    Vrfs,
                                    AddressSets,
                                    InterfaceSets,
                                    Users,
                                    Certificates,
                                    QosClasses,
                                    Schedulers,
                                    AdminGroups
                                >,
                                PartsOf<Sources, Name>
                            >,
                            Net
                        >,
                        Net
                    > &
                    (P extends keyof Net["keys"] ? PartKeys<Pick<Net["keys"], P>> : unknown);
            };
        };
    } & Device<
        P,
        M,
        string,
        All<
            Declared<
                Ports,
                Lags,
                VlanInterfaces,
                OtherInterfaces,
                Vlans,
                Acls,
                Policies,
                PrefixSets,
                NeighborGroups,
                Tables,
                Vrfs,
                AddressSets,
                InterfaceSets,
                Users,
                Certificates,
                QosClasses,
                Schedulers,
                AdminGroups
            >,
            PartsOf<Sources, Name>
        >,
        EthernetOf<
            P,
            M,
            All<
                Declared<
                    Ports,
                    Lags,
                    VlanInterfaces,
                    OtherInterfaces,
                    Vlans,
                    Acls,
                    Policies,
                    PrefixSets,
                    NeighborGroups,
                    Tables,
                    Vrfs,
                    AddressSets,
                    InterfaceSets,
                    Users,
                    Certificates,
                    QosClasses,
                    Schedulers,
                    AdminGroups
                >,
                PartsOf<Sources, Name>
            >,
            Net
        >,
        Name,
        Net
    > &
        (P extends keyof Net["keys"] ? Net["keys"][P] : unknown)
) => Device<
    P,
    M,
    Sites,
    All<
        Declared<
            Ports,
            Lags,
            VlanInterfaces,
            OtherInterfaces,
            Vlans,
            Acls,
            Policies,
            PrefixSets,
            NeighborGroups,
            Tables,
            Vrfs,
            AddressSets,
            InterfaceSets,
            Users,
            Certificates,
            QosClasses,
            Schedulers,
            AdminGroups
        >,
        PartsOf<Sources, Name>
    >,
    Record<Ports | NamesOf<Merged<PartsOf<Sources, Name>>>["port"], AnyPort>,
    Name
>;

function addDevice(network: Registered, written: AnyDevice & { include?: readonly object[] }): AnyDevice {
    const at = caller();
    const include = written.include;
    delete written.include;
    const device: AnyDevice = written;
    resolve(device, "");
    const given = (include ?? []).map((source) => resolve(source, "")) as readonly Record<string, object>[];
    given.forEach((source, i) => {
        if (!source || typeof source !== "object" || Array.isArray(source))
            throw new Error(
                `${at}: ${device.name}: include[${i}] is ${Array.isArray(source) ? "a list" : JSON.stringify(source)}, and not a source with hostnames as keys, such as tenants.parts.`
            );
    });
    registry.sources.push(...given.map((source) => ({ source, device: device.name, file: at, network: network.network })));
    const merged = mergeAll([device, ...given.map((source) => source[device.name])], at) as AnyDevice;
    network.devices.push({ device: merged, at, file: registry.reading });
    return merged;
}

type Flat<X> = X extends readonly (infer Y)[] ? Flat<Y> : X;

type AllKeys<U> = U extends unknown ? keyof U : never;

type Drop1<S extends string> = S extends `${infer A}${infer B}` ? B | `${A}${Drop1<B>}` : never;

/** True if `A` becomes `B` when you add, remove, or change one letter, or interchange two letters that are next to each other. */
type Near<A extends string, B extends string> =
    A extends Drop1<B> ? true : B extends Drop1<A> ? true : [Drop1<A> & Drop1<B>] extends [never] ? false : true;

type DidYouMean<K extends string, Known extends string> = {
    [P in Known]: Near<K, P> extends true ? P : never;
}[Known] extends infer M extends string
    ? [M] extends [never]
        ? ""
        : ` The nearest name is ${M}.`
    : "";

type NoField<K extends string, Known, Of extends string> = `${K} is not a field of ${Of}.${DidYouMean<K, Known & string>}`;

type ValueAt<U, K> = U extends unknown ? (K extends keyof U ? U[K] : never) : never;
type ListItemOf<R> =
    Extract<NonNullable<R>, readonly unknown[]> extends infer A
        ? [A] extends [never]
            ? never
            : A extends readonly (infer E)[]
              ? E
              : never
        : never;

type MapsOf<R> = Exclude<NonNullable<R>, string | number | boolean | bigint | symbol | readonly unknown[]>;

type HoldsMaps<R> = [MapsOf<R> | MapsOf<ListItemOf<R>>] extends [never] ? false : true;

/** `X` with a correction at each incorrect key, and thus the editor shows a short error at that key. */
type Fix<X, R, Of extends string> =
    IsNameMap<R> extends true
        ? X
        : X extends readonly unknown[]
          ? { [I in keyof X]: Fix<X[I], ListItemOf<R>, Of> }
          : X extends object
            ? {
                  [K in keyof X]: K extends AllKeys<MapsOf<R>>
                      ? K extends "then"
                          ? [X[K]] extends [ValueAt<MapsOf<R>, K>]
                              ? X[K]
                              : ValueAt<MapsOf<R>, K>
                          : HoldsMaps<ValueAt<MapsOf<R>, K>> extends true
                            ? Fix<X[K], ValueAt<MapsOf<R>, K>, K & string>
                            : X[K]
                      : NoField<K & string, AllKeys<MapsOf<R>>, Of>;
              }
            : X;

type IsNameMap<R> = [MapsOf<R>] extends [never]
    ? false
    : string extends AllKeys<MapsOf<R>>
      ? [ListItemOf<R>] extends [never]
          ? true
          : false
      : false;

type Checked<X, R, Of extends string> = X extends Fix<X, R, Of> ? X : Fix<X, R, Of>;

type PolicyRuleOf<X> = X extends { readonly call: unknown }
    ? [CallRule<string>, "a call rule"]
    : X extends { readonly communities: "import" }
      ? [CommunitiesImport<string>, "a communities import rule"]
      : X extends { readonly communities: "export" }
        ? [CommunitiesExport, "a communities export rule"]
        : [RouteRule<string>, "a route policy rule"];

type RuleOf<X, E> =
    "call" extends AllKeys<E>
        ? PolicyRuleOf<X>
        : "fast_path" extends AllKeys<E>
          ? [E, "a filter rule"]
          : "to_address" extends AllKeys<E>
            ? [E, "a nat rule"]
            : "rate" extends AllKeys<E>
              ? [E, "an acl rule"]
              : "fallback" extends AllKeys<E>
                ? [E, "a policy-routing rule"]
                : [E, "an item of this list"];

type ItemChecked<X, E> = X extends readonly unknown[]
    ? { [J in keyof X]: ItemChecked<X[J], E> }
    : X extends object
      ? Checked<X, RuleOf<X, E>[0], RuleOf<X, E>[1]>
      : X;

type IsBadItem<X, E> = true extends (Flat<X> extends infer Y ? (Y extends ItemChecked<Y, E> ? false : true) : never) ? true : false;

type ListOf<F> = Extract<NonNullable<F>, readonly unknown[]>;

type ItemOrList<E> = E | (readonly ItemOrList<E>[] & { readonly [K in AllKeys<Extract<E, object>>]?: never });

type MapItems<T extends readonly unknown[]> = { [I in keyof T]: T[I] & {} & Clash<T[I], Before<T, I>> };

type AllMaps<T extends readonly unknown[]> = true extends (
    T[number] extends infer X ? (X extends readonly unknown[] ? true : X extends object ? false : true) : never
)
    ? false
    : true;

/**
 * Joins items into one list or one map, in sequence: `merge([rule_a, tenants.rules.router_input, rule_b])`. An item is a value or a list, and a list can contain other lists. Thus you do not need `...`.
 *
 * The field that contains the result selects the type of the result:
 *
 * - **A list** (rules, trunk VLANs, addresses, static routes): one list without inner lists. The editor completes each item and finds its errors, with the names of the device. A rule list keeps all items, in sequence. Each other list keeps only one of two equal items.
 * - **A map** (a part, VLANs, interfaces, a source, a tenant): the keys of all maps together, as [Parts and merge](https://circuit.tako.id/guide/parts) shows. Circuit joins the lists in the maps, and it keeps all rules that come from `part`, in sequence. If two items write the same rule list of a device, or different values at one path, `merge` fails. The error shows the two files.
 * - **No field** (`export const tenants = merge([terramix])`): a map if all items are maps, or a list if not.
 *
 * It is an error to write the same map two times in one `merge`.
 */
export function merge<const T extends readonly unknown[], F = unknown>(
    items: unknown extends F
        ? AllMaps<T> extends true
            ? MapItems<T>
            : T
        : [ListOf<F>] extends [never]
          ? MapItems<T>
          : {
                [I in keyof T]: IsBadItem<T[I], ListOf<F>[number]> extends true
                    ? ItemChecked<T[I] & {}, ListOf<F>[number]>
                    : ItemOrList<ListOf<F>[number]>;
            }
): [T] extends [never]
    ? F
    : unknown extends F
      ? AllMaps<T> extends true
          ? Merged<T>
          : readonly Flat<T[number]>[]
      : [ListOf<F>] extends [never]
        ? Merged<T>
        : ListOf<F>;
/** No code calls this overload. It makes TypeScript read `merge` only after it finds the names that the device declares. */
export function merge<X>(deferred: never, _: never): () => X;
export function merge(items: readonly unknown[]): unknown {
    return made(items, caller());
}

type Rules = {
    filter: FilterRule<string, string, string>;
    nat: NatRule<string, string, string>;
    acl: AclRule<string>;
    policy: PolicyRule<string, string>;
    "policy-routing": RoutingRule<string, string>;
};

type Kinds = {
    device: DevicePart;
    filter: readonly Rules["filter"][];
    nat: readonly Rules["nat"][];
    acl: readonly Rules["acl"][];
    policy: readonly Rules["policy"][];
    "policy-routing": readonly Rules["policy-routing"][];
};

type PartChecked<T, K, Keys = unknown> = K extends "device"
    ? Checked<T, DevicePart & Keys, "a device part">
    : K extends "policy"
      ? T extends ItemChecked<T, Rules["policy"]>
          ? T
          : ItemChecked<T, Rules["policy"]>
      : K extends Exclude<keyof Rules, "policy">
        ? Checked<T, readonly Rules[K][], K extends "acl" ? "an acl rule" : `a ${K} rule`>
        : T;

const RULE_SHAPES: Record<string, Shape> = { filter: FILTER_RULE, nat: NAT_RULE, acl: ACL_RULE, "policy-routing": ROUTING_RULE };
const THEN: Record<string, readonly string[]> = ACTIONS;

const mapAt = (value: unknown, path: string): unknown =>
    (path.match(/[^.[\]]+/g) ?? []).reduce<unknown>(
        (v, step) => (v && typeof v === "object" ? (v as Record<string, unknown>)[step] : undefined),
        value
    );

/**
 * A part that you write in one file and use in a different file. The first argument gives its type, and the editor completes the part and finds its errors:
 *
 * - `part("device", { ... })` is a part of a device, with the fields of a device. A source gives it to a device by hostname: `{ "edge-01": part("device", { ... }) }`. When Circuit reads that device, it checks the names in the part.
 * - `part("filter", [...])`, `"nat"`, `"acl"`, `"policy"`, and `"policy-routing"` are rules for a rule list in a different file. An example is the rules of each tenant for the input chain of the router. That file uses `merge` to put them in the list: `rules: merge([rule_a, tenants.rules.router_input])`.
 *
 * If no device contains the rules, `circuit validate` fails.
 */
export function part<const K extends keyof Kinds, const T>(
    kind: K,
    value: Kinds[K] & PartChecked<T, K>
): K extends "device" ? T : T extends PartChecked<T, K> ? T : readonly never[] {
    const file = caller();
    const inner = innerCaller();
    if (!(kind in RULE_SHAPES) && kind !== "device" && kind !== "policy")
        throw new Error(`${file}: part has no type "${kind}". The types are device, policy, ${Object.keys(RULE_SHAPES).join(", ")}.`);
    if (kind === "policy") {
        if (!Array.isArray(value)) throw new Error(`${file}: a policy part must be a list of rules.`);
        value.forEach((rule: unknown, i: number) => {
            const problem = policyRuleProblem(rule);
            if (problem) throw new Error(`${file}: rule ${i + 1} of this policy part: ${problem}`);
        });
        registry.rules.push({ rules: value, file });
    }
    const shape = RULE_SHAPES[kind];
    if (shape) {
        const article = kind === "acl" ? "an" : "a";
        if (!Array.isArray(value)) throw new Error(`${file}: ${article} ${kind} part must be a list of rules.`);
        mark(value, file, inner);
        const takes = THEN[kind];
        const wrong = [
            ...unknownKeys(value, [shape]).map((u) => {
                const [, i = "0", within = ""] = /^\[(\d+)\]\.?(.*)$/.exec(u.path) ?? [];
                const key = within ? `${within}.${u.key}` : u.key;
                return `${writtenAt(mapAt(value, u.path), u.key)}rule ${Number(i) + 1} of this ${kind} part: ${key}: Circuit has no field with this name. ${unknownKeyHelp(u)}`;
            }),
            ...(takes
                ? value.flatMap((rule: Record<string, unknown>, i: number) => {
                      if (takes.includes(rule.then as string)) return [];
                      const hint = typeof rule.then === "string" ? closest(rule.then, takes) : undefined;
                      return [
                          `${writtenAt(rule, "then")}rule ${i + 1} of this ${kind} part: then cannot be ${JSON.stringify(rule.then)} in ${article} ${kind} rule. ${hint ? `The nearest value is ${hint}.` : `It can be ${takes.join(", ")}.`}`,
                      ];
                  })
                : []),
        ];
        if (wrong.length) throw new Error(wrong.join("\n"));
        registry.rules.push({ rules: value, file });
    }
    return (kind === "device" ? mark(value, file, inner) : ruleList(mark(value as object, file, inner))) as never;
}

export const BGP_NEIGHBORS = Symbol("every BGP neighbor");

/** The addresses of all BGP neighbors of this device, as an address set: `address_sets: { "bgp-neighbors": bgpNeighbors() }`. Circuit reads them from `routing.bgp.neighbors`. Thus you write a new neighbor only one time. Write this function as the only value of the set. Rules use the set by its name: `src_address_set: "bgp-neighbors"`. */
export function bgpNeighbors(): readonly IP[] {
    return Object.defineProperty([], BGP_NEIGHBORS, { value: true });
}

/** A value that you write one time, and use in this file or in a different file. Its type is the exact value. For example, `literal(["transit", "exchange"])` keeps the two VLAN names. Thus a device can use it in a field for VLANs, and the editor finds an incorrect name. Without `literal`, the type is only a list of strings. */
export function literal<const T>(values: T): T {
    return mark(values, caller());
}

/** The function `part` with the keys that the adapters of the network add to a device. */
type PartFor<Keys> = <const K extends keyof Kinds, const T>(
    kind: K,
    value: Kinds[K] & (K extends "device" ? Keys : unknown) & PartChecked<T, K, Keys>
) => K extends "device" ? T : T extends PartChecked<T, K, Keys> ? T : readonly never[];

type FactsOf<Own, C, Added extends ProjectModels, Adapters extends readonly Adapter[]> = {
    untrusted: Own extends { readonly untrusted_vlans: object } ? true : false;
    communities: C extends object ? true : false;
    groups: GroupsOf<C>;
    requests: RequestsOf<C>;
    models: Added & AdapterModels<Adapters>;
    keys: AdapterKeys<Adapters>;
};

/** The network that `circuit()` makes: its settings, and `device()`, which gets its types from these settings. */
export type Network<
    Sites extends Readonly<Record<string, Site>>,
    Asn extends number,
    Own,
    C,
    P extends Prefixes,
    Added extends ProjectModels = {},
    Adapters extends readonly Adapter[] = [],
> = Readonly<NetworkSettings<Sites, Asn, Own, C, P, Added, Adapters>> & {
    /** The AS number of the network. */
    readonly asn: Asn;
    /** The prefixes of the network. A device uses them by name: `as64500.prefixes.region_a.v4_1`. This map is empty if `circuit()` has no prefixes. */
    readonly prefixes: P;
    /** Declares one device of this network, in its file in `sites/`: `export default as64500.device({ name: "edge-01", include: [tenants.parts], ... })`. */
    readonly device: DeviceOf<keyof Sites & string, FactsOf<Own, C, Added, Adapters>>;
    /** The function `part`, which also accepts the keys of the `adapters` of this network: `as64500.part("device", { nxos: { ... } })`. */
    readonly part: PartFor<PartKeys<AdapterKeys<Adapters>>>;
};

/**
 * Declares a network, in `circuit.ts` at the root of the project: `export const as64500 = circuit({ asn: 64500, sites: { ... }, checks: { ... } })`. Give it the name of its AS. Each device is `as64500.device({ ... })`, in its file in `sites/`.
 *
 * The types of a device come from the settings of the network: its sites, its `models`, its `adapters`, the check `untrusted_vlans`, and its `communities`. Circuit imports `circuit.ts` first, and then all device files. Thus do not import a device file in `circuit.ts`.
 *
 * A project can have two or more networks, such as two ASes. Write one `circuit()` for each network. Export each one from `circuit.ts` with a different name.
 *
 * To add a check, write its name and its function in `checks`: `checks: { exports_end_in_reject: true, prefixes_stay_in_region: prefixesStayInRegion }`. The function reads the network as its devices will run it (`ResolvedNetwork`).
 */
export function circuit<
    const Sites extends Readonly<Record<string, Site>>,
    const Asn extends number,
    const Own = {},
    const C = undefined,
    const P extends Prefixes = {},
    const Added extends ProjectModels = {},
    const Adapters extends readonly Adapter[] = [],
>(settings: NetworkSettings<Sites, Asn, Own, C, P, Added, Adapters>): Network<Sites, Asn, Own, C, P, Added, Adapters> {
    const registered: Registered = { network: {}, at: caller(), devices: [] };
    registered.network = {
        ...settings,
        prefixes: settings.prefixes ?? {},
        part,
        device: (device: AnyDevice) => addDevice(registered, device),
    };
    registry.networks.push(registered);
    return registered.network as never;
}

export type { Names };
