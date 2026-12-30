import type { IP, Secret, Severity } from "./common";
import type { Service } from "./management";

/** One SNMPv3 user. */
export type SnmpUser = {
    /** The algorithm that authenticates messages. */
    auth: "sha1" | "sha256";
    /** The passphrase for authentication. */
    auth_password: Secret;
    /** The algorithm that encrypts messages. */
    privacy: "aes128" | "des";
    /** The passphrase for encryption. */
    privacy_password: Secret;
};

/** One receiver of SNMP traps (RFC 3416). It gets all traps that the platform sends. For version 2c, write `community`. For version 3, write `user`. Do not write the two fields together. */
export type SnmpTrapTarget = {
    /** The address of the receiver. */
    address: IP;
    /** The UDP port. The default is 162. */
    port?: number;
    /** The community in each trap, for version 2c. */
    community?: Secret;
    /** One of `users`, for version 3. The passphrases of this user authenticate and encrypt each trap. */
    user?: string;
};

/** One syslog collector. `C` is the certificate names of the device, and `F` is its VRFs. */
export type SyslogServer<C extends string = string, F extends string = string> = {
    /** The address of the collector. */
    address: IP;
    /** The VRF that the device uses to connect to the collector, from `routing.vrfs`. The default is the main routing table. */
    vrf?: F;
    /** The port. The default is 514. With `transport_security`, the default is 6514. */
    port?: number;
    /** The lowest severity that the device sends. */
    level: Severity;
    /** Send the messages through TLS (RFC 5425), not through UDP. */
    transport_security?: {
        /** The CA that signed the certificate of the collector. It is one of `system.certificates`, without its private key. */
        ca_certificate: C;
    };
};

/** The export of flow records or packet samples to collectors. */
export type FlowExport<I extends string> = {
    /** The format of the records. */
    protocol: "sflow" | "netflow-v9" | "ipfix";
    /** The collectors that get the records. */
    collectors: readonly {
        /** The address of the collector. */
        address: IP;
        /** The UDP port. The default is 6343 for sFlow and 4739 for IPFIX, which are the IANA ports. The default for NetFlow v9 is 2055, which is the usual port. */
        port?: number;
    }[];
    /** The sample rate. For example, `1000` is one packet in each 1000 packets. If you do not write it, and the platform can do this, the device exports all packets. */
    sampling?: number;
    /** The ports and interfaces to monitor. The default is all interfaces. */
    interfaces?: readonly I[];
    /** The time after which the device exports a flow that stays open (`activeTimeout` in RFC 6728). It is an integer in seconds, 1 or more. Use it only with NetFlow v9 and IPFIX. */
    active_timeout?: number;
    /** The time without a packet after which a flow ends (`idleTimeout` in RFC 6728). The device then exports the flow. It is an integer in seconds, 1 or more. Use it only with NetFlow v9 and IPFIX. */
    idle_timeout?: number;
};

/** An ICMP echo probe of the device. The device keeps the results. This is the ping test of RFC 4560. Vendors give it different names: Netwatch, RPM, NQA, or link monitor. The platform sets the number of echo requests in a test, and the condition for a target that does not reply. `F` is the VRFs of the device. */
export type Probe<F extends string = string> = {
    /** The address that gets the echo requests (`pingCtlTargetAddress` in RFC 4560). */
    target: IP;
    /** The time from one test to the next (`pingCtlFrequency` in RFC 4560). It is an integer in seconds, 1 or more. */
    interval: number;
    /** The address of the device that sends the requests (`pingCtlSourceAddress` in RFC 4560). If you do not write it, the platform selects an address. */
    source_address?: IP;
    /** The VRF that the device uses to connect to the target, from `routing.vrfs`. The default is the main routing table. */
    vrf?: F;
};

/** The data that the device sends to collectors, and the probes of the device. `I` is the ports and interfaces of the device, `C` is its certificates, and `F` is its VRFs. */
export type Monitoring<I extends string, C extends string = string, F extends string = string> = {
    /** The access for SNMP collectors. You must write `community`, `users`, or the two fields. */
    snmp?: Service<F> & {
        /** The read-only community for version 2c. If you do not write it, version 2c is off. */
        community?: Secret;
        /** The version 3 users, by name. */
        users?: Record<string, SnmpUser>;
        /** The person or the team to contact about the device. */
        contact?: string;
        /** The location of the device. */
        location?: string;
        /** The receivers of SNMP traps. */
        traps?: readonly SnmpTrapTarget[];
    };
    /** The syslog collectors that get the log messages. Each collector gets the messages of its `level` and of higher severities. */
    syslog?: readonly SyslogServer<C, F>[];
    /** The flow records or packet samples that the device sends to collectors. */
    flow_export?: FlowExport<I>;
    /** Read the temperature, the power, and the voltage of the optics. */
    transceivers?: boolean;
    /**
     * ICMP echo probes, by their names on the device. Circuit only configures the probes. The results do not cause an action. To read the results, use:
     *
     * - RouterOS: `/tool netwatch print`.
     * - Junos: `show services rpm probe-results`, or the DISMAN-PING-MIB of SNMP. The owner is `circuit`, and the test is the name of the probe.
     * - FortiOS: `diagnose sys link-monitor status`.
     * - VRP: `display nqa results test-instance circuit <name>`.
     * - EOS: `show monitor connectivity`.
     */
    probes?: Record<string, Probe<F>>;
};
