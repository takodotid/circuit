import { createHash } from "node:crypto";
import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import type { Device } from "../../model";
import { RouterOsQueues } from "./queues";

export type Command = {
    menu: string;
    verb: "add" | "set";
    selector: string;
    flags: string[];
    attrs: Record<string, string>;
};

export type Parsed = {
    commands: Command[];
    generated: Set<string>;
    ports: string[];
};

type Reader = {
    run(command: string, timeout?: number): Promise<string>;
    download?(path: string): Promise<Buffer>;
};

export class RouterOsExport {
    private static readonly READ_TIMEOUT_MS = 300_000;

    static readonly END = "# circuit: end of export";

    static readonly READ = `/export; :put "${RouterOsExport.END}"`;

    private static readonly FILE = "circuit-read";

    private static readonly NO_FILE_RIGHTS = /not enough permissions|Unable to start subsystem: sftp/;

    private static readonly QUOTE_CHARS = 200;

    private static readonly ISIS_METRICS = ["ptp.l1.metric", "ptp.l2.metric", "bcast.l1.metric", "bcast.l2.metric"];

    private static readonly PPP_PROFILE_UNSET = [
        "bridge",
        "bridge-horizon",
        "bridge-path-cost",
        "bridge-port-priority",
        "bridge-port-trusted",
        "bridge-port-vid",
        "dhcpv6-lease-time",
        "dhcpv6-use-radius",
        "dns-server",
        "idle-timeout",
        "incoming-filter",
        "insert-queue-before",
        "interface-list",
        "local-address",
        "outgoing-filter",
        "parent-queue",
        "queue-type",
        "rate-limit",
        "remote-address",
        "remote-ipv6-prefix-reuse",
        "session-timeout",
        "wins-server",
    ];

    private static readonly DHCPV6_CLIENT_UNSET = ["custom-iana-id", "custom-iapd-id", "pool-prefix-length"];

    private static readonly PPP_PROFILE_POOLS = ["dhcpv6-pd-pool", "remote-ipv6-prefix-pool"];

    private static readonly INTERFACE_ID_BITS = 64n;

    /** RouterOS does not export a property that has its default value. */
    private static readonly DEFAULTS: Record<string, Record<string, string>> = {
        "*": { disabled: "no", comment: "", instance: "default", "routing-table": "main", vrf: "main" },
        "/interface bridge": {
            "protocol-mode": "rstp",
            priority: "0x8000",
            "vlan-filtering": "no",
            pvid: "1",
            "dhcp-snooping": "no",
            "ra-guard": "no",
            "ether-type": "0x8100",
        },
        "/interface bridge port": {
            pvid: "1",
            "frame-types": "admit-all",
            edge: "auto",
            "path-cost": "10",
            priority: "0x80",
            "bpdu-guard": "no",
            "restricted-role": "no",
            trusted: "no",
            "trusted-ra": "no",
            horizon: "none",
            "tag-stacking": "no",
            hw: "yes",
        },
        "/interface bridge vlan": { untagged: "" },
        "/interface bonding": { mode: "balance-rr", "transmit-hash-policy": "layer-2", mtu: "1500" },
        "/interface vpls": { disabled: "yes", "pw-l2mtu": "1500", "pw-control-word": "default", "pw-type": "raw-ethernet" },
        "/interface ethernet": { mtu: "1500", "auto-negotiation": "yes", "disable-running-check": "no", "fec-mode": "auto" },
        "/interface ethernet switch port": {
            "storm-rate": "100",
            "limit-broadcasts": "yes",
            "limit-unknown-multicasts": "no",
            "limit-unknown-unicasts": "no",
        },
        "/interface vlan": { "l3-hw-offloading": "yes", mtu: "1500", "use-service-tag": "no" },
        "/interface macvlan": { mode: "bridge", mtu: "1500" },
        "/interface vrrp": { priority: "100", "preemption-mode": "yes", interval: "1s", version: "3", "v3-protocol": "ipv4" },
        "/interface vxlan": { port: "4789", learning: "yes", "bridge-pvid": "1" },
        "/interface wireguard": { mtu: "1420" },
        "/interface wireguard peers": {
            "client-allowed-address": "",
            "client-endpoint": "",
            "endpoint-address": "",
            "endpoint-port": "0",
            "persistent-keepalive": "0s",
        },
        "/ipv6 address": { advertise: "yes" },
        "/ipv6 nd": {
            "advertise-dns": "no",
            "advertise-mac-address": "yes",
            dns: "",
            "hop-limit": "unspecified",
            "managed-address-configuration": "no",
            mtu: "unspecified",
            "other-configuration": "no",
            "ra-delay": "3s",
            "ra-interval": "3m20s-10m",
            "ra-lifetime": "30m",
            "ra-preference": "medium",
            "reachable-time": "unspecified",
            "retransmit-interval": "unspecified",
        },
        "/ipv6 nd prefix": {
            "6to4-interface": "none",
            autonomous: "yes",
            "dhcp6-pd-preferred": "no",
            "on-link": "yes",
            "preferred-lifetime": "1w",
            "valid-lifetime": "4w2d",
        },
        "/ip route": { distance: "1", "pref-src": "" },
        "/ipv6 route": { distance: "1" },
        "/routing bgp instance": { "cluster-id": "" },
        "/routing ospf instance": { version: "2", "mpls-te-address": "", "mpls-te-area": "" },
        "/routing ospf area": { "area-id": "0.0.0.0", type: "default", "default-cost": "" },
        "/routing ospf area range": { advertise: "yes", cost: "" },
        "/routing ospf interface-template": {
            "hello-interval": "10s",
            "dead-interval": "40s",
            auth: "",
            "auth-id": "",
            priority: "128",
            type: "broadcast",
        },
        "/routing ospf static-neighbor": { "poll-interval": "2m", "instance-id": "0" },
        "/routing isis interface-template": Object.fromEntries(RouterOsExport.ISIS_METRICS.map((property) => [property, ""])),
        "/routing bgp connection": {
            "use-bfd": "no",
            "local.ttl": "255",
            "remote.ttl": "1",
            "output.default-originate": "never",
            connect: "yes",
            listen: "yes",
            "hold-time": "",
            "keepalive-time": "",
            "output.network": "",
            multihop: "",
            afi: "",
            "local.address": "",
            "input.limit-process-routes-ipv4": "",
            "input.limit-process-routes-ipv6": "",
        },
        "/routing bgp evpn": { rd: "", "export.route-targets": "", "import.route-targets": "" },
        "/routing bgp vpn": {
            "export.redistribute": "",
            "export.route-targets": "",
            "import.route-targets": "",
            "export.filter-chain": "",
            "import.filter-chain": "",
        },
        "/routing bfd configuration": { "min-rx": "200ms", "min-tx": "200ms", multiplier: "5" },
        "/mpls ldp": { "preferred-afi": "" },
        "/mpls traffic-eng path": {
            hops: "",
            "use-cspf": "no",
            "affinity-exclude": "",
            "affinity-include-all": "",
            "affinity-include-any": "",
            "setup-priority": "",
            "holding-priority": "",
            "record-route": "",
        },
        "/mpls traffic-eng tunnel": { bandwidth: "", "secondary-paths": "", "secondary-standby": "no" },
        "/mpls traffic-eng interface": { "resource-class": "" },
        "/ip dhcp-server": { "lease-time": "30m", relay: "0.0.0.0", "use-radius": "no" },
        "/ip dhcp-relay": { "add-relay-info": "no", disabled: "yes", "relay-info-remote-id": "" },
        "/ip dhcp-server config": { accounting: "yes", "interim-update": "0s", "radius-password": "empty", "store-leases-disk": "5m" },
        "/interface pppoe-server server": {
            disabled: "yes",
            "accept-untagged": "yes",
            authentication: "pap,chap,mschap1,mschap2",
            "default-profile": "default",
            "keepalive-timeout": "10",
            "max-mru": "auto",
            "max-mtu": "auto",
            "max-sessions": "unlimited",
            mrru: "disabled",
            "one-session-per-host": "no",
            "pado-delay": "0",
            "pppoe-over-vlan-range": "",
            "service-name": "",
        },
        "/ppp profile": {
            "address-list": "",
            "bridge-learning": "default",
            "change-tcp-mss": "default",
            "on-down": "",
            "on-up": "",
            "only-one": "default",
            "use-compression": "default",
            "use-encryption": "default",
            "use-ipv6": "yes",
            "use-mpls": "default",
            "use-upnp": "default",
            ...Object.fromEntries(
                [...RouterOsExport.PPP_PROFILE_UNSET, ...RouterOsExport.PPP_PROFILE_POOLS].map((property) => [property, ""])
            ),
        },
        "/ppp aaa": {
            accounting: "yes",
            "enable-ipv6-accounting": "no",
            "interim-update": "0s",
            "use-circuit-id-in-nas-port-id": "no",
            "use-radius": "no",
        },
        "/radius incoming": { accept: "no", port: "3799" },
        "/ipv6 settings": {
            "accept-redirects": "yes-if-forwarding-disabled",
            "accept-router-advertisements": "yes-if-forwarding-disabled",
            "accept-router-advertisements-on": "all",
            "allow-fast-path": "yes",
            "disable-ipv6": "no",
            "disable-link-local-address": "no",
            forward: "yes",
            "multipath-hash-policy": "l3",
            "stale-neighbor-detect-interval": "30",
            "stale-neighbor-timeout": "60",
        },
        "/queue simple": {
            "bucket-size": "0.1/0.1",
            "burst-limit": "0/0",
            "burst-threshold": "0/0",
            "burst-time": "0s/0s",
            "limit-at": "0/0",
            "max-limit": "0/0",
            "packet-marks": "",
            parent: "none",
            priority: "8/8",
            queue: "default-small/default-small",
        },
        "/queue tree": {
            "bucket-size": "0.1",
            "burst-limit": "0",
            "burst-threshold": "0",
            "burst-time": "0s",
            "limit-at": "0",
            "max-limit": "0",
            "packet-mark": "",
            priority: "8",
            queue: "default-small",
        },
        "/queue type": {
            "pcq-burst-rate": "0",
            "pcq-burst-threshold": "0",
            "pcq-burst-time": "10s",
            "pcq-dst-address-mask": "32",
            "pcq-dst-address6-mask": "128",
            "pcq-limit": "50KiB",
            "pcq-src-address-mask": "32",
            "pcq-src-address6-mask": "128",
            "pcq-total-limit": "2000KiB",
            "pfifo-limit": "50",
            "red-avg-packet": "1000",
            "red-burst": "20",
            "red-limit": "60",
            "red-max-threshold": "50",
            "red-min-threshold": "10",
        },
        "/ipv6 dhcp-server": {
            "address-pool": "static-only",
            "prefix-pool": "static-only",
            "lease-time": "3d",
            "dhcp-option": "",
            "use-radius": "no",
        },
        "/ipv6 dhcp-client": {
            "accept-prefix-without-address": "yes",
            "add-default-route": "no",
            "allow-reconfigure": "no",
            "check-gateway": "none",
            "default-route-distance": "1",
            "default-route-tables": "default",
            "dhcp-options": "",
            disabled: "no",
            "prefix-address-lists": "",
            "prefix-hint": "::/0",
            "use-peer-dns": "yes",
            "validate-server-duid": "yes",
            ...Object.fromEntries(RouterOsExport.DHCPV6_CLIENT_UNSET.map((property) => [property, ""])),
        },
        "/interface pppoe-client": {
            "ac-name": "",
            "add-default-route": "no",
            "default-route-distance": "1",
            allow: "pap,chap,mschap1,mschap2",
            "dial-on-demand": "no",
            disabled: "yes",
            "keepalive-timeout": "10",
            "max-mru": "auto",
            "max-mtu": "auto",
            mrru: "disabled",
            profile: "default",
            "service-name": "",
            "use-peer-dns": "no",
        },
        "/ip dhcp-client": {
            "add-default-route": "yes",
            "default-route-distance": "1",
            "default-route-tables": "default",
            "use-peer-dns": "yes",
            "use-peer-ntp": "yes",
            "check-gateway": "none",
            "allow-reconfigure": "no",
            "use-broadcast": "both",
            "dhcp-options": "hostname,clientid",
            script: "",
        },
        "/ip dns": { servers: "", "allow-remote-requests": "no" },
        "/ip service": { address: "", certificate: "none" },
        "/ip upnp": { enabled: "no" },
        "/ip ssh": { "strong-crypto": "no", "password-authentication": "yes-if-no-key" },
        "/ip traffic-flow target": { port: "2055", version: "9" },
        "/ip traffic-flow": {
            enabled: "no",
            interfaces: "all",
            "packet-sampling": "no",
            "active-flow-timeout": "30m",
            "inactive-flow-timeout": "15s",
        },
        "/tool netwatch": { type: "simple", interval: "10s", "src-address": "" },
        "/tool mac-server": { "allowed-interface-list": "all" },
        "/tool mac-server mac-winbox": { "allowed-interface-list": "all" },
        "/tool mac-server ping": { enabled: "yes" },
        "/tool bandwidth-server": { enabled: "yes", authenticate: "yes" },
        "/tool sniffer": { "filter-direction": "any", "filter-interface": "", "memory-limit": "100KiB" },
        "/disk settings": { "auto-media-interface": "none", "auto-media-sharing": "no", "auto-smb-sharing": "no" },
        "/ip neighbor discovery-settings": { "discover-interface-list": "!dynamic", protocol: "cdp,lldp,mndp" },
        "/radius": { "authentication-port": "1812", "accounting-port": "1813", "src-address": "0.0.0.0" },
        "/user aaa": { "use-radius": "no", accounting: "yes", "default-group": "read", "exclude-groups": "", "interim-update": "0s" },
        "/user group": { skin: "default" },
        "/snmp": {
            enabled: "no",
            contact: "",
            location: "",
            "trap-community": "public",
            "trap-generators": "temp-exception",
            "trap-interfaces": "",
            "trap-target": "",
            "trap-version": "1",
        },
        "/snmp community": {
            addresses: "::/0",
            name: "public",
            security: "none",
            "authentication-protocol": "MD5",
            "encryption-protocol": "DES",
            "read-access": "yes",
            "write-access": "no",
        },
        "/ip settings": { "rp-filter": "no", "send-redirects": "yes", "tcp-syncookies": "no" },
        "/system clock": { "time-zone-autodetect": "yes", "time-zone-name": "manual" },
        "/system note": { note: "", "show-at-login": "yes" },
        "/system ntp client": { enabled: "no" },
        "/system ntp server": { enabled: "no" },
        "/system logging action": {
            "disk-file-count": "2",
            "disk-lines-per-file": "1000",
            "disk-file-name": "log",
            "memory-lines": "1000",
        },
        "/system package update": { channel: "stable" },
        "/system keymat-provider": {
            disabled: "yes",
            "hkdf-hash": "sha256",
            "key-size": "0",
            "qkd-address": "",
            "qkd-cache-size": "0",
            "qkd-certificate": "*0",
            "qkd-kme-id": "",
            "qkd-peer-sae-id": "",
            type: "qkd",
        },
        "/system routerboard settings": { "enter-setup-on": "any-key" },
        "/certificate settings": { "builtin-trust-store": "default", "crl-download": "no", "crl-store": "ram", "crl-use": "no" },
        "/ip ipsec profile": {
            "dpd-interval": "8s",
            "dpd-maximum-failures": "4",
            "hash-algorithm": "sha1",
            lifetime: "1d",
            "nat-traversal": "yes",
            ppk: "no",
            "prf-algorithm": "auto",
            "proposal-check": "obey",
        },
        "/ip ipsec proposal": { "auth-algorithms": "sha1", lifetime: "30m", "pfs-group": "modp1024" },
        "/ip ipsec peer": { "exchange-mode": "main", passive: "no", "send-initial-contact": "yes" },
        "/ip ipsec mode-config": {
            "address-prefix-length": "24",
            "split-dns": "",
            "split-include": "",
            "static-dns": "",
            "system-dns": "yes",
        },
        "/ip ipsec settings": { accounting: "yes", "ddos-cookie-threshold": "20", "interim-update": "0s", "xauth-use-radius": "no" },
        "/ip ipsec identity": { "auth-method": "pre-shared-key", "generate-policy": "no", "match-by": "remote-id", "remote-id": "auto" },
        "/ip ipsec policy": {
            action: "encrypt",
            "dst-port": "any",
            "ipsec-protocols": "esp",
            level: "require",
            protocol: "all",
            "src-port": "any",
            tunnel: "no",
        },
        "/interface ethernet switch": { "l3-hw-offloading": "no" },
        "/interface ethernet switch l3hw-settings": { autorestart: "no", "ipv6-hw": "no" },
    };

    private static readonly SERVICE_DISABLED: Record<string, string> = {
        ftp: "no",
        ssh: "no",
        telnet: "no",
        www: "no",
        "www-ssl": "yes",
        "reverse-proxy": "no",
        winbox: "no",
        api: "no",
        "api-ssl": "no",
    };

    private static readonly SELECTOR_DEFAULTS: Record<string, Record<string, Record<string, string>>> = {
        "/ipv6 nd": { "[ find default=yes ]": { "advertise-dns": "yes" } },
        "/ppp profile": { "*0": { "change-tcp-mss": "yes" }, "*FFFFFFFE": { "change-tcp-mss": "yes", "use-encryption": "yes" } },
        "/user group": {
            read: {
                policy: "local,telnet,ssh,reboot,read,test,winbox,password,web,sniff,sensitive,api,romon,rest-api,!ftp,!write,!policy",
            },
            write: {
                policy: "local,telnet,ssh,reboot,read,write,test,winbox,password,web,sniff,sensitive,api,romon,rest-api,!ftp,!policy",
            },
            full: { policy: "local,telnet,ssh,ftp,reboot,read,write,policy,test,winbox,password,web,sniff,sensitive,api,romon,rest-api" },
        },
    };

    private static readonly BUILT_IN: Record<string, string> = { "/system keymat-provider": "default" };

    private static readonly RENAMED: Record<string, Record<string, string>> = { "/ip service": { "available-from": "address" } };

    private static readonly HELPER_DISABLED: Record<string, string> = { irc: "yes", rtsp: "yes" };

    /** The first property stays on the device until the config has the second property. */
    static readonly CLEARED_WITH: Record<string, Record<string, string>> = {
        "/interface ethernet": { speed: "auto-negotiation" },
    };

    static readonly MADE_BY_DEVICE: Record<string, readonly string[]> = {
        "/interface eoip": ["mac-address"],
        "/interface vpls": ["mac-address"],
        "/interface vxlan": ["mac-address"],
    };

    static readonly UNSET: Record<string, readonly string[]> = {
        "/routing bgp instance": ["cluster-id"],
        "/routing bgp connection": [
            "hold-time",
            "keepalive-time",
            "output.network",
            "multihop",
            "afi",
            "local.address",
            "input.limit-process-routes-ipv4",
            "input.limit-process-routes-ipv6",
        ],
        "/routing bgp vpn": [
            "export.redistribute",
            "export.route-targets",
            "import.route-targets",
            "export.filter-chain",
            "import.filter-chain",
        ],
        "/routing ospf area": ["default-cost"],
        "/routing ospf instance": ["mpls-te-address", "mpls-te-area"],
        "/mpls ldp": ["preferred-afi"],
        "/mpls traffic-eng path": [
            "hops",
            "affinity-exclude",
            "affinity-include-all",
            "affinity-include-any",
            "setup-priority",
            "holding-priority",
            "record-route",
        ],
        "/mpls traffic-eng tunnel": ["bandwidth", "secondary-paths"],
        "/mpls traffic-eng interface": ["resource-class"],
        "/routing ospf area range": ["cost"],
        "/routing ospf interface-template": ["auth", "auth-id"],
        "/routing isis interface-template": RouterOsExport.ISIS_METRICS,
        "/ppp profile": RouterOsExport.PPP_PROFILE_UNSET,
        "/ipv6 dhcp-client": RouterOsExport.DHCPV6_CLIENT_UNSET,
        "/tool netwatch": ["src-address"],
    };

    static readonly SECRET_WITH: Record<string, Record<string, string>> = { "/routing ospf interface-template": { auth: "auth-key" } };

    static readonly SECRET_KEYS = new Set([
        "private-key",
        "password",
        "secret",
        "tcp-md5-key",
        "auth-key",
        "authentication-password",
        "encryption-password",
    ]);

    /** These properties identify one entry of a menu. */
    private static readonly IDENTITY: Record<string, string[]> = {
        "/interface list member": ["list", "interface"],
        "/ip firewall address-list": ["list", "address"],
        "/ipv6 firewall address-list": ["list", "address"],
        "/interface bridge port": ["interface"],
        "/interface bridge vlan": ["vlan-ids"],
        "/interface vlan": ["interface", "vlan-id"],
        "/interface vxlan vteps": ["interface", "remote-ip"],
        "/routing bgp connection": ["remote.address", "vrf"],
        "/routing rpki": ["address"],
        "/routing ospf area range": ["area", "prefix"],
        "/routing ospf interface-template": ["area", "interfaces"],
        "/routing ospf static-neighbor": ["area", "address"],
        "/routing ospf interface": ["area", "vlink-transit-area", "vlink-neighbor-id"],
        "/routing isis interface-template": ["instance", "interfaces"],
        "/routing bfd configuration": ["interfaces"],
        "/mpls interface": ["interface"],
        "/mpls ldp": ["vrf"],
        "/mpls ldp interface": ["interface"],
        "/mpls ldp neighbor": ["transport"],
        "/mpls traffic-eng interface": ["interface"],
        "/ip route": ["dst-address", "routing-table", "gateway"],
        "/ipv6 route": ["dst-address", "routing-table", "gateway"],
        "/ip address": ["address"],
        "/ipv6 address": ["address"],
        "/ip arp": ["address", "interface"],
        "/ip dhcp-server network": ["address"],
        "/ip dhcp-server lease": ["address"],
        "/ip traffic-flow target": ["dst-address", "port"],
        "/interface pppoe-server server": ["interface", "service-name"],
        "/system ntp client servers": ["address"],
        "/system logging": ["action", "topics"],
        "/user ssh-keys": ["user", "fingerprint"],
        "/ip upnp interfaces": ["interface"],
        "/ip dhcp-client": ["interface"],
        "/ipv6 dhcp-client": ["interface"],
        "/ipv6 nd": ["interface"],
        "/ipv6 nd prefix": ["prefix", "interface"],
        "/certificate crl": ["url"],
        "/ip ipsec identity": ["peer"],
        "/ip ipsec policy": ["src-address", "dst-address"],
    };

    static readonly ORDERED = new Set([
        "/routing filter rule",
        "/routing rule",
        "/ip firewall filter",
        "/ipv6 firewall filter",
        "/ip firewall nat",
        "/ipv6 firewall nat",
        "/ip firewall mangle",
        "/ipv6 firewall mangle",
        "/ip firewall raw",
        "/ipv6 firewall raw",
        "/interface bridge filter",
        "/interface bridge nat",
        "/interface ethernet switch rule",
        "/radius",
        "/mpls ldp accept-filter",
        "/mpls ldp advertise-filter",
    ]);

    static async read(reader: Reader, device: Device): Promise<string> {
        if (!reader.download) return reader.run("/export", RouterOsExport.READ_TIMEOUT_MS);

        const printed = await reader.run(RouterOsExport.READ, RouterOsExport.READ_TIMEOUT_MS);
        if (printed.endsWith(RouterOsExport.END)) return printed.slice(0, -RouterOsExport.END.length);

        try {
            return await RouterOsExport.readFile(reader, reader.download);
        } catch (error) {
            const reason = (error as Error).message;
            const role = RouterOsExport.NO_FILE_RIGHTS.test(reason)
                ? `. To write and get the file, the user must have the ftp and write policies. Set system.users.${device.connection.user}.role to "admin".`
                : "";
            throw new Error(
                `${device.name}: The export through SSH stopped before its end, because RouterOS sends a maximum of 2 MiB. Circuit then tried to read the export from a file, but got an error: ${reason}${role}`,
                { cause: error }
            );
        }
    }

    private static async readFile(reader: Reader, download: (path: string) => Promise<Buffer>): Promise<string> {
        const name = `${RouterOsExport.FILE}-${Date.now()}`;
        const file = `${name}.rsc`;

        try {
            const size = (await reader.run(`/export file=${name}; :put [/file get ${file} size]`, RouterOsExport.READ_TIMEOUT_MS)).trim();
            if (!/^\d+$/.test(size)) throw new Error(`The answer to /export file=${name} was ${size.slice(0, RouterOsExport.QUOTE_CHARS)}`);

            const content = await download(file);
            if (content.length !== Number(size)) throw new Error(`SFTP gave ${content.length} of the ${size} bytes of the file.`);
            return content.toString("utf8");
        } finally {
            await reader.run(`/file remove [find name="${file}"]`).catch(() => "");
        }
    }

    private static unwrap(text: string): string {
        return text.replace(/\r/g, "").replace(/\\\n\s*/g, "");
    }

    private static unquote(value: string): string {
        if (!value.startsWith('"')) return value;

        return value.slice(1, -1).replace(/\\(.)/g, (_, escaped: string) => (escaped === "_" ? " " : escaped));
    }

    private static words(line: string): string[] {
        const result: string[] = [];
        let current = "";
        let inQuotes = false;
        let bracketDepth = 0;

        for (let i = 0; i < line.length; i++) {
            const char = line[i]!;
            if (inQuotes) {
                current += char;
                if (char === "\\") current += line[++i] ?? "";
                else if (char === '"') inQuotes = false;
                continue;
            }

            if (char === '"') inQuotes = true;
            if (char === "[") bracketDepth++;
            if (char === "]") bracketDepth--;
            if (char === " " && bracketDepth === 0) {
                if (current) result.push(current);
                current = "";
                continue;
            }

            current += char;
        }

        if (current) result.push(current);
        return result;
    }

    private static parseLine(menu: string, line: string): Command {
        const [verb, ...rest] = RouterOsExport.words(line) as ["add" | "set", ...string[]];

        let selector = "";
        const first = rest[0];
        if (verb === "set" && first && (first.startsWith("[") || !first.includes("="))) {
            selector = rest.shift()!.replace(/\s+/g, " ");
        }

        const flags: string[] = [];
        const attrs: Record<string, string> = {};
        let group = "";

        for (const word of rest) {
            const equals = word.indexOf("=");
            if (equals === -1) {
                flags.push(word);
                continue;
            }

            let name = word.slice(0, equals);
            name = RouterOsExport.RENAMED[menu]?.[name] ?? name;
            if (name.startsWith(".")) name = group + name;
            else if (name.includes(".")) group = name.split(".")[0]!;
            attrs[name] = RouterOsExport.unquote(word.slice(equals + 1));
        }

        const { name: entry, ...properties } = attrs;
        if (verb === "add" && entry !== undefined && RouterOsExport.BUILT_IN[menu] === entry) {
            return { menu, verb: "set", selector: entry, flags, attrs: properties };
        }

        return { menu, verb, selector, flags, attrs };
    }

    static parse(text: string): Parsed {
        const commands: Command[] = [];
        const generated = new Set<string>();
        const ports: string[] = [];
        let menu = "";

        for (const raw of RouterOsExport.unwrap(text).split("\n")) {
            const line = raw.trim();
            if (line.startsWith("/")) {
                menu = line;
                continue;
            }

            const marker = /^# generated (\S+)$/.exec(line);
            if (marker) generated.add(marker[1]!);
            const port = /^# port (\S+)$/.exec(line);
            if (port) ports.push(port[1]!);
            if (menu && /^(add|set)( |$)/.test(line)) commands.push(RouterOsExport.parseLine(menu, line));
        }

        return { commands, generated, ports };
    }

    static defaultOf(command: Command, property: string): string | undefined {
        if (command.menu === "/ip service" && property === "disabled") return RouterOsExport.SERVICE_DISABLED[command.selector];

        if (command.menu === "/ip firewall service-port" && property === "disabled") {
            return RouterOsExport.HELPER_DISABLED[command.selector] ?? "no";
        }

        const ofSelector = RouterOsExport.SELECTOR_DEFAULTS[command.menu]?.[command.selector]?.[property];
        if (ofSelector !== undefined) return ofSelector;

        return RouterOsExport.DEFAULTS[command.menu]?.[property] ?? RouterOsExport.DEFAULTS["*"]![property];
    }

    static isSecretMarker(value: string): boolean {
        return value.startsWith("<secret:");
    }

    private static canonicalRule(rule: string): string {
        return rule
            .replace(/\s*([=&|;{}(),<>!]+)\s*/g, "$1")
            .replace(/\s+/g, " ")
            .trim();
    }

    private static normalValue(command: Command, property: string, raw: string): string {
        if (property === "rule") return RouterOsExport.canonicalRule(raw);
        if (property === "bandwidth" && command.menu.startsWith("/mpls traffic-eng")) return RouterOsExport.bandwidth(raw);
        if (["tagged", "untagged", "slaves", "exclude-groups"].includes(property)) return raw.split(",").sort().join(",");

        const route = command.menu === "/ip route" || command.menu === "/ipv6 route";
        if (route && property === "gateway") return RouterOsExport.gateway(raw);

        const isAddress = (/(^|-)address$/.test(property) && !property.endsWith("mac-address")) || property === "addresses";
        if (!isAddress) return raw;

        const onInterface = property === "address" && (command.menu === "/ip address" || command.menu === "/ipv6 address");
        if (onInterface && command.attrs["from-pool"]) return RouterOsExport.interfaceId(raw);
        return raw
            .split(",")
            .map((item) => RouterOsExport.address(item, onInterface))
            .join(",");
    }

    private static bandwidth(raw: string): string {
        const match = /^(\d+(?:\.\d+)?)([kMG]?)(?:bps)?$/.exec(raw);
        if (!match) return raw;
        const scale = match[2] ? Derive.RATE_UNITS[match[2] as keyof typeof Derive.RATE_UNITS] : 1;
        return RouterOsQueues.rate(Math.round(Number(match[1]) * scale));
    }

    private static address(raw: string, onInterface: boolean): string {
        const value = Address.canonical(raw);
        if (onInterface && !value.includes("/")) return `${value}/${value.includes(":") ? 64 : 32}`;
        if (onInterface) return value;
        if (/^[\d.]+\/32$/.test(value)) return value.slice(0, -3);
        if (value.includes(":") && !value.includes("/")) return `${value}/128`;

        return value;
    }

    private static interfaceId(raw: string): string {
        const [host = ""] = raw.split("/");
        const value = Address.toNumber(host);
        if (value === null || Address.family(host) !== "ipv6") return raw;
        return Address.fromNumber(value & ((1n << RouterOsExport.INTERFACE_ID_BITS) - 1n), "ipv6");
    }

    private static gateway(value: string): string {
        const at = value.search(/[%@]/);
        if (at === -1) return Address.canonical(value);

        return `${Address.canonical(value.slice(0, at))}${value.slice(at)}`;
    }

    static fingerprint(key: string): string {
        const blob = key.trim().split(/\s+/)[1] ?? "";
        return `SHA256:${createHash("sha256").update(Buffer.from(blob, "base64")).digest("base64")}`;
    }

    static normal(command: Command): Record<string, string> {
        const result: Record<string, string> = {};

        for (const [property, raw] of Object.entries(command.attrs)) {
            if (command.menu === "/user ssh-keys" && property === "key") {
                result.fingerprint = RouterOsExport.fingerprint(raw);
                continue;
            }

            if (RouterOsExport.SECRET_KEYS.has(property) || RouterOsExport.isSecretMarker(raw)) continue;

            const value = RouterOsExport.normalValue(command, property, raw);
            if (value === RouterOsExport.defaultOf(command, property)) continue;

            result[property] = value;
        }
        if (
            command.menu === "/ip address" &&
            result.network &&
            result.address &&
            Address.prefixOf(result.address).split("/")[0] === result.network
        )
            delete result.network;
        return result;
    }

    static identity(command: Command): Record<string, string> {
        if (command.menu === "/interface bridge" && command.attrs["vlan-filtering"] === "yes") return { "vlan-filtering": "yes" };

        const addresses = command.attrs.addresses;
        if (command.menu === "/routing bfd configuration" && addresses !== undefined) return { addresses };

        const pool = command.attrs["from-pool"];
        if (command.menu === "/ipv6 address" && pool) return { "from-pool": pool, interface: command.attrs.interface ?? "" };

        const normalized = RouterOsExport.normal(command);
        const properties = RouterOsExport.IDENTITY[command.menu] ?? ["name"];
        const result: Record<string, string> = {};

        for (const property of properties) {
            const value = normalized[property] ?? command.attrs[property] ?? RouterOsExport.defaultOf(command, property) ?? "";
            result[property] = value;
        }

        return result;
    }

    static selector(command: Command): Record<string, string> {
        const identity = RouterOsExport.identity(command);
        const destination = identity["dst-address"];
        if (command.menu === "/ip route" && destination && !destination.includes("/")) identity["dst-address"] = `${destination}/32`;
        if (command.menu === "/ip ipsec policy")
            for (const property of ["src-address", "dst-address"])
                if (identity[property] && !identity[property].includes("/")) identity[property] = `${identity[property]}/32`;
        return identity;
    }

    static canonical(command: Command): string {
        const properties = Object.entries(RouterOsExport.normal(command))
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([name, value]) => `${name}=${value}`);
        const flags = [...command.flags].sort();
        return [command.verb, command.selector, ...flags, ...properties].filter(Boolean).join(" ");
    }
}
