import type { Prefix, Secret } from "./common";

/** A service that gives access to the device. To disable the service, do not write it. `F` is the VRFs of the device. */
export type Service<F extends string = string> = {
    /** The sources that can use the service. The default is `management.allow`. */
    allow?: readonly Prefix[];
    /** The TCP or UDP port. The default is the standard port of the protocol. */
    port?: number;
    /** The VRF of the service, from `routing.vrfs`. The default is the main routing table. */
    vrf?: F;
};

/**
 * The access to the device, for persons and tools. For SNMP, use `monitoring.snmp`.
 *
 * - `I` is the ports and interfaces of the device.
 * - `C` is the certificates of the device.
 * - `AS` is the address sets of the device.
 * - `F` is the VRFs of the device.
 */
export type Management<I extends string, C extends string, AS extends string = string, F extends string = string> = {
    /** The sources that can use each service that does not have its `allow` field. Write a list, or the name of one of `firewall.address_sets`. If a filter also uses these sources, the name lets you write them only one time. The set cannot be `"external"`. */
    allow?: readonly Prefix[] | AS;
    /** The ports and interfaces where the services reply. All other interfaces reply only to ping. The default is all ports and interfaces with an address. At this time, only FortiOS has this field. */
    interfaces?: readonly I[];
    /** The SSH service. */
    ssh?: Service<F> & {
        /** Also accept previous ciphers, MACs, and key exchanges, which are weak. The default is off. */
        weak_crypto?: boolean;
        /** The maximum time for a login, in seconds. */
        auth_timeout?: number;
        /** The maximum number of incorrect logins in one connection. */
        auth_retries?: number;
    };
    /** Remote login without encryption. */
    telnet?: Service<F>;
    /** The web interface, without encryption. */
    http?: Service<F>;
    /** The web interface with TLS. */
    https?: Service<F> & {
        /** One of `system.certificates`, with its private key. */
        certificate?: C;
    };
    /** The API of the platform, without encryption. */
    api?: Service<F>;
    /** The API of the platform, with TLS. */
    api_tls?: Service<F> & {
        /** One of `system.certificates`, with its private key. */
        certificate?: C;
    };
    /** The FTP service, without encryption. */
    ftp?: Service<F>;
    /** The management protocol of the platform, such as Winbox. With `interfaces`, the protocol also runs at layer 2 on those interfaces. */
    native_protocol?: Service<F> & {
        /** The ports and interfaces where the protocol also runs at layer 2. */
        interfaces?: readonly I[];
    };
    /** A password for the console. If you do not write it, the users of the device log in on the console. */
    console?: {
        /** The password of the console. */
        password: Secret;
    };
    /** The password for privileged mode, on platforms that have this mode. On EOS, Circuit enters this password after `enable` at each login. Thus `circuit apply` cannot change the password on EOS. Set the new password manually on the switch first. */
    privilege_password?: Secret;
};
