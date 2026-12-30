/**
 * A secret value, such as a password or a key. Do not write the plain-text value in the project. Circuit reads the value only when it connects to the device, for example for `diff` or `apply`.
 *
 * `secret("NAME")` reads a value from the secrets file of the network or from the environment. The default file is `.circuit/secrets`. To set the value, use `circuit secrets`. If the value is an `op://vault/item/field` reference, Circuit reads it from 1Password.
 *
 * `secretFile("path")` reads a file. The path starts at the project root. Use it for a value with more than one line, such as a private key in PEM. Do not add that file to git.
 */
export type Secret =
    | {
          /** The name of the secret, as you write it in `circuit secrets set NAME`. */
          readonly secret: string;
      }
    | {
          /** The path of the file that contains the value. The path starts at the project root. */
          readonly secret_file: string;
      };

/** An IPv4 address: four numbers from 0 to 255, with dots between them, for example `192.0.2.1`. The editor checks the format, and `circuit validate` checks the numbers. */
export type IPv4 = `${number}.${number}.${number}.${number}`;

/** An IPv6 address: groups with colons between them, for example `2001:db8::1`. The editor checks only that there is a colon. `circuit validate` checks the full address. */
export type IPv6 = `${string}:${string}`;

/** An IPv4 or IPv6 address without a length, for example `192.0.2.1` or `2001:db8::1`. */
export type IP = IPv4 | IPv6;

/** A network with its length, for example `192.0.2.0/24` or `2001:db8::/32`. */
export type Prefix = `${IP}/${number}`;

/** The address of an interface with its length, for example `192.0.2.1/24` or `2001:db8::1/64`. */
export type InterfaceAddress = `${IP}/${number}`;

/** The address of one host, with or without a length, for example `192.0.2.1` or `192.0.2.1/24`. Thus you can use the address of an interface again, with its length. Circuit writes only the address to the device. */
export type HostAddress = IP | InterfaceAddress;

/** A MAC address: six pairs of hex digits with colons between them, for example `02:00:00:00:00:01`. */
export type MacAddress = `${string}:${string}:${string}:${string}:${string}:${string}`;

/** An address family. */
export type Family = "ipv4" | "ipv6";

/**
 * A DSCP (RFC 2474), by its name in the IANA DSCP registry:
 *
 * - `cs0` to `cs7`: the class selectors (RFC 2474). `cs0` is for best-effort traffic, and traffic without a mark has this DSCP.
 * - `af11` to `af43`: Assured Forwarding (RFC 2597).
 * - `ef`: Expedited Forwarding (RFC 3246).
 * - `voice-admit`: calls that got their capacity before the start (RFC 5865).
 * - `le`: Lower Effort (RFC 8622).
 * - `nqb`: Non-Queue-Building (RFC 9956).
 *
 * RFC 4594 gives a DSCP to each service class. For example, phone calls have `ef`, video calls have `af41`, and routing protocols have `cs6`.
 */
export type Dscp =
    | "cs0"
    | "cs1"
    | "cs2"
    | "cs3"
    | "cs4"
    | "cs5"
    | "cs6"
    | "cs7"
    | "af11"
    | "af12"
    | "af13"
    | "af21"
    | "af22"
    | "af23"
    | "af31"
    | "af32"
    | "af33"
    | "af41"
    | "af42"
    | "af43"
    | "ef"
    | "voice-admit"
    | "le"
    | "nqb";

/** A rate in bit/s, more than 0, for example `2G`, `500M`, or `64k`. Decimals are permitted, for example `1.5G`. */
export type Rate = `${number}${"k" | "M" | "G"}`;

/** A rate limit. If you write only a rate, such as `200M`, the device uses its default burst. To set the burst, write `{ cir, bc }`. These are the committed information rate and the committed burst size of RFC 2697. */
export type Limit =
    | Rate
    | {
          /** The committed information rate. */
          cir: Rate;
          /** The committed burst: the maximum number of bytes that can go through together above the rate. It is an integer, more than 0. */
          bc: number;
          pir?: never;
          be?: never;
          exceed?: never;
      };

/**
 * A rate limit with two rates: the two-rate three-color marker of RFC 2698, in color-blind mode.
 *
 * - Traffic up to `cir` goes through without a change.
 * - Traffic above `cir` and up to `pir` goes through with `exceed.dscp`.
 * - The device discards traffic above `pir`.
 *
 * RFC 2698 gives each rate a burst. The names come from OpenConfig, for example `{ cir: "100M", bc: 1_250_000, pir: "200M", be: 2_500_000, exceed: { dscp: "af12" } }`.
 */
export type TwoRateLimit = {
    /** The committed information rate. Traffic up to this rate goes through without a change. */
    cir: Rate;
    /** The committed burst: the maximum number of bytes that can go through together above `cir` without a change. It is an integer, more than 0. */
    bc: number;
    /** The peak information rate, equal to or more than `cir`. The device discards traffic above this rate. */
    pir: Rate;
    /** The peak burst: the maximum number of bytes that can go through together above `pir`. It is an integer, more than 0. */
    be: number;
    /** The change to the traffic between `cir` and `pir`. */
    exceed: {
        /** The DSCP that the device writes in this traffic, for example `af12`. The drop precedence of `af12` is above that of `af11` (RFC 2597). */
        dscp: Dscp;
    };
};

/** The mark that a port trusts in an ingress packet: the DSCP (RFC 2474), or the PCP of the VLAN tag (IEEE 802.1Q). */
export type QosTrust = "dscp" | "pcp";

/** The severity of a log message, from the highest to the lowest. A threshold also includes all higher severities. */
export type Severity = "emergency" | "alert" | "critical" | "error" | "warning" | "notice" | "info" | "debug";

/** A TCP or UDP port number, 1 to 65535. */
export type PortNumber = number;

/** Rules in sequence. The device checks the rules from the first to the last. Write the full list in one location: in the device, or in one part. To add rules from other files, use `merge`, for example `merge([own_rule, tenants.rules.router_input, last_rule])`. If the same list is in two locations, Circuit stops and shows the two locations. */
export type Ordered<Rule> = readonly Rule[];

/** One value, or a list of values. In the match of a rule, one value of the list is enough. If the platform does not have lists, Circuit writes one rule for each value. */
export type OneOrMore<T> = T | readonly T[];

/** Entries by name, such as VLANs or policies. The device declares each name here. Then other fields of the device can use the name. */
export type Named<K extends string, V> = { [N in K]?: V };
