import type { IP, Named, Secret, Severity } from "./common";
import type { StaticRoute } from "./routing";
import type { TimeZone } from "./time-zones";

/** A software release channel, with RouterOS's names. `long-term` changes least. `development` is the newest and least tested. */
export type ReleaseChannel = "long-term" | "stable" | "testing" | "development";

/** How bad an alarm is, most severe first, as ITU-T X.733 ranks them. */
export type AlarmSeverity = "critical" | "major" | "minor" | "warning";

/** A login on the device. */
export type User = {
    /**
     * What the user may do. `read-only` reads the configuration and the device's state, and runs ping and traceroute, which change nothing. `operator` also changes the configuration and reboots the device. Neither sees secrets, manages users, changes its own password, or captures traffic. `admin` may do everything. `management` decides which services answer. On FortiOS, VRP, and EOS a role gives more or less, as the [platform reference](https://circuit.tako.id/reference/platforms#management-and-monitoring) says. On VRP, a `read-only` or `operator` user moves some commands to another level for the whole switch. On EOS, both see the configuration only as `show running-config sanitized`, and no user of either has logged in on a switch yet.
     */
    role: "admin" | "operator" | "read-only";
    /** The login password. */
    password: Secret;
    /** Who the account is for. */
    description?: string;
    /**
     * Public keys that can log in over SSH, as well as the password. Write each as the one line `ssh-keygen` writes in the `.pub` file, such as `ssh-ed25519 AAAAC3Nza... alice@laptop`. Never a private key. Circuit also logs in with one of these keys if it finds the private key in an SSH agent (1Password's or the system's) or in `~/.ssh/` on your computer. Otherwise it uses the password.
     */
    ssh_keys?: readonly SshPublicKey[];
};

/** A TACACS+ server (RFC 8907). */
export type TacacsServer = {
    address: IP;
    /** The key the device and the server share. */
    secret_key: Secret;
    /** The device's own address it sends from. On FortiOS, every server's is the same, on an interface of the VDOM `root`. On VRP, every TACACS+ server's is the same. On EOS, every server's in a VRF is the same: the first IPv4 address, or the only IPv6 address, of an interface there. */
    source_address?: IP;
};

/** A RADIUS server (RFC 2865, RFC 2866). `F` is the device's VRFs. */
export type RadiusServer<F extends string = string> = TacacsServer & {
    /** The VRF the device reaches the server through, from `routing.vrfs`. The main table when absent. */
    vrf?: F;
    /** The UDP port for logins. 1812 when absent. On FortiOS, every server's is the same. */
    auth_port?: number;
    /** The UDP port for accounting. 1813 when absent. */
    acct_port?: number;
};

/**
 * Logins checked with TACACS+ or RADIUS servers. A name in `system.users` logs in on the device first. Any other name is checked with the servers, in order: the next one is asked only when one does not answer. Accounting goes to the same servers.
 */
export type Aaa<F extends string = string> = {
    /** TACACS+ servers. Not with `radius`. */
    tacacs?: readonly TacacsServer[];
    /** RADIUS servers. Not with `tacacs`. */
    radius?: readonly RadiusServer<F>[];
    /** The role of every user a server accepts. On VRP, a level the server sends comes first. */
    remote_role: User["role"];
    /** What the device reports to the servers: each `login` and logout, and each `command` typed. Nothing when absent. */
    accounting_events?: readonly ("login" | "command")[];
};

/** An OpenSSH public key line: its type, the key, then an optional comment. */
export type SshPublicKey = `${
    | "ssh-ed25519"
    | "ssh-rsa"
    | "ecdsa-sha2-nistp256"
    | "ecdsa-sha2-nistp384"
    | "ecdsa-sha2-nistp521"
    | "sk-ssh-ed25519@openssh.com"
    | "sk-ecdsa-sha2-nistp256@openssh.com"} ${string}`;

/** A certificate the device presents or trusts. */
export type Certificate = {
    /** The certificate, as a PEM file (`.pem` or `.crt`), with the path from the project root. It is public, so keep it in the repository. */
    certificate_file: string;
    /** Its private key. Use `secretFile` for a PEM file, or `secret` for the PEM base64-encoded as one line. A certificate the device only trusts, such as a CA, has no private key. */
    private_key?: Secret;
    /**
     * Where this CA publishes its certificate revocation list (RFC 5280 §5), over HTTP. The device fetches the list, fetches it again as it ages, and refuses a certificate the CA has revoked, such as an IPsec peer's. A CA's certificate only, without a private key. No list is checked when absent.
     */
    crl_url?: `http://${string}`;
};

/**
 * Virtual domains (VDOMs), on FortiOS. They keep the device's own traffic apart from the traffic it routes. Everything is in `root` when absent.
 *
 * Turn on multi-VDOM mode by hand, not with a plan. It moves the whole configuration into `root` and ends every session.
 */
export type Vdoms<I extends string> = {
    /** A VDOM for the device's own traffic. FortiGuard, NTP, DNS, and logging leave from it, by its own routes, so they never follow the default route of the routed traffic. Everything not listed here stays in `root`. */
    management: {
        /** Its name, such as `mgmt`. Not `root`. */
        name: string;
        /** The device's ports and interfaces in this VDOM. A LAG's member ports go with the LAG. Firewall, NAT, marking, and policy routing rules go in `root`, so none names these. */
        interfaces: readonly I[];
        /** Its static routes, such as its own default route. */
        static_routes?: readonly StaticRoute<I, never, never>[];
    };
};

/** A limit in packets per second. */
export type PacketRate = {
    /** Packets per second. */
    pps: number;
};

/** What may reach the CPU, by kind of packet. */
export type CpuProtection = {
    /** TCP packets with SYN set, which open connections. */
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
    /** IP packets of any other protocol. */
    other_ip?: PacketRate;
    /** ARP frames. */
    arp?: PacketRate;
    /** Frames of any other ethertype. */
    other_l2?: PacketRate;
};

/** Device-wide settings: the box itself. `U` is the device's user names, `C` its certificate names, `I` its ports and interfaces, `F` its VRFs. */
export type System<U extends string, C extends string, I extends string, F extends string = string> = {
    /** The IANA time zone, for example `Asia/Jakarta`. The editor suggests every name. UTC when absent. */
    timezone?: TimeZone;
    /** Shown at login. */
    banner?: string;
    /** The release channel the device updates from. `stable` when absent. */
    release_channel?: ReleaseChannel;
    /** How the device's own IP stack behaves. */
    ip_stack?: {
        /** Send ICMP redirects. Off when absent. */
        icmp_redirects?: boolean;
        /** Answer a TCP SYN flood with SYN cookies. Off when absent. */
        syn_cookies?: boolean;
    };
    /** Alarms to raise at a different severity than the platform's default. Each key is the alarm's name as the platform spells it, such as `hwOpticalUnAuthorized` on VRP. */
    alarms?: Record<
        string,
        {
            /** The severity it is raised at. */
            severity: AlarmSeverity;
        }
    >;
    /** The DNS resolvers the device uses. To answer DNS queries from others, see `services.dns_server`. */
    dns?: {
        /** Resolvers, in order of preference. */
        servers: readonly IP[];
        /** The VRF the device reaches them through, from `routing.vrfs`. The main table when absent. */
        vrf?: F;
    };
    /** How the device keeps time. To answer time queries from others, see `services.ntp_server`. */
    ntp?: {
        /** Time sources, by address (alone or with its length) or name, in order of preference. */
        servers: readonly string[];
        /** The VRF the device reaches them through, from `routing.vrfs`. The main table when absent. */
        vrf?: F;
    };
    /** Log messages kept on the device itself. To send them to collectors, see `monitoring.syslog`. */
    logging?: {
        /** Logs kept on the device's own storage, from `level` up. */
        local?: {
            /** The least severe message kept. */
            level: Severity;
            /** How many rotated files to keep. */
            files?: number;
            /** Lines in each file before it rotates. */
            lines_per_file?: number;
        };
    };
    /** Forward in hardware where the platform can. An interface may override it. */
    hardware_offload?: boolean;
    /**
     * How many packets per second of each kind may reach the device's CPU from its ports, to keep a flood from filling it. What passes a limit is dropped before the CPU. Traffic the hardware forwards on its own is not counted. A kind left out keeps the device's own limit. The device's own protection when absent.
     */
    cpu_protection?: CpuProtection;
    /** Logins, keyed by user name. Circuit removes users not listed here. */
    users?: Named<U, User>;
    /** Logins checked with TACACS+ or RADIUS servers, for names not in `users`. */
    aaa?: Aaa<F>;
    /** Certificates the device presents or trusts, keyed by name. `management.https` and `management.api_tls` use one by name. */
    certificates?: Named<C, Certificate>;
    /** Virtual domains, on FortiOS only. Use them for a management VDOM apart from the routed traffic. */
    vdoms?: Vdoms<I>;
};
