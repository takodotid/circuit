import { expect, test } from "bun:test";
import { DEVICE } from "../../src/config/keys";
import type { Shape } from "../../src/config/keys";
import type { Device } from "../../src/model";
import { EosAccess } from "../../src/platforms/eos/access";

const ADMIN = { role: "admin", password: { secret: "TERRAMIX_ADMIN_PASSWORD" } } as const;
const KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl noc@terramix";
const SECOND_KEY =
    "ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBEmKSENjQEezOmxkZMy7opKgwFB9nkt5YRrYMjNuG5N87uRgg6CLrbo5wAdT/y6v0mKV0U2w0WZ2YB/++Tpockg= lab@terramix";

/** A core switch of Terramix: a loopback, and a management port in its own VRF. */
const core = {
    name: "core-01",
    site: "lab",
    platform: "eos",
    model: "DCS-7060CX-32S",
    connection: { user: "admin", console: { port: "/dev/cu.usbserial-1110", baud: 9600 } },
    system: { users: { admin: ADMIN } },
    interfaces: {
        loopback: { lo0: { addresses: ["192.0.2.1/32", "2001:db8::1/128"] } },
        ethernet: { "1g-1": { vrf: "oob", addresses: ["198.51.100.2/24"] } },
    },
    routing: { vrfs: { oob: {} } },
} as Device;

const withSystem = (system: Device["system"]): Device => ({ ...core, system: { users: { admin: ADMIN }, ...system } }) as Device;
const withManagement = (management: Device["management"]): Device => ({ ...core, management }) as Device;

test("a user is written as EOS prints it, and the account EOS comes with is removed when the config has no admin", () => {
    expect(EosAccess.lines(core)).toEqual([
        "username admin privilege 15 role network-admin secret sha512 <secret:TERRAMIX_ADMIN_PASSWORD>",
        "management ssh",
        "   shutdown",
    ]);

    const noc = withSystem({ users: { noc: ADMIN } });
    expect(EosAccess.lines(noc)[0]).toBe("username noc privilege 15 role network-admin secret sha512 <secret:TERRAMIX_ADMIN_PASSWORD>");
    expect(EosAccess.lines(noc)[1]).toBe("no username admin");
    expect(EosAccess.refused(core)).toEqual([]);
});

test("a user's keys follow its line, the second as the secondary key", () => {
    const keyed = withSystem({ users: { admin: { ...ADMIN, ssh_keys: [KEY, SECOND_KEY] } } });
    expect(EosAccess.lines(keyed).slice(0, 3)).toEqual([
        "username admin privilege 15 role network-admin secret sha512 <secret:TERRAMIX_ADMIN_PASSWORD>",
        `username admin ssh-key ${KEY}`,
        `username admin ssh-key secondary ${SECOND_KEY}`,
    ]);
    expect(EosAccess.refused(keyed)).toEqual([]);
});

test("EOS refuses a third key, a description, and a name its CLI can't take", () => {
    const third = "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQC7 noc@terramix";
    const device = withSystem({
        users: { admin: { ...ADMIN, ssh_keys: [KEY, SECOND_KEY, third], description: "NOC" }, "a b": ADMIN, "x|y": ADMIN, "ops?": ADMIN },
    });

    expect(EosAccess.refused(device)).toEqual([
        "system.users.admin.description, EOS keeps no description for a user: leave it out",
        "system.users.admin.ssh_keys, EOS takes 2 keys for a user, ssh-key and ssh-key secondary: write 2 at most",
        expect.stringMatching(/^system\.users\.a b, EOS takes a name that starts with a letter or a digit/),
        expect.stringMatching(/^system\.users\.x\|y, EOS takes a name/),
        expect.stringMatching(/^system\.users\.ops\?, EOS takes a name/),
    ]);
});

test("Circuit reads the whole configuration as its connection user, which only an admin sees", () => {
    const device = {
        ...withSystem({ users: { admin: ADMIN, read: { role: "read-only", password: { secret: "NOVARAM_NOC_PASSWORD" } } } }),
        connection: { user: "read", console: { port: "/dev/cu.usbserial-1110", baud: 9600 } },
    } as Device;

    expect(EosAccess.refused(device)).toEqual([
        "system.users.read.role read-only, Circuit logs in as this user and reads the whole configuration, which only an admin sees on EOS: connect as an admin",
    ]);
});

const noc = {
    read: { role: "read-only", password: { secret: "NOVARAM_NOC_PASSWORD" } },
    ops: { role: "operator", password: { secret: "NOVARAM_OPS_PASSWORD" } },
} as const;

test("read-only and operator are roles of Circuit's own, and EOS enforces roles only with command authorization on the console too", () => {
    const lines = EosAccess.lines(withSystem({ users: { admin: ADMIN, ...noc } }));

    expect(lines.filter((line) => line.startsWith("username "))).toEqual([
        "username admin privilege 15 role network-admin secret sha512 <secret:TERRAMIX_ADMIN_PASSWORD>",
        "username read role circuit-read-only secret sha512 <secret:NOVARAM_NOC_PASSWORD>",
        "username ops role circuit-operator secret sha512 <secret:NOVARAM_OPS_PASSWORD>",
    ]);
    expect(lines).toContain("role circuit-read-only");
    expect(lines).toContain("role circuit-operator");
    expect(lines).toContain("aaa authorization commands all default local");
    expect(lines).toContain("aaa authorization serial-console");
});

test("a config of admins alone writes no role and no authorization, and a role nobody takes is not written", () => {
    const lines = EosAccess.lines(withSystem({ users: { admin: ADMIN, ops: noc.ops } }));
    expect(lines).toContain("role circuit-operator");
    expect(lines).not.toContain("role circuit-read-only");

    const admins = EosAccess.lines(core).join("\n");
    expect(admins).not.toContain("role circuit");
    expect(admins).not.toContain("aaa authorization");
});

/** The rules of a role, as the lines under its header. */
function rulesOf(lines: readonly string[], role: string): string[] {
    const start = lines.indexOf(`role ${role}`);
    const rules: string[] = [];
    for (const line of lines.slice(start + 1)) {
        if (!line.startsWith("   ")) break;
        rules.push(line.trim());
    }
    return rules;
}

test("read-only runs what reads, reads the configuration only as sanitized, and is refused every command no rule permits", () => {
    const rules = rulesOf(EosAccess.lines(withSystem({ users: { admin: ADMIN, read: noc.read } })), "circuit-read-only");

    expect(rules.map((rule) => rule.split(" ").slice(0, 5).join(" "))).toEqual([
        "10 permit mode exec command",
        "20 permit mode exec command",
        "30 permit mode exec command",
        "40 permit mode exec command",
        "50 deny mode exec command",
        "60 permit mode exec command",
    ]);
    expect(rules[3]).toMatch(/command \^show running-config sanitized/);
    // The deny comes before the permit that would let `show running-config` through.
    expect(rules[4]).toMatch(/command \^show \(running-config\|startup-config\|session-config\|.*tech-support/);
    // Nothing writes, changes, or reloads: no rule names configure, reload, copy, or bash.
    expect(rules.join("\n")).not.toMatch(/configure|reload|copy|bash|redirect|tee|append|email/);
});

test("operator also configures and reloads, and in a configuration mode may not read, do, or change who logs in", () => {
    const lines = EosAccess.lines(withSystem({ users: { admin: ADMIN, ops: noc.ops } }));
    const rules = rulesOf(lines, "circuit-operator");
    const readOnly = rulesOf(EosAccess.lines(withSystem({ users: { admin: ADMIN, read: noc.read } })), "circuit-read-only");

    expect(rules.slice(0, readOnly.length)).toEqual(readOnly);
    expect(rules.slice(readOnly.length).map((rule) => rule.split(" ").slice(0, 5).join(" "))).toEqual([
        "70 permit mode exec command",
        "80 permit mode exec command",
        "90 permit mode exec command",
        "100 deny mode config-all command",
        "110 deny mode config-all command",
        "120 permit mode config-all command",
    ]);
    expect(rules[6]).toBe("70 permit mode exec command ^configure( terminal| session [^ ]+)*( commit| abort)*$");
    expect(rules[7]).toBe("80 permit mode exec command ^reload( [^|]+)*$");
    expect(rules[8]).toBe("90 permit mode exec command ^(write|write memory|copy running-config startup-config)$");
    expect(rules[9]).toBe("100 deny mode config-all command ^(do|show)( |$)");
    expect(rules[10]).toMatch(
        /^110 deny mode config-all command \^\(\(no\|default\) \)\*\(username\|role\|aaa\|enable\|tacacs-server\|radius-server\|/
    );
    expect(rules[10]).toMatch(/daemon\|event-handler\|schedule\|alias\)\( \|\$\)$/);
    expect(rules[11]).toBe("120 permit mode config-all command .*");
});

test("no line holds a ?, which opens the CLI's help and changes the line without an error", () => {
    const everything = {
        ...core,
        system: {
            users: { admin: ADMIN, ...noc },
            aaa: { tacacs: [{ address: "203.0.113.10", secret_key: { secret: "TERRAMIX_TACACS_KEY" } }], remote_role: "operator" },
        },
        management: { ssh: { weak_crypto: false }, telnet: { allow: ["198.51.100.0/24"] }, api: {}, api_tls: {} },
    } as Device;

    expect(EosAccess.lines(everything).filter((line) => line.includes("?"))).toEqual([]);
});

test("TACACS+ servers are asked after the device's own users, with their keys as text, and take the role of remote_role", () => {
    const device = withSystem({
        aaa: {
            tacacs: [
                { address: "203.0.113.10", secret_key: { secret: "TERRAMIX_TACACS_KEY" }, source_address: "192.0.2.1" },
                { address: "203.0.113.11", secret_key: { secret: "TERRAMIX_TACACS_KEY" }, source_address: "192.0.2.1" },
            ],
            remote_role: "read-only",
            accounting_events: ["command", "login"],
        },
    });

    const lines = EosAccess.lines(device);
    expect(lines.slice(lines.indexOf("tacacs-server host 203.0.113.10 key 0 <secret:TERRAMIX_TACACS_KEY>"))).toEqual([
        "tacacs-server host 203.0.113.10 key 0 <secret:TERRAMIX_TACACS_KEY>",
        "tacacs-server host 203.0.113.11 key 0 <secret:TERRAMIX_TACACS_KEY>",
        "ip tacacs source-interface Loopback0",
        "aaa authentication login default local group tacacs+",
        "aaa authorization policy local default-role circuit-read-only",
        "aaa accounting exec default start-stop group tacacs+",
        "aaa accounting commands all default start-stop group tacacs+",
        "aaa authorization commands all default local",
        "aaa authorization serial-console",
        "management ssh",
        "   shutdown",
    ]);
    expect(lines).toContain("role circuit-read-only");
    expect(EosAccess.refused(device)).toEqual([]);
});

test("RADIUS servers in a VRF are sent to from the interface of that VRF, and ports at RADIUS's own default don't print", () => {
    const device = withSystem({
        aaa: {
            radius: [
                {
                    address: "203.0.113.20",
                    secret_key: { secret: "TERRAMIX_RADIUS_KEY" },
                    vrf: "oob",
                    source_address: "198.51.100.2",
                    auth_port: 1812,
                    acct_port: 1813,
                },
                {
                    address: "203.0.113.21",
                    secret_key: { secret: "TERRAMIX_RADIUS_KEY" },
                    vrf: "oob",
                    source_address: "198.51.100.2",
                    auth_port: 1645,
                    acct_port: 1646,
                },
                { address: "203.0.113.22", secret_key: { secret: "TERRAMIX_RADIUS_KEY" } },
            ],
            remote_role: "admin",
            accounting_events: ["login"],
        },
    });

    const lines = EosAccess.lines(device);
    expect(lines.slice(lines.findIndex((line) => line.startsWith("radius-server")))).toEqual([
        "radius-server host 203.0.113.20 vrf oob key 0 <secret:TERRAMIX_RADIUS_KEY>",
        "radius-server host 203.0.113.21 vrf oob auth-port 1645 acct-port 1646 key 0 <secret:TERRAMIX_RADIUS_KEY>",
        "radius-server host 203.0.113.22 key 0 <secret:TERRAMIX_RADIUS_KEY>",
        "ip radius vrf oob source-interface Management1",
        "aaa authentication login default local group radius",
        "aaa authorization policy local default-role network-admin",
        "aaa accounting exec default start-stop group radius",
        "management ssh",
        "   shutdown",
    ]);
    expect(lines.some((line) => line.startsWith("aaa authorization commands"))).toBe(false);
    expect(EosAccess.refused(device)).toEqual([]);
});

test("EOS sends to the servers of a VRF from one interface, and from an interface that holds the address first", () => {
    const device = withSystem({
        aaa: {
            radius: [
                { address: "203.0.113.20", secret_key: { secret: "TERRAMIX_RADIUS_KEY" }, source_address: "192.0.2.1" },
                { address: "203.0.113.21", secret_key: { secret: "TERRAMIX_RADIUS_KEY" } },
            ],
            remote_role: "admin",
        },
    });
    expect(EosAccess.refused(device)).toEqual([
        "system.aaa.radius source_address, EOS sends to every server from one interface: write the same on each",
    ]);

    const stray = withSystem({
        aaa: {
            tacacs: [{ address: "203.0.113.10", secret_key: { secret: "TERRAMIX_TACACS_KEY" }, source_address: "192.0.2.77" }],
            remote_role: "admin",
        },
    });
    expect(EosAccess.refused(stray)).toEqual([
        expect.stringMatching(
            /^system\.aaa\.tacacs\[0\]\.source_address 192\.0\.2\.77, EOS sends from an interface, and none has this as its first IPv4 address/
        ),
    ]);

    // The loopback has two IPv6 addresses, so EOS has no way to pick one.
    const twice = {
        ...core,
        interfaces: { loopback: { lo0: { addresses: ["192.0.2.1/32", "2001:db8::1/128", "2001:db8::2/128"] } } },
    } as Device;
    const v6 = {
        ...twice,
        system: {
            users: { admin: ADMIN },
            aaa: {
                tacacs: [{ address: "2001:db8:ffff::10", secret_key: { secret: "TERRAMIX_TACACS_KEY" }, source_address: "2001:db8::1" }],
                remote_role: "admin",
            },
        },
    } as Device;
    expect(EosAccess.refused(v6)).toHaveLength(1);

    // With one IPv6 address on the interface, EOS sends from it.
    const once = { ...v6, interfaces: core.interfaces } as Device;
    expect(EosAccess.refused(once)).toEqual([]);
    expect(EosAccess.lines(once)).toContain("ip tacacs source-interface Loopback0");
});

test("SSH answers the sources of its ACLs, on its port, with the strong algorithms only", () => {
    const device = withManagement({
        allow: ["198.51.100.0/24", "203.0.113.7/32", "2001:db8:1::/48"],
        ssh: { port: 2222, auth_timeout: 30 },
    });

    expect(EosAccess.lines(device).slice(1)).toEqual([
        "ip access-list standard circuit-ssh",
        "   10 permit 198.51.100.0/24",
        "   20 permit host 203.0.113.7",
        "ipv6 access-list standard circuit-ssh6",
        "   10 permit 2001:db8:1::/48",
        "management ssh",
        "   server-port 2222",
        "   login timeout 30",
        "   mac hmac-sha2-512 hmac-sha2-256",
        "   key-exchange curve25519-sha256@libssh.org ecdh-sha2-nistp521 ecdh-sha2-nistp384 ecdh-sha2-nistp256 diffie-hellman-group-exchange-sha256",
        "   ip access-group circuit-ssh in",
        "   ipv6 access-group circuit-ssh6 in",
    ]);
    expect(EosAccess.refused(device)).toEqual([]);
});

test("SSH's own sources replace management.allow, and an address set named in management.allow is its prefixes", () => {
    const own = withManagement({ allow: ["198.51.100.0/24"], ssh: { allow: ["203.0.113.0/24"] } });
    expect(EosAccess.lines(own)).toContain("   10 permit 203.0.113.0/24");
    expect(EosAccess.lines(own)).not.toContain("   10 permit 198.51.100.0/24");

    const named = {
        ...core,
        firewall: { address_sets: { noc: ["198.51.100.0/24"] } },
        management: { allow: "noc", ssh: {} },
    } as Device;
    expect(EosAccess.lines(named)).toContain("   10 permit 198.51.100.0/24");
});

test("weak_crypto leaves the algorithms to EOS, and a port of 22 is the default and doesn't print", () => {
    const lines = EosAccess.lines(withManagement({ ssh: { weak_crypto: true, port: 22 } }));
    expect(lines.slice(1)).toEqual(["management ssh"]);
});

test("SSH in a VRF answers there only, with its ACL bound to that VRF", () => {
    const lines = EosAccess.lines(withManagement({ allow: ["198.51.100.0/24"], ssh: { vrf: "oob", weak_crypto: true } }));
    expect(lines.slice(lines.indexOf("management ssh"))).toEqual([
        "management ssh",
        "   ip access-group circuit-ssh vrf oob in",
        "   ipv6 access-group circuit-ssh6 vrf oob in",
        "   vrf default",
        "      shutdown",
        "   vrf oob",
        "      no shutdown",
    ]);
});

test("Telnet is off until it is written, and then takes its sources and VRF like SSH", () => {
    expect(EosAccess.lines(withManagement({ ssh: {} })).join("\n")).not.toContain("management telnet");

    const lines = EosAccess.lines(withManagement({ ssh: {}, telnet: { allow: ["198.51.100.0/24"], vrf: "oob" } }));
    expect(lines.slice(lines.indexOf("ip access-list standard circuit-telnet"))).toEqual([
        "ip access-list standard circuit-telnet",
        "   10 permit 198.51.100.0/24",
        "ipv6 access-list standard circuit-telnet6",
        "management telnet",
        "   no shutdown",
        "   ip access-group circuit-telnet vrf oob in",
        "   ipv6 access-group circuit-telnet6 vrf oob in",
        "   vrf default",
        "      shutdown",
        "   vrf oob",
        "      no shutdown",
    ]);
});

test("the API is one server: HTTP on a port, HTTPS turned off when only HTTP is written, and both in one VRF", () => {
    const tail = (device: Device) => {
        const lines = EosAccess.lines(device);
        return lines.slice(lines.indexOf("management api http-commands"));
    };

    expect(tail(withManagement({ ssh: {}, api: { port: 8080 } }))).toEqual([
        "management api http-commands",
        "   protocol http port 8080",
        "   no protocol https",
        "   no shutdown",
    ]);

    expect(tail(withManagement({ ssh: {}, api: { vrf: "oob" }, api_tls: { port: 8443, vrf: "oob" } }))).toEqual([
        "management api http-commands",
        "   protocol http",
        "   protocol https port 8443",
        "   no shutdown",
        "   vrf oob",
        "      no shutdown",
    ]);

    // HTTPS is on from the factory default, so it needs no line: a port of 443 is the default, and HTTP's 80 too.
    expect(tail(withManagement({ ssh: {}, api_tls: { port: 443 } }))).toEqual(["management api http-commands", "   no shutdown"]);
    expect(tail(withManagement({ ssh: {}, api: { port: 80 }, api_tls: {} }))).toEqual([
        "management api http-commands",
        "   protocol http",
        "   no shutdown",
    ]);
});

test("the password for privileged mode is written as a SHA-512 hash, like a user's", () => {
    const lines = EosAccess.lines(withManagement({ ssh: {}, privilege_password: { secret: "TERRAMIX_ENABLE_PASSWORD" } }));
    expect(lines).toContain("enable password sha512 <secret:TERRAMIX_ENABLE_PASSWORD>");
    expect(EosAccess.lines(withManagement({ ssh: {} })).join("\n")).not.toContain("enable password");
});

test("EOS has no source list for its API, so an API beside a list of sources is refused", () => {
    const shared = withManagement({ allow: ["198.51.100.0/24"], ssh: {}, api: {}, api_tls: {} });
    expect(EosAccess.refused(shared)).toEqual([
        "management.api, EOS 4.29 takes no sources for its API: leave out management.api.allow and management.allow, or turn the API off",
        "management.api_tls, EOS 4.29 takes no sources for its API: leave out management.api_tls.allow and management.allow, or turn the API off",
    ]);

    const own = withManagement({ ssh: {}, api_tls: { allow: ["198.51.100.0/24"] } });
    expect(EosAccess.refused(own)).toHaveLength(1);
    expect(EosAccess.refused(withManagement({ ssh: {}, api: {}, api_tls: {} }))).toEqual([]);
});

test("the API serves HTTP and HTTPS in the same VRF, and takes a certificate from files on the switch", () => {
    const device = withManagement({ ssh: {}, api: {}, api_tls: { vrf: "oob", certificate: "api" } });
    expect(EosAccess.refused(device)).toEqual([
        "management.api_tls.vrf, EOS serves the API over HTTP and HTTPS in the same VRF: write the same vrf on both",
        "management.api_tls.certificate api, EOS takes its API certificate from files on the switch, which Circuit doesn't load: leave it out for the switch's own certificate",
    ]);
});

test("EOS has no web interface, FTP server, native protocol, or console password, and sets no limit of failed attempts", () => {
    const device = withManagement({
        ssh: { auth_retries: 3 },
        telnet: { port: 2323 },
        http: {},
        https: { certificate: "web" },
        ftp: {},
        native_protocol: { interfaces: ["100g-1"] },
        console: { password: { secret: "TERRAMIX_CONSOLE_PASSWORD" } },
        interfaces: ["1g-1"],
    });

    expect(EosAccess.refused(device)).toEqual([
        "management.interfaces, which Circuit doesn't build on EOS yet: limit the sources with allow",
        "management.ssh.auth_retries 3, EOS sets no limit for one connection: leave it out",
        "management.telnet.port 2323, EOS's Telnet server listens on 23: leave it out",
        "management.http, EOS has no web interface, only the API: write management.api or leave it out",
        "management.https, EOS has no web interface, only the API: write management.api_tls or leave it out",
        "management.ftp, EOS has no FTP server to turn on: leave it out",
        "management.native_protocol, EOS has no management protocol of its own besides its API: write management.api",
        "management.console.password, EOS logs in on the console with its users and has no console password: leave it out",
    ]);
});

test("an address set kept outside Circuit can't be a list of sources, and a Telnet port of 23 is EOS's own", () => {
    const device = {
        ...core,
        firewall: { address_sets: { noc: "external" } },
        management: { allow: "noc", ssh: {}, telnet: { port: 23 } },
    } as Device;

    expect(EosAccess.refused(device)).toEqual([
        "management.allow noc, an address set kept outside Circuit, which EOS takes only as prefixes: write the prefixes",
    ]);
});

/** Follows a key pattern through the shape of a device's keys: a name is `*`, and a list's item is `[]`. */
function shapeAt(pattern: string): Shape | undefined {
    let shape: Shape | undefined = DEVICE;
    for (const step of pattern.replaceAll("[]", ".[]").split(".")) {
        if (shape === undefined || shape === 0) return undefined;
        const items: [string, Shape][] = Object.entries(shape);
        shape = step === "[]" ? (Array.isArray(shape) ? items[0]?.[1] : undefined) : items.find(([key]) => key === step)?.[1];
    }

    return shape;
}

// A pattern with a typo would leave its key refused as not built, and nothing renders it.
test("every key EosAccess renders is a key of the language", () => {
    const unknown = EosAccess.RENDERED.filter((pattern) => shapeAt(pattern) === undefined);
    expect(unknown).toEqual([]);
});
