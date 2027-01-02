import type { IP, Named, Secret, Severity } from "./common";
import type { StaticRoute } from "./routing";
import type { TimeZone } from "./time-zones";

/** A software release channel, with the names from RouterOS. `long-term` has the smallest number of changes. `development` is the newest channel, with the smallest number of tests. */
export type ReleaseChannel = "long-term" | "stable" | "testing" | "development";

/** The severity of an alarm, from the highest to the lowest, as in ITU-T X.733. */
export type AlarmSeverity = "critical" | "major" | "minor" | "warning";

/** A user of the device. */
export type User = {
    /**
     * The permissions of the user:
     *
     * - `read-only` reads the configuration and the state of the device. It can also use ping and traceroute, which do not change the device.
     * - `operator` can also change the configuration and reboot the device.
     * - `admin` has all permissions.
     *
     * `read-only` and `operator` cannot read secrets, manage users, change their passwords, or capture traffic. `management` sets the services that reply.
     *
     * On FortiOS, VRP, and EOS, a role can give different permissions. For the differences, refer to the [platform reference](https://circuit.tako.id/reference/platforms#management-and-monitoring). On VRP, if you write a `read-only` or `operator` user, Circuit moves some commands to a different level for the full switch. On EOS, these two roles can show the configuration only with `show running-config sanitized`. At this time, these two EOS roles are not tested on a switch.
     */
    role: "admin" | "operator" | "read-only";
    /** The password for the login. */
    password: Secret;
    /** The person or the tool that uses the account. */
    description?: string;
    /**
     * The public keys that can log in through SSH. The password can also log in. Write each key as the one line that `ssh-keygen` writes in the `.pub` file, for example `ssh-ed25519 AAAAC3Nza... alice@laptop`. Do not write a private key.
     *
     * Circuit can also log in with one of these keys. It finds the private key in an SSH agent (of 1Password or of the system), or in `~/.ssh/`. If it does not find a private key, it uses the password.
     */
    ssh_keys?: readonly SshPublicKey[];
};

/** A TACACS+ server (RFC 8907). */
export type TacacsServer = {
    /** The address of the server. */
    address: IP;
    /** The key that the device and the server have. */
    secret_key: Secret;
    /**
     * The address of the device that sends the requests. On some platforms, more than one server must have the same source address:
     *
     * - FortiOS: all servers. The address is on an interface of the VDOM `root`.
     * - VRP: all TACACS+ servers.
     * - EOS: all servers in one VRF. It is the first IPv4 address, or the only IPv6 address, of an interface in that VRF.
     */
    source_address?: IP;
};

/** A RADIUS server (RFC 2865, RFC 2866). `F` is the VRFs of the device. */
export type RadiusServer<F extends string = string> = TacacsServer & {
    /** The VRF that the device uses to connect to the server, from `routing.vrfs`. The default is the main routing table. */
    vrf?: F;
    /** The UDP port for logins. The default is 1812. On FortiOS, all servers must have the same port. */
    auth_port?: number;
    /** The UDP port for accounting. The default is 1813. */
    acct_port?: number;
};

/**
 * The logins that TACACS+ or RADIUS servers authenticate. Write `tacacs` or `radius`, with one server or more.
 *
 * The device first authenticates the names in `system.users`. For all other names, it sends a request to the servers in sequence. If a server does not reply, the device tries the next server. The same servers get the accounting.
 */
export type Aaa<F extends string = string> = {
    /** The TACACS+ servers. Do not write them together with `radius`. */
    tacacs?: readonly TacacsServer[];
    /** The RADIUS servers. Do not write them together with `tacacs`. */
    radius?: readonly RadiusServer<F>[];
    /** The role of all users that a server accepts. On VRP, if the server sends a level, that level replaces the role. */
    remote_role: User["role"];
    /** The events that the device reports to the servers. `login` is each login and logout, and `command` is each command of a user. The default is no events. */
    accounting_events?: readonly ("login" | "command")[];
};

/** The line of an OpenSSH public key: its type, the key, and an optional comment. */
export type SshPublicKey = `${
    | "ssh-ed25519"
    | "ssh-rsa"
    | "ecdsa-sha2-nistp256"
    | "ecdsa-sha2-nistp384"
    | "ecdsa-sha2-nistp521"
    | "sk-ssh-ed25519@openssh.com"
    | "sk-ecdsa-sha2-nistp256@openssh.com"} ${string}`;

/** A certificate that the device sends or trusts. */
export type Certificate = {
    /** The certificate, as a PEM file (`.pem` or `.crt`). The path starts at the project root. The certificate is public, thus keep it in the repository. */
    certificate_file: string;
    /** The private key of the certificate. For a PEM file, use `secretFile`. For the PEM in base64 on one line, use `secret`. If the device only trusts the certificate, such as the certificate of a CA, do not write a private key. */
    private_key?: Secret;
    /** The HTTP address where this CA publishes its certificate revocation list (RFC 5280 §5). The device downloads the list, and downloads it again after some time. It rejects a certificate that the CA revoked, such as the certificate of an IPsec peer. Use this field only for the certificate of a CA, without a private key. If you do not write it, the device does not use a list. */
    crl_url?: `http://${string}`;
};

/**
 * The virtual domains (VDOMs) of FortiOS. They keep the traffic of the device apart from the traffic that it routes. By default, all settings are in `root`.
 *
 * Enable multi-VDOM mode manually, not with a plan. This change moves the full configuration into `root`, and ends all sessions.
 */
export type Vdoms<I extends string> = {
    /** A VDOM for the traffic that the device sends. FortiGuard, NTP, DNS, and logs use the routes of this VDOM. Thus they do not use the default route of the routed traffic. All settings that are not here stay in `root`. */
    management: {
        /** The name of the VDOM, for example `mgmt`. It cannot be `root`. */
        name: string;
        /** The ports and interfaces in this VDOM. The member ports of a LAG go with the LAG. Firewall, NAT, marking, and policy routing rules go in `root`. Thus a rule cannot use these interfaces. */
        interfaces: readonly I[];
        /** The static routes of this VDOM, for example its default route. */
        static_routes?: readonly StaticRoute<I, never, never>[];
    };
};

/** A limit in packets for each second. */
export type PacketRate = {
    /** The number of packets for each second. */
    pps: number;
};

/** The limits for traffic to the CPU, by type of packet. */
export type CpuProtection = {
    /** TCP packets with the SYN flag, which open connections. */
    tcp_syn?: PacketRate;
    /** TCP packets. */
    tcp?: PacketRate;
    /** UDP packets. */
    udp?: PacketRate;
    /** ICMP packets. */
    icmp?: PacketRate;
    /** SCTP packets. */
    sctp?: PacketRate;
    /** IPsec ESP packets. */
    esp?: PacketRate;
    /** Fragments of IP packets. */
    fragments?: PacketRate;
    /** IP packets of all other protocols. */
    other_ip?: PacketRate;
    /** ARP frames. */
    arp?: PacketRate;
    /** Frames of all other ethertypes. */
    other_l2?: PacketRate;
};

/** The license of a vendor for the transceivers of other vendors. The vendor gives the two values to your company. */
export type TransceiverLicense = {
    /** The name of your company, as the vendor wrote it in the license. It is one word. */
    licensee: Secret;
    /** The key of the license. Each company has its own key. */
    key: Secret;
};

/**
 * The settings for the full device.
 *
 * - `U` is the user names of the device.
 * - `C` is the certificate names of the device.
 * - `I` is the ports and interfaces of the device.
 * - `F` is the VRFs of the device.
 */
export type System<U extends string, C extends string, I extends string, F extends string = string> = {
    /** The IANA time zone, for example `Asia/Jakarta`. The editor shows all the names. The default is UTC. */
    timezone?: TimeZone;
    /** The text that a user sees at login. */
    banner?: string;
    /** The release channel for the updates of the device. The default is `stable`. At this time, only RouterOS has this field. */
    release_channel?: ReleaseChannel;
    /** The settings of the IP stack of the device. */
    ip_stack?: {
        /** Send ICMP redirects. The default is off. */
        icmp_redirects?: boolean;
        /** Reply to a TCP SYN flood with SYN cookies. The default is off. */
        syn_cookies?: boolean;
    };
    /** The alarms with a severity that is not the default of the platform. Each key is the name of the alarm on the platform, for example `hwOpticalUnAuthorized` on VRP. */
    alarms?: Record<
        string,
        {
            /** The severity of the alarm. */
            severity: AlarmSeverity;
        }
    >;
    /** The DNS resolvers that the device uses. To reply to the DNS queries of other hosts, use `services.dns_server`. */
    dns?: {
        /** The resolvers, in sequence of preference. */
        servers: readonly IP[];
        /** The VRF that the device uses to connect to the resolvers, from `routing.vrfs`. The default is the main routing table. */
        vrf?: F;
    };
    /** The time sources of the device. To reply to the time queries of other hosts, use `services.ntp_server`. */
    ntp?: {
        /** The time sources, in sequence of preference. Each is a name, or an address with or without its length. */
        servers: readonly string[];
        /** The VRF that the device uses to connect to the time sources, from `routing.vrfs`. The default is the main routing table. */
        vrf?: F;
    };
    /** The log messages that the device keeps. To send them to collectors, use `monitoring.syslog`. */
    logging?: {
        /** The logs in the storage of the device. They contain the messages of `level` and of higher severities. */
        local?: {
            /** The lowest severity that the device keeps. */
            level: Severity;
            /** The number of previous log files that the device keeps. */
            files?: number;
            /** The maximum number of lines in each file. After that, the device starts a new file. */
            lines_per_file?: number;
        };
    };
    /** Forward traffic in hardware, if the platform can do it. An interface can have a different setting. */
    hardware_offload?: boolean;
    /**
     * Limits on the packets from the ports to the CPU of the device, by type of packet. Thus a flood cannot fill the CPU. The device discards the packets above a limit before the CPU. Traffic that the hardware forwards does not count.
     *
     * If you do not write a type, that type keeps the limit of the device. The default is the default protection of the device. At this time, only FortiOS has this field. EOS has it only for `arp`.
     */
    cpu_protection?: CpuProtection;
    /**
     * The license that lets the device use transceivers that its vendor does not support, such as the optics of a different vendor: `{ licensee: secret("ARISTA_TRANSCEIVER_LICENSEE"), key: secret("ARISTA_TRANSCEIVER_KEY") }`. To get the license, speak to the account team of the vendor.
     *
     * Without this field, an Arista switch disables these transceivers, and their links go down. If a person set the key on the switch manually, an apply removes it. At this time, only EOS has this field.
     */
    unsupported_transceivers?: TransceiverLicense;
    /** The users, by user name. Circuit removes all users that are not here. */
    users?: Named<U, User>;
    /** The logins that TACACS+ or RADIUS servers authenticate, for names that are not in `users`. */
    aaa?: Aaa<F>;
    /** The certificates that the device sends or trusts, by name. `management.https` and `management.api_tls` refer to them by name. */
    certificates?: Named<C, Certificate>;
    /** The virtual domains, only on FortiOS. Use them to keep a management VDOM apart from the routed traffic. */
    vdoms?: Vdoms<I>;
};
