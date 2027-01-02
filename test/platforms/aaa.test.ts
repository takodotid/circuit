import { expect, test } from "bun:test";
import type { Device } from "../../src/model";
import type { Aaa } from "../../src/config/system";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const options = { secrets: false, rollback: 10 };
const key = { secret: "AAA_KEY" } as const;

const sent = (platform: string, desired: string, current: string, secrets = false) =>
    Platforms.get(platform)
        .plan(desired, current, { ...options, secrets })
        .steps.flatMap((step) => step.send);

function withAaa(device: Device, aaa: Aaa | undefined): Device {
    return { ...device, system: { ...device.system, aaa } };
}

const radius: Aaa = {
    radius: [
        { address: "192.0.2.10", secret_key: key, auth_port: 1812, acct_port: 1813 },
        { address: "192.0.2.11", secret_key: key, source_address: "10.99.0.1" },
    ],
    remote_role: "read-only",
    accounting_events: ["login"],
};

const tacacs: Aaa = {
    tacacs: [
        { address: "192.0.2.10", secret_key: key },
        { address: "192.0.2.11", secret_key: key, source_address: "10.99.0.18" },
    ],
    remote_role: "read-only",
    accounting_events: ["login", "command"],
};

test("RouterOS sends logins to the RADIUS servers in sequence and gives remote users the default group, and the plan against the printed config is empty", () => {
    const routeros = Platforms.get("routeros");
    const device = withAaa(Fixtures.device("edge-router--edge-01"), radius);
    const without = routeros.render(withAaa(device, undefined));
    const desired = routeros.render(device);

    expect(sent("routeros", desired, without).filter((line) => /radius|user aaa|user group/.test(line))).toEqual([
        ":global frameworkOldRules [/radius find]",
        '/radius add accounting-port=1813 address=192.0.2.10 authentication-port=1812 secret="<secret:AAA_KEY>" service=login',
        '/radius add address=192.0.2.11 secret="<secret:AAA_KEY>" service=login src-address=10.99.0.1',
        ':global frameworkOldRules; /radius remove $frameworkOldRules; /system script environment remove [find name="frameworkOldRules"]',
        "/user group add name=circuit-read-only policy=local,telnet,ssh,read,test,winbox,web,api,rest-api,!ftp,!reboot,!write,!policy,!password,!sniff,!sensitive,!romon",
        "/user aaa set default-group=circuit-read-only exclude-groups=circuit-read-only,full,read,write use-radius=yes",
    ]);

    const printed = `${without}/radius
add address=192.0.2.10 service=login
add address=192.0.2.11 service=login src-address=10.99.0.1
/user group
add name=circuit-read-only policy="local,telnet,ssh,read,test,winbox,web,api,r\\
    est-api,!ftp,!reboot,!write,!policy,!password,!sniff,!sensitive,!romon"
/user aaa
set default-group=circuit-read-only exclude-groups=\\
    full,read,write,circuit-read-only use-radius=yes
`;
    expect(sent("routeros", desired, printed)).toEqual([]);
    expect(sent("routeros", desired, printed, true)).toContain(
        '/radius add address=192.0.2.11 secret="<secret:AAA_KEY>" service=login src-address=10.99.0.1'
    );

    expect(sent("routeros", without, printed)).toEqual([
        ":global frameworkOldRules [/radius find]",
        ':global frameworkOldRules; /radius remove $frameworkOldRules; /system script environment remove [find name="frameworkOldRules"]',
        '/user aaa set default-group=read exclude-groups="" use-radius=no',
        "/user group remove [ find name=circuit-read-only ]",
    ]);

    const both = withAaa(device, { ...tacacs, radius: undefined });
    expect(routeros.unsupported(both)).toEqual(
        expect.arrayContaining([
            "system.aaa.tacacs: The logins of RouterOS use only RADIUS. Remove tacacs.",
            "system.aaa.accounting_events command: RouterOS sends only its logins to a server. Remove command from accounting_events.",
        ])
    );
});

test("Junos uses its users first, then the servers, with the template user remote, and the plan against the printed config is empty", () => {
    const junos = Platforms.get("junos");
    const device = withAaa(Fixtures.device("platforms--example-aggregation-switch"), tacacs);
    const without = junos.render(withAaa(device, undefined));
    const desired = junos.render(device);

    const lines = [
        "set system login user remote class circuit-read-only",
        "set system authentication-order password",
        "set system authentication-order tacplus",
        "set system tacplus-server 192.0.2.10 secret <secret:AAA_KEY>",
        "set system tacplus-server 192.0.2.11 secret <secret:AAA_KEY>",
        "set system tacplus-server 192.0.2.11 source-address 10.99.0.18",
        "set system accounting events login",
        "set system accounting events interactive-commands",
        "set system accounting destination tacplus",
    ];
    expect(sent("junos", desired, without)).toEqual(lines);

    const printed = `${without}set system login user remote uid 2001
set system login user remote class circuit-read-only
set system authentication-order password
set system authentication-order tacplus
set system tacplus-server 192.0.2.10 secret <redacted>
set system tacplus-server 192.0.2.11 secret <redacted>
set system tacplus-server 192.0.2.11 source-address 10.99.0.18
set system accounting events login
set system accounting events interactive-commands
set system accounting destination tacplus
`;
    expect(sent("junos", desired, printed)).toEqual([]);
    expect(sent("junos", without, printed)).toEqual([
        "delete system login user remote",
        "delete system authentication-order",
        "delete system tacplus-server",
        "delete system accounting",
    ]);

    const reordered = printed.replace(
        "set system authentication-order password\nset system authentication-order tacplus",
        "set system authentication-order tacplus\nset system authentication-order password"
    );
    expect(sent("junos", desired, reordered)).toEqual([
        "delete system authentication-order",
        "set system authentication-order password",
        "set system authentication-order tacplus",
    ]);

    const named = withAaa(
        { ...device, system: { ...device.system, users: { ...device.system?.users, remote: { role: "admin", password: key } } } },
        tacacs
    );
    expect(junos.unsupported(named)).toContain(
        "system.users.remote: With system.aaa, Junos keeps this name for the users that a server accepts. Write a different name."
    );
});

const firewall: Device = {
    name: "fw-01",
    site: "lab",
    platform: "fortios",
    model: "FG-3700D",
    connection: { host: "192.0.2.4", user: "netops" },
    system: {
        users: { netops: { role: "admin", password: { secret: "EXAMPLE_NETOPS_PASSWORD" } } },
        vdoms: { management: { name: "mgmt", interfaces: ["mgmt-1"] } },
    },
    management: { allow: ["192.0.2.0/24"], ssh: {} },
    interfaces: {
        ethernet: {
            "mgmt-1": { description: "Out-of-band", addresses: ["192.0.2.4/24"] },
            "sfp-1": { description: "Upstream", addresses: ["203.0.113.2/30"] },
        },
    },
};

test("FortiOS puts the servers in one entry, makes a wildcard administrator after the group in root, and removes it first", () => {
    const fortios = Platforms.get("fortios");
    const aaa: Aaa = { tacacs: tacacs.tacacs!.map((server) => ({ ...server, source_address: "203.0.113.2" })), remote_role: "read-only" };
    const device = withAaa(firewall, aaa);
    const without = fortios.render(withAaa(device, undefined));
    const desired = fortios.render(device);

    const titles = (desiredText: string, current: string) => fortios.plan(desiredText, current, options).steps.map((step) => step.title);
    expect(titles(desired, without)).toEqual(["system accprofile", "root: user tacacs+", "root: user group", "system admin"]);
    expect(titles(without, desired)).toEqual([
        "system admin, removed",
        "root: user group, removed",
        "root: user tacacs+, removed",
        "system accprofile, removed",
    ]);

    const printed = desired.replace(
        /config user tacacs\+\n[\s\S]*?\nend\n/,
        `config user tacacs+
    edit "circuit-tacacs"
        set server "192.0.2.10"
        set secondary-server "192.0.2.11"
        set key ENC <redacted>
        set secondary-key ENC <redacted>
        set source-ip "203.0.113.2"
    next
end
`
    );
    expect(sent("fortios", desired, printed)).toEqual([]);

    const tooMany: Aaa = {
        radius: ["192.0.2.10", "192.0.2.11", "192.0.2.12", "192.0.2.13"].map((address, index) => ({
            address: address as `${number}.${number}.${number}.${number}`,
            secret_key: key,
            auth_port: 1812 + index,
            acct_port: 1813,
            ...(index ? {} : { source_address: "203.0.113.2" as const }),
        })),
        remote_role: "operator",
        accounting_events: ["login"],
    };
    expect(fortios.unsupported(withAaa(firewall, tooMany))).toEqual(
        expect.arrayContaining([
            "system.aaa.accounting_events: FortiOS 6.2 sends no accounting for administrators. Remove it.",
            "system.aaa.radius: FortiOS accepts a maximum of 3 servers. Remove the others.",
            "system.aaa.radius source_address: FortiOS sends to all servers from one address. Write the same address on each server.",
            "system.aaa.radius auth_port: FortiOS sends to all servers on one port. Write the same port on each server.",
            "system.aaa.radius[0].acct_port: FortiOS 6.2 sends no accounting for administrators. Remove it.",
        ])
    );
});

test("Raisecom ROS rejects logins through servers, because it has no role for a user that a server accepts", () => {
    const device = { ...withAaa(Fixtures.device("platforms--example-switch"), tacacs), platform: "raisecom-ros" } as Device;
    expect(Platforms.get("raisecom-ros").unsupported(device)).toContain(
        "system.aaa: The platform has no setting for the role of a user that a server accepts. It has one login setting for all types of access, and Circuit did not test it on a switch in service. Remove system.aaa."
    );
});
