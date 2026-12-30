import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import { Secrets } from "../../core/secrets";
import type { Device, RadiusServer, User } from "../../model";
import { EosNames } from "./names";

type RoleRule = readonly ["permit" | "deny", "exec" | "config-all", string];

type ListedService = "ssh" | "telnet";

export class EosAccess {
    private static readonly BUILT_IN_USER = "admin";

    private static readonly ADMIN_PRIVILEGE = "privilege 15";

    private static readonly ROLES: Readonly<Record<User["role"], string>> = {
        admin: "network-admin",
        operator: "circuit-operator",
        "read-only": "circuit-read-only",
    };

    private static readonly USER_NAME = /^[A-Za-z0-9][A-Za-z0-9@#$%^&*_=+;<>,.~-]*$/;

    private static readonly KEYS_PER_USER = 2;

    private static readonly STEP = 10;

    private static readonly SOURCE_LISTS: Readonly<Record<ListedService, Readonly<Record<"ipv4" | "ipv6", string>>>> = {
        ssh: { ipv4: "circuit-ssh", ipv6: "circuit-ssh6" },
        telnet: { ipv4: "circuit-telnet", ipv6: "circuit-telnet6" },
    };

    private static readonly SSH_PORT = 22;
    private static readonly TELNET_PORT = 23;
    private static readonly HTTP_PORT = 80;
    private static readonly HTTPS_PORT = 443;
    private static readonly RADIUS_AUTH_PORT = 1812;
    private static readonly RADIUS_ACCT_PORT = 1813;

    private static readonly SSH_MACS = ["hmac-sha2-512", "hmac-sha2-256"];
    private static readonly SSH_KEY_EXCHANGES = [
        "curve25519-sha256@libssh.org",
        "ecdh-sha2-nistp521",
        "ecdh-sha2-nistp384",
        "ecdh-sha2-nistp256",
        "diffie-hellman-group-exchange-sha256",
    ];

    private static readonly FILTERS = "( *\\| *(include|exclude|begin|section|json|no-more|grep|count)( [^|]+)*)*";

    private static readonly READ_ONLY_RULES: readonly RoleRule[] = [
        ["permit", "exec", "^(enable|disable|exit|logout|quit)$"],
        ["permit", "exec", "^terminal [^|]+$"],
        ["permit", "exec", `^(ping|ping6|traceroute|traceroute6)( [^|]+)*${EosAccess.FILTERS}$`],
        ["permit", "exec", `^show running-config sanitized${EosAccess.FILTERS}$`],
        ["deny", "exec", "^show (running-config|startup-config|session-config|configuration|snmp community|tech-support|[a-z0-9]+:)"],
        ["permit", "exec", `^show [^|]+${EosAccess.FILTERS}$`],
    ];

    private static readonly OPERATOR_RULES: readonly RoleRule[] = [
        ...EosAccess.READ_ONLY_RULES,
        ["permit", "exec", "^configure( terminal| session [^ ]+)*( commit| abort)*$"],
        ["permit", "exec", "^reload( [^|]+)*$"],
        ["permit", "exec", "^(write|write memory|copy running-config startup-config)$"],
        ["deny", "config-all", "^(do|show)( |$)"],
        [
            "deny",
            "config-all",
            "^((no|default) )*(username|role|aaa|enable|tacacs-server|radius-server|ip tacacs|ip radius|ipv6 tacacs|ipv6 radius|daemon|event-handler|schedule|alias)( |$)",
        ],
        ["permit", "config-all", ".*"],
    ];

    static readonly RENDERED: readonly string[] = [
        ...["role", "password", "ssh_keys", "description"].map((key) => `system.users.*.${key}`),
        "system.aaa.remote_role",
        "system.aaa.accounting_events",
        ...["address", "secret_key", "source_address"].map((key) => `system.aaa.tacacs[].${key}`),
        ...["address", "secret_key", "source_address", "vrf", "auth_port", "acct_port"].map((key) => `system.aaa.radius[].${key}`),
        "management.allow",
        "management.interfaces",
        ...["allow", "port", "vrf", "auth_timeout", "auth_retries", "weak_crypto"].map((key) => `management.ssh.${key}`),
        ...["allow", "port", "vrf"].flatMap((key) => ["telnet", "api", "api_tls"].map((service) => `management.${service}.${key}`)),
        "management.api_tls.certificate",
        "management.http",
        "management.https",
        "management.ftp",
        "management.native_protocol",
        "management.console",
        "management.privilege_password",
    ];

    static lines(device: Device): string[] {
        return [
            ...EosAccess.roles(device),
            ...EosAccess.users(device),
            ...EosAccess.privilegePassword(device),
            ...EosAccess.logins(device),
            ...EosAccess.ssh(device),
            ...EosAccess.telnet(device),
            ...EosAccess.api(device),
        ];
    }

    static refused(device: Device): string[] {
        return [...EosAccess.refusedUsers(device), ...EosAccess.refusedLogins(device), ...EosAccess.refusedServices(device)];
    }

    private static block(header: string, body: readonly string[]): string[] {
        return [header, ...body.map((text) => `${EosNames.INDENT}${text}`)];
    }

    private static customRoles(device: Device): User["role"][] {
        const taken = new Set<User["role"]>();
        for (const user of Object.values(device.system?.users ?? {})) if (user) taken.add(user.role);

        const aaa = device.system?.aaa;
        if (aaa && (aaa.tacacs ?? aaa.radius)) taken.add(aaa.remote_role);

        return (["read-only", "operator"] as const).filter((role) => taken.has(role));
    }

    private static roles(device: Device): string[] {
        return EosAccess.customRoles(device).flatMap((role) => {
            const rules = role === "operator" ? EosAccess.OPERATOR_RULES : EosAccess.READ_ONLY_RULES;
            return EosAccess.block(
                `role ${EosAccess.ROLES[role]}`,
                rules.map(([filter, mode, command], index) => `${(index + 1) * EosAccess.STEP} ${filter} mode ${mode} command ${command}`)
            );
        });
    }

    private static users(device: Device): string[] {
        const users = Object.entries(device.system?.users ?? {}).flatMap(([name, user]) => (user ? [[name, user] as const] : []));
        const lines = users.flatMap(([name, user]) => {
            const privilege = user.role === "admin" ? `${EosAccess.ADMIN_PRIVILEGE} ` : "";
            const keys = (user.ssh_keys ?? []).map((key, index) => `username ${name} ssh-key ${index ? "secondary " : ""}${key}`);
            return [
                `username ${name} ${privilege}role ${EosAccess.ROLES[user.role]} secret sha512 ${Secrets.marker(user.password)}`,
                ...keys,
            ];
        });

        if (!users.some(([name]) => name === EosAccess.BUILT_IN_USER)) lines.push(`no username ${EosAccess.BUILT_IN_USER}`);
        return lines;
    }

    private static privilegePassword(device: Device): string[] {
        const password = device.management?.privilege_password;
        return password ? [`enable password sha512 ${Secrets.marker(password)}`] : [];
    }

    private static logins(device: Device): string[] {
        const aaa = device.system?.aaa;
        const servers: readonly RadiusServer[] | undefined = aaa?.tacacs ?? aaa?.radius;
        const lines: string[] = [];

        if (aaa && servers) {
            const group = aaa.tacacs ? "tacacs+" : "radius";
            lines.push(...EosAccess.serverLines(device, servers, aaa.tacacs !== undefined));
            lines.push(`aaa authentication login default local group ${group}`);
            lines.push(`aaa authorization policy local default-role ${EosAccess.ROLES[aaa.remote_role]}`);

            const events = aaa.accounting_events ?? [];
            if (events.includes("login")) lines.push(`aaa accounting exec default start-stop group ${group}`);
            if (events.includes("command")) lines.push(`aaa accounting commands all default start-stop group ${group}`);
        }

        if (EosAccess.customRoles(device).length)
            lines.push("aaa authorization commands all default local", "aaa authorization serial-console");
        return lines;
    }

    private static serverLines(device: Device, servers: readonly RadiusServer[], tacacs: boolean): string[] {
        const lines = servers.map((server) => {
            const key = `key 0 ${Secrets.marker(server.secret_key)}`;
            if (tacacs) return `tacacs-server host ${Address.canonical(server.address)} ${key}`;

            const vrf = server.vrf ? ` vrf ${server.vrf}` : "";
            const auth =
                server.auth_port === undefined || server.auth_port === EosAccess.RADIUS_AUTH_PORT ? "" : ` auth-port ${server.auth_port}`;
            const acct =
                server.acct_port === undefined || server.acct_port === EosAccess.RADIUS_ACCT_PORT ? "" : ` acct-port ${server.acct_port}`;
            return `radius-server host ${Address.canonical(server.address)}${vrf}${auth}${acct} ${key}`;
        });

        for (const vrf of new Set(servers.map((server) => server.vrf))) {
            const source = servers.find((server) => server.vrf === vrf && server.source_address)?.source_address;
            const holder = source && EosAccess.sourceInterface(device, source, vrf);
            if (!holder) continue;

            const protocol = tacacs ? "tacacs" : "radius";
            lines.push(`ip ${protocol}${vrf ? ` vrf ${vrf}` : ""} source-interface ${holder}`);
        }

        return lines;
    }

    private static sourceInterface(device: Device, address: string, vrf: string | undefined): string | undefined {
        const wanted = Address.canonical(address);
        const family = Address.family(wanted);

        const holder = Derive.holders(device).find(({ settings }) => {
            if (settings.vrf !== vrf) return false;

            const own = (settings.addresses ?? [])
                .flatMap((entry) => (typeof entry === "string" ? [Address.canonical(Address.host(entry))] : []))
                .filter((candidate) => Address.family(candidate) === family);
            return family === "ipv4" ? own[0] === wanted : own.length === 1 && own[0] === wanted;
        });

        return holder && EosNames.of(device, holder.name);
    }

    private static sources(device: Device, own: readonly string[] | undefined): readonly string[] | undefined {
        if (own) return own;

        const shared = device.management?.allow;
        if (shared === undefined) return undefined;
        return typeof shared === "string" ? Derive.addressSet(device, shared) : shared;
    }

    private static source(prefix: string): string {
        const { addr, len, family } = Address.split(Address.withLength(prefix));
        return len === Address.bits(family) ? `host ${Address.canonical(addr)}` : Address.prefixOf(`${addr}/${len}`);
    }

    private static sourceLists(
        service: ListedService,
        sources: readonly string[],
        vrf: string | undefined
    ): { lists: string[]; binds: string[] } {
        const names = EosAccess.SOURCE_LISTS[service];
        const lists = (["ipv4", "ipv6"] as const).flatMap((family) => {
            const own = sources.filter((prefix) => Address.family(prefix) === family);
            const entries = own.map((prefix, index) => `${(index + 1) * EosAccess.STEP} permit ${EosAccess.source(prefix)}`);
            return EosAccess.block(`${family === "ipv4" ? "ip" : "ipv6"} access-list standard ${names[family]}`, entries);
        });

        const where = vrf ? ` vrf ${vrf}` : "";
        return { lists, binds: [`ip access-group ${names.ipv4}${where} in`, `ipv6 access-group ${names.ipv6}${where} in`] };
    }

    private static vrfLines(vrf: string | undefined): string[] {
        if (vrf === undefined) return [];
        return [...EosAccess.block("vrf default", ["shutdown"]), ...EosAccess.block(`vrf ${vrf}`, ["no shutdown"])];
    }

    private static ssh(device: Device): string[] {
        const ssh = device.management?.ssh;
        if (!ssh) return EosAccess.block("management ssh", ["shutdown"]);

        const body: string[] = [];
        if (ssh.port !== undefined && ssh.port !== EosAccess.SSH_PORT) body.push(`server-port ${ssh.port}`);
        if (ssh.auth_timeout !== undefined) body.push(`login timeout ${ssh.auth_timeout}`);

        if (!ssh.weak_crypto) {
            body.push(`mac ${EosAccess.SSH_MACS.join(" ")}`);
            body.push(`key-exchange ${EosAccess.SSH_KEY_EXCHANGES.join(" ")}`);
        }

        const sources = EosAccess.sources(device, ssh.allow);
        const guard = sources ? EosAccess.sourceLists("ssh", sources, ssh.vrf) : undefined;
        body.push(...(guard?.binds ?? []), ...EosAccess.vrfLines(ssh.vrf));
        return [...(guard?.lists ?? []), ...EosAccess.block("management ssh", body)];
    }

    private static telnet(device: Device): string[] {
        const telnet = device.management?.telnet;
        if (!telnet) return [];

        const sources = EosAccess.sources(device, telnet.allow);
        const guard = sources ? EosAccess.sourceLists("telnet", sources, telnet.vrf) : undefined;
        const body = ["no shutdown", ...(guard?.binds ?? []), ...EosAccess.vrfLines(telnet.vrf)];
        return [...(guard?.lists ?? []), ...EosAccess.block("management telnet", body)];
    }

    private static api(device: Device): string[] {
        const { api, api_tls: tls } = device.management ?? {};
        if (!api && !tls) return [];

        const body: string[] = [];
        if (api) body.push(api.port === undefined || api.port === EosAccess.HTTP_PORT ? "protocol http" : `protocol http port ${api.port}`);
        if (!tls) body.push("no protocol https");
        else if (tls.port !== undefined && tls.port !== EosAccess.HTTPS_PORT) body.push(`protocol https port ${tls.port}`);

        const vrf = (api ?? tls)?.vrf;
        body.push("no shutdown", ...(vrf === undefined ? [] : EosAccess.block(`vrf ${vrf}`, ["no shutdown"])));
        return EosAccess.block("management api http-commands", body);
    }

    private static refusedUsers(device: Device): string[] {
        const found: string[] = [];

        for (const [name, user] of Object.entries(device.system?.users ?? {})) {
            if (!user) continue;

            if (!EosAccess.USER_NAME.test(name))
                found.push(
                    `system.users.${name}: EOS does not accept this name. A name starts with a letter or a digit, and contains only letters, digits, and \`@#$%^&*-_=+;<>,.~\`. Write a different name.`
                );
            if (user.description !== undefined)
                found.push(`system.users.${name}.description: EOS does not keep a description for a user. Remove it.`);
            if (name === device.connection.user && user.role !== "admin")
                found.push(
                    `system.users.${name}.role ${user.role}: Circuit logs in as this user and reads the full configuration. On EOS, only an admin can read it. Connect as an admin.`
                );
            if ((user.ssh_keys?.length ?? 0) > EosAccess.KEYS_PER_USER)
                found.push(
                    `system.users.${name}.ssh_keys: EOS accepts ${EosAccess.KEYS_PER_USER} keys for a user, ssh-key and ssh-key secondary. Write a maximum of ${EosAccess.KEYS_PER_USER}.`
                );
        }

        return found;
    }

    private static refusedLogins(device: Device): string[] {
        const aaa = device.system?.aaa;
        const kind = aaa?.tacacs ? "tacacs" : "radius";
        const servers: readonly RadiusServer[] = aaa?.tacacs ?? aaa?.radius ?? [];
        const found: string[] = [];

        for (const vrf of new Set(servers.map((server) => server.vrf))) {
            const group = servers.filter((server) => server.vrf === vrf);
            if (new Set(group.map((server) => server.source_address)).size > 1)
                found.push(
                    `system.aaa.${kind} source_address: EOS sends to all servers${vrf ? ` in VRF ${vrf}` : ""} from one interface. Write the same address on each server.`
                );
        }

        servers.forEach((server, index) => {
            if (server.source_address && !EosAccess.sourceInterface(device, server.source_address, server.vrf))
                found.push(
                    `system.aaa.${kind}[${index}].source_address ${server.source_address}: EOS sends from an interface. No interface${server.vrf ? ` in VRF ${server.vrf}` : ""} has this as its first IPv4 address or its only IPv6 address. Write the address of a port, a loopback, or a VLAN interface.`
                );
        });

        return found;
    }

    private static refusedServices(device: Device): string[] {
        const management = device.management;
        if (!management) return [];

        const found: string[] = [];
        const shared = management.allow;
        if (typeof shared === "string" && Derive.isExternal(device, shared))
            found.push(
                `management.allow ${shared}: Circuit does not have the addresses of this set, and EOS accepts only prefixes. Write the prefixes.`
            );
        if (management.interfaces)
            found.push("management.interfaces: Circuit does not build this on EOS at this time. Use allow to limit the sources.");

        if (management.ssh?.auth_retries !== undefined)
            found.push(`management.ssh.auth_retries ${management.ssh.auth_retries}: EOS has no limit for one connection. Remove it.`);
        if (management.telnet?.port !== undefined && management.telnet.port !== EosAccess.TELNET_PORT)
            found.push(
                `management.telnet.port ${management.telnet.port}: The Telnet server of EOS uses port ${EosAccess.TELNET_PORT} only. Remove it.`
            );

        for (const [service, settings] of [
            ["api", management.api],
            ["api_tls", management.api_tls],
        ] as const) {
            if (settings && EosAccess.sources(device, settings.allow))
                found.push(
                    `management.${service}: EOS 4.29 cannot limit the sources of its API. Remove management.${service}.allow and management.allow, or remove the API.`
                );
        }

        if (management.api && management.api_tls && management.api.vrf !== management.api_tls.vrf)
            found.push(
                "management.api_tls.vrf: EOS supplies the API through HTTP and HTTPS in the same VRF. Write the same vrf in management.api and management.api_tls."
            );
        if (management.api_tls?.certificate !== undefined)
            found.push(
                `management.api_tls.certificate ${management.api_tls.certificate}: EOS reads its API certificate from files on the switch, and Circuit does not load them. If you remove this key, EOS uses the certificate of the switch.`
            );

        if (management.http) found.push("management.http: EOS has no web interface, only the API. Write management.api, or remove it.");
        if (management.https)
            found.push("management.https: EOS has no web interface, only the API. Write management.api_tls, or remove it.");
        if (management.ftp) found.push("management.ftp: EOS has no FTP server. Remove it.");
        if (management.native_protocol)
            found.push("management.native_protocol: EOS has no management protocol other than its API. Write management.api.");
        if (management.console)
            found.push("management.console.password: EOS has no console password. Its users log in on the console. Remove it.");

        return found;
    }
}
