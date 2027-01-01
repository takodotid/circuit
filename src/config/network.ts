import type { Adapter } from "./adapter";
import type { Prefix, Secret } from "./common";
import type { CommunityRequest, CommunityScheme, SchemeCheck } from "./communities";
import type { AnyDevice } from "./device";
import type { ProjectModels } from "./models";
import type { RouteRule } from "./routing";

/** The prefixes of the network, in groups that you select, for example by region. Each group is a map of prefixes by name: `{ region_a: { v4_1: "192.0.2.0/24", v6_1: "2001:db8::/48" } }`. */
export type Prefixes = Readonly<Record<string, Readonly<Record<string, Prefix>>>>;

/** One BGP community of the network, with its description. The NLNOG Ring looking glass and bgp.tools read this format. */
export type Community = {
    /** The community. `nnn` is a number, `x` is one digit, and `a-b` is a range. An example is `65535:0:nnn`. */
    community: string;
    /** The effect of the community. `$0`, `$1`, and the next numbers are the values that the wildcards match, for example `do not announce to AS$0`. */
    description: string;
};

/** A site, such as a data center or an office. */
export type Site = {
    /** The function and the location of the site. */
    description?: string;
    /** The number of the site, for `communities.learned_at_site`. It is the last part of the community that tags the routes from this site, for example `64500:2:0`. */
    number?: number;
};

/** The built-in checks of Circuit, by name. To enable a check, write it here. `D` is the device names of the network. `circuit validate` checks that each name is a device of the network. */
export type Checks<D extends string> = {
    /**
     * Finds the untrusted traffic that can go to a device before a filter checks it.
     *
     * The untrusted VLANs have `untrusted: true` in `switching.vlans`. All other VLANs are trusted. Thus the check also applies to a new VLAN, and you do not need a list of trusted VLANs. You can write `untrusted: true` only while this check is on.
     */
    untrusted_vlans?: {
        /** The devices that filter the traffic. Only these devices can have an address on an untrusted VLAN. If trusted and untrusted VLANs are on one port, one of these devices must be at the other end. */
        filtering_devices: readonly D[];
        /** The links between two switches on which trusted and untrusted VLANs can be together. For each link, write its two devices. For example, one cable between two buildings can have the VLAN of an exchange and the management VLAN of the site. The two devices cannot have an address on an untrusted VLAN. */
        mixed_links?: readonly (readonly [D, D])[];
    };
    /** Checks that each BGP export policy ends with a rule that rejects all routes. Thus the network does not announce a route by accident. The check ignores the exports to neighbors with the `role` of `customer`. */
    exports_end_in_reject?: true;
    /** Checks that each BGP import policy ends with a rule that applies to all routes. That rule is an accept or a reject without `if`. */
    imports_end_in_accept_or_reject?: true;
    /** Checks that a native VLAN has no other function. On one device, it is native on a maximum of one trunk, which is a port or a LAG. It cannot be an access VLAN or a tagged VLAN on that device. */
    native_vlans_are_dead_ends?: true;
    /** Checks the local address of each GRE, VXLAN, and IPsec tunnel. The address must not be in the routes that the device announces to the neighbors through that tunnel. If it is, the replies of the neighbors go back into the tunnel. */
    tunnels_outside_offered?: true;
    /** Checks that a VLAN name has the same ID on all devices of the network. Circuit runs this check when it reads the project. If a VLAN name has two IDs, Circuit stops. The error shows each device, and the file and line of each ID. */
    same_vlan_ids?: true;
};

/** A problem that one of your checks found. If the check knows the device and the path, Circuit also shows the file and line of that path. An example is `sites/site-a/switch-01.ts:21: tenants_dont_clash: switch-01: interfaces.ethernet.10g-2: ...`. */
export type Finding = {
    /** The problem, as a sentence. */
    message: string;
    /** The name of the device that has the problem. */
    device?: string;
    /** The path in that device, as field names. Examples are `interfaces.ethernet.10g-2` and `routing.policies.cogent-export[2]`. */
    path?: string;
};

/**
 * A device as your checks read it, with the data that the device will use:
 *
 * - Each BGP neighbor has the settings of its group.
 * - Each policy has only route rules. If a rule has a `call`, the rules of that policy replace it. The equivalent rules replace a `{ communities }` rule.
 * - If `management.allow` is the name of an address set, the addresses of the set replace it.
 * - The interfaces of an interface set replace the set in a rule. If PPPoE sessions join the set (`services.pppoe_server`), the rule keeps the set.
 *
 * It is a copy. Thus a check cannot change the device.
 */
export type ResolvedDevice = Omit<AnyDevice, "routing" | "management"> & {
    readonly routing?: Omit<NonNullable<AnyDevice["routing"]>, "policies"> & {
        readonly policies?: Readonly<Record<string, readonly RouteRule<string>[]>>;
    };
    readonly management?: Omit<NonNullable<AnyDevice["management"]>, "allow"> & { readonly allow?: readonly Prefix[] };
};

/** The network as your checks read it: its AS, its prefixes, and each device after Circuit merges its parts. */
export type ResolvedNetwork = { readonly asn?: number; readonly prefixes: Prefixes; readonly devices: readonly ResolvedDevice[] };

/** One of your checks. It reads the network with the data that its devices will use, and gives a list of problems. If there are no problems, the list is empty. `circuit validate` runs the check. */
export type Check = (network: ResolvedNetwork) => readonly Finding[];

/** The secrets file of a network. Each line is `NAME="value"`, and Circuit encrypts each value. To change the file, use `circuit secrets`. */
export type NetworkSecrets = {
    /** The path of the file. The path starts at the project root, for example `.circuit/lab-secrets` for a lab network with a different password. Commit this file. */
    file: string;
};

/** The systems that Circuit keeps synchronized with the config. Each system has the command `circuit sync <target>`. */
export type Integrations = {
    /** `circuit sync peeringdb` updates the exchange connections of the network at PeeringDB. The network must have `asn`. */
    peeringdb?: {
        /** An API key with permission to change the record of the network. */
        api_key: Secret;
    };
    /** `circuit sync librenms` adds all devices to LibreNMS for monitoring. LibreNMS gets the name, the SNMP credentials, and the location of each device. It puts the device in a group for its site. */
    librenms?: {
        /** The URL of LibreNMS, for example `https://librenms.example.com`. */
        url: `http://${string}` | `https://${string}`;
        /** An API token with permission to add and change devices and device groups. */
        api_token: Secret;
    };
    /** `circuit sync netbox` updates NetBox from the config. NetBox uses the `site` and the `role` of a device, thus each device must have a `role`. */
    netbox?: {
        /** The URL of NetBox, for example `https://netbox.example.com`. */
        url: `http://${string}` | `https://${string}`;
        /** An API token with write permission. */
        api_token: Secret;
    };
    /** `circuit sync prometheus` writes files in the project for Prometheus and snmp_exporter. Commit these files, and then deploy them with your usual tools. */
    prometheus?: {
        /** The targets file for the `file_sd_configs` of Prometheus. The path starts at the project root, for example `monitoring/targets.json`. The file has one entry for each device with SNMP. */
        targets: string;
        /** The `auths` file for snmp_exporter. The path starts at the project root, for example `monitoring/snmp-auths.yml`. For each password, Circuit writes the name of its secret as `${NAME}`, not its value. If you do not write this field, Circuit does not write the file. */
        auths?: string;
    };
};

/**
 * The data that a device gets from its network, for the editor:
 *
 * - `untrusted`: the `untrusted_vlans` check is on.
 * - `communities`: the network has `communities`.
 * - `groups` and `requests`: the groups and the requests of the community scheme.
 * - `models`: the models that the network and its adapters add.
 * - `keys`: the keys that its adapters add, by platform.
 */
export type NetworkFacts = { untrusted: boolean; communities: boolean; groups: string; requests: string; models: object; keys: object };

/** The data for a part, or for a device in the network, when the network is not known. */
export type AnyFacts = { untrusted: true; communities: true; groups: string; requests: CommunityRequest; models: {}; keys: {} };

/** True if a site has a number, which `learned_at_site` needs. */
export type Numbered<Sites> = true extends (
    Sites[keyof Sites] extends infer X ? (X extends { readonly number: number } ? true : false) : never
)
    ? true
    : false;

/**
 * The input of `circuit()`: the full network without its devices. Each device is in a different file, and joins the network there.
 *
 * - `Sites` is the sites.
 * - `Own` is the `checks`. A key that is not a check of Circuit is one of your checks.
 * - `C` is the `communities`.
 * - `P` is the `prefixes`.
 * - `Added` is the `models`.
 * - `Adapters` is the `adapters`.
 */
export type NetworkSettings<
    Sites extends Readonly<Record<string, Site>>,
    Asn extends number,
    Own = {},
    C = undefined,
    P extends Prefixes = {},
    Added extends ProjectModels = {},
    Adapters extends readonly Adapter[] = [],
> = {
    /** The AS number of the network. BGP on a device uses it, unless the device has `routing.bgp.asn`. */
    asn?: Asn;
    /** The prefixes of the network, in groups that you select. Each group is a map of prefixes by name: `{ region_a: { v4_1: "192.0.2.0/24" } }`. Devices use these names, for example `as64500.prefixes.region_a.v4_1`. Your checks can also read them. */
    prefixes?: P;
    /** The BGP large communities of the network, `asn:code:value` (RFC 8092), with the functions of RFC 8195. Write them only here. A neighbor group has its `groups`. A policy uses the communities with a `{ communities: "import" }` or `{ communities: "export" }` rule. For a looking glass or bgp.tools, `circuit communities` prints the description of each community. */
    communities?: C & CommunityScheme & SchemeCheck<C, Numbered<Sites>>;
    /** The sites by name, such as a data center or an office. Each site is also a site in NetBox and a group in LibreNMS. The `site` of a device is one of these. Each site must have one device or more. */
    sites: Sites;
    /** The checks of Circuit and your checks. To enable a check of Circuit, write its name with its settings. All other names are your checks: functions that read the network and give a list of problems (`Check`). `circuit validate` runs all the checks. You can write `untrusted: true` on a VLAN only while `untrusted_vlans` is here. */
    checks?: Own & Checks<string> & { [K in Exclude<keyof Own, keyof Checks<string>>]: Check };
    /** The hardware models that Circuit does not have, by platform and by name: `{ routeros: { "CCR2116-12G-4S+": { ports: { "10g": 4, "1g": 13 }, spelling: { "10g": "sfp-sfpplus{n}", "1g": "ether{n}" }, switch_chip: "98DX3255" } } }`. A device then uses the name in `model`, and the editor completes its ports. The OS of the device must be a platform of Circuit. */
    models?: Added & ProjectModels;
    /** The adapters of the project, for an OS that Circuit does not have: `adapters: [nxos]`. Each one comes from `adapter()`, in a file such as `adapters/nxos/index.ts`. A device then uses the name of the adapter in `platform`. */
    adapters?: Adapters;
    /** The systems that Circuit keeps synchronized with the config. */
    integrations?: Integrations;
    /** The secrets file of the network. The default is `.circuit/secrets`. */
    secrets?: NetworkSecrets;
};
