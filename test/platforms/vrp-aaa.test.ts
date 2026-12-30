import { expect, test } from "bun:test";
import type { Aaa } from "../../src/config/system";
import type { Device } from "../../src/model";
import { LineDiff } from "../../src/platforms/line-diff";
import { Vrp } from "../../src/platforms/vrp/index";
import { Fixtures } from "../fixtures";

const vrp = new Vrp();
const options = { secrets: false, rollback: 10 };
const key = { secret: "AAA_KEY" } as const;
const sent = (desired: string, current: string) => vrp.plan(desired, current, options).steps.flatMap((step) => step.send);

function withAaa(aaa: Aaa | undefined): Device {
    const device = Fixtures.device("single-site--switch");
    return { ...device, system: { ...device.system, aaa } };
}

const radius: Aaa = {
    radius: [
        { address: "192.0.2.10", secret_key: key, source_address: "192.168.10.2" },
        { address: "198.51.100.10", secret_key: key, source_address: "192.168.10.2" },
        { address: "192.0.2.20", secret_key: key, auth_port: 11812, acct_port: 11813 },
    ],
    remote_role: "read-only",
    accounting_events: ["login"],
};

const tacacs: Aaa = {
    tacacs: [
        { address: "192.0.2.10", secret_key: key, source_address: "192.168.10.2" },
        { address: "198.51.100.10", secret_key: key, source_address: "192.168.10.2" },
    ],
    remote_role: "admin",
    accounting_events: ["login", "command"],
};

const without = vrp.render(withAaa(undefined));
const users = " local-user operator level 3\n";

const printedWithout = without.replace(
    users,
    `${users} #\n authentication-scheme default\n #\n domain default\n #\n domain default_admin\n`
);

function printed(servers: string, schemes: string, domain: string, after = ""): string {
    return without
        .replace("aaa\n", `${servers}#\naaa\n`)
        .replace(
            users,
            `${users} #\n authentication-scheme default\n${schemes} domain default\n #\n domain default_admin\n${domain}${after}`
        );
}

const levels = [
    "command-privilege level 1 view global display configuration commit list",
    "command-privilege level 1 view global display current-configuration",
    "command-privilege level 1 view global display logbuffer",
    "command-privilege level 1 view global display saved-configuration",
    "command-privilege level 1 view global display trapbuffer",
    "command-privilege level 3 view shell local-user change-password",
    "command-privilege level 2 view shell reboot",
    "command-privilege level 3 view shell stelnet",
    "command-privilege level 3 view system stelnet",
    "command-privilege level 3 view shell telnet",
];

const printedRadius = printed(
    "radius enable\n#\nradius server group circuit\n radius server authentication 192.0.2.10 1812 source ip-address 192.168.10.2 shared-key-cipher <redacted>\n radius server authentication 198.51.100.10 1812 source ip-address 192.168.10.2 shared-key-cipher <redacted> secondary\n radius server authentication 192.0.2.20 11812 shared-key-cipher <redacted> secondary\n radius server accounting 192.0.2.10 1813 source ip-address 192.168.10.2 shared-key-cipher <redacted>\n radius server accounting 198.51.100.10 1813 source ip-address 192.168.10.2 shared-key-cipher <redacted> secondary\n radius server accounting 192.0.2.20 11813 shared-key-cipher <redacted> secondary\n radius server user-name domain-excluded\n",
    " #\n authentication-scheme circuit\n  authentication-mode local radius\n #\n authorization-scheme default\n #\n accounting-scheme default\n #\n accounting-scheme circuit\n  accounting-mode radius\n #\n",
    "  authentication-scheme circuit\n  accounting-scheme circuit\n  adminuser-priority 1\n  radius server group circuit\n"
).replace("#\nuser-interface con 0", `#\n${levels.join("\n")}\n#\nuser-interface con 0`);

const printedTacacs = printed(
    "hwtacacs enable\n#\nhwtacacs server template circuit\n hwtacacs server 192.0.2.10 shared-key cipher <redacted>\n hwtacacs server 198.51.100.10 shared-key cipher <redacted> secondary\n hwtacacs server source-ip 192.168.10.2\n hwtacacs server user-name domain-excluded\n",
    " #\n authentication-scheme circuit\n  authentication-mode local hwtacacs\n #\n authorization-scheme default\n #\n authorization-scheme circuit\n  authorization-mode local hwtacacs if-authenticated\n #\n accounting-scheme default\n #\n accounting-scheme circuit\n  accounting-mode hwtacacs\n #\n",
    "  authentication-scheme circuit\n  authorization-scheme circuit\n  accounting-scheme circuit\n  adminuser-priority 3\n  hwtacacs server circuit\n",
    " #\n recording-scheme circuit\n  recording-mode hwtacacs circuit\n #\n cmd recording-scheme circuit\n"
);

test("VRP checks its local users first, then the RADIUS servers in sequence, for administrators without a domain in their login", () => {
    const desired = vrp.render(withAaa(radius));

    expect(sent(without, printedWithout)).toEqual([]);
    expect(sent(desired, printedWithout)).toEqual([
        "radius server group circuit",
        "radius server authentication 192.0.2.10 1812 source ip-address 192.168.10.2 shared-key-cipher <secret:AAA_KEY>",
        "radius server authentication 198.51.100.10 1812 source ip-address 192.168.10.2 shared-key-cipher <secret:AAA_KEY> secondary",
        "radius server authentication 192.0.2.20 11812 shared-key-cipher <secret:AAA_KEY> secondary",
        "radius server accounting 192.0.2.10 1813 source ip-address 192.168.10.2 shared-key-cipher <secret:AAA_KEY>",
        "radius server accounting 198.51.100.10 1813 source ip-address 192.168.10.2 shared-key-cipher <secret:AAA_KEY> secondary",
        "radius server accounting 192.0.2.20 11813 shared-key-cipher <secret:AAA_KEY> secondary",
        "radius server user-name domain-excluded",
        "quit",
        "aaa",
        "authentication-scheme circuit",
        "authentication-mode local radius",
        "quit",
        "quit",
        "aaa",
        "accounting-scheme circuit",
        "accounting-mode radius",
        "quit",
        "quit",
        "aaa",
        "domain default_admin",
        "authentication-scheme circuit",
        "accounting-scheme circuit",
        "radius server group circuit",
        "adminuser-priority 1",
        "quit",
        "quit",
        "radius enable",
        ...levels,
    ]);

    expect(sent(desired, printedRadius)).toEqual([]);
    expect(vrp.unsupported(withAaa(radius))).toEqual([]);
});

test("VRP removes the schemes and servers from the domain by keyword before it removes them", () => {
    expect(sent(without, printedRadius)).toEqual([
        "aaa",
        "domain default_admin",
        "undo radius server group",
        "undo adminuser-priority",
        "undo accounting-scheme",
        "undo authentication-scheme",
        "quit",
        "quit",
        "aaa",
        "undo accounting-scheme circuit",
        "undo authentication-scheme circuit",
        "quit",
        ...levels.map((line) => line.replace(/^command-privilege level \d+/, "undo command-privilege")).reverse(),
        "undo radius server group circuit",
        "undo radius enable",
    ]);
});

test("VRP sends all servers of the group again, in sequence, when one changes, and removes the secondary servers before the primary server", () => {
    const changed: Aaa = { ...radius, radius: [radius.radius![0]!, radius.radius![2]!], accounting_events: undefined };

    expect(sent(vrp.render(withAaa(changed)), printedRadius)).toEqual([
        "aaa",
        "domain default_admin",
        "undo accounting-scheme",
        "quit",
        "quit",
        "radius server group circuit",
        "undo radius server authentication 198.51.100.10 1812 source ip-address 192.168.10.2 secondary",
        "undo radius server authentication 192.0.2.20 11812 secondary",
        "undo radius server accounting 198.51.100.10 1813 source ip-address 192.168.10.2 secondary",
        "undo radius server accounting 192.0.2.20 11813 secondary",
        "undo radius server authentication",
        "undo radius server accounting",
        "radius server authentication 192.0.2.10 1812 source ip-address 192.168.10.2 shared-key-cipher <secret:AAA_KEY>",
        "radius server authentication 192.0.2.20 11812 shared-key-cipher <secret:AAA_KEY> secondary",
        "quit",
        "aaa",
        "undo accounting-scheme circuit",
        "quit",
    ]);
});

test("the TACACS+ server gives VRP users their permissions, and VRP writes the scheme before the line that uses it", () => {
    const desired = vrp.render(withAaa(tacacs));
    const steps = sent(desired, printedWithout);

    expect(steps).toEqual(
        expect.arrayContaining([
            "hwtacacs server 192.0.2.10 shared-key cipher <secret:AAA_KEY>",
            "hwtacacs server 198.51.100.10 shared-key cipher <secret:AAA_KEY> secondary",
            "hwtacacs server source-ip 192.168.10.2",
            "authorization-mode local hwtacacs if-authenticated",
            "recording-mode hwtacacs circuit",
            "hwtacacs server circuit",
            "adminuser-priority 3",
        ])
    );
    expect(steps.slice(-4)).toEqual(["aaa", "cmd recording-scheme circuit", "quit", "hwtacacs enable"]);
    expect(sent(desired, printedTacacs)).toEqual([]);

    expect(sent(without, printedTacacs)).toEqual([
        "aaa",
        "undo cmd recording-scheme",
        "quit",
        "aaa",
        "domain default_admin",
        "undo hwtacacs server",
        "undo adminuser-priority",
        "undo accounting-scheme",
        "undo authorization-scheme",
        "undo authentication-scheme",
        "quit",
        "quit",
        "aaa",
        "undo recording-scheme circuit",
        "undo accounting-scheme circuit",
        "undo authorization-scheme circuit",
        "undo authentication-scheme circuit",
        "quit",
        "undo hwtacacs server template circuit",
        "undo hwtacacs enable",
    ]);
});

test("VRP rejects command accounting through RADIUS, different source addresses for TACACS+ servers, and IPv6 servers", () => {
    const refused = vrp.unsupported(
        withAaa({ ...radius, radius: [{ address: "2001:db8::10", secret_key: key }], accounting_events: ["command"] })
    );
    expect(refused).toEqual([
        "system.aaa.accounting_events command: The switch records commands only through TACACS+. Remove command.",
        "system.aaa.radius[0].address: IPv6 is not tested on a switch. Write an IPv4 address.",
    ]);

    const sources = withAaa({ ...tacacs, tacacs: [tacacs.tacacs![0]!, { address: "198.51.100.10", secret_key: key }] });
    expect(vrp.unsupported(sources)).toEqual([
        "system.aaa.tacacs source_address: The switch sends to all servers from one address. Write the same address on each server.",
    ]);
});

test("the read removes a RADIUS or TACACS+ key that the switch prints", () => {
    expect(LineDiff.scrub(" radius server authentication 192.0.2.10 1812 shared-key-cipher %^%#abc%^%# secondary\n")).toBe(
        " radius server authentication 192.0.2.10 1812 shared-key-cipher <redacted> secondary\n"
    );
    expect(LineDiff.scrub(" hwtacacs server 192.0.2.10 shared-key cipher %^%#abc%^%#\n")).toBe(
        " hwtacacs server 192.0.2.10 shared-key cipher <redacted>\n"
    );
});
