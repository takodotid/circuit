// RouterOS users and the groups Circuit writes for their roles (#467). Each printed line below is how a CHR on 7.24.6 printed what the render writes, so a device that runs the config plans nothing.

import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { RouterOsExport } from "../../src/platforms/routeros/export";
import { Fixtures } from "../fixtures";
import { FakeSshDevice } from "./fake-ssh";

const platform = Platforms.get("routeros");
const options = { secrets: false, rollback: 10 };
const router = Fixtures.device("single-site--router");

const READ_ONLY = "local,telnet,ssh,read,test,winbox,web,api,rest-api,!ftp,!reboot,!write,!policy,!password,!sniff,!sensitive,!romon";
const OPERATOR = "local,telnet,ssh,reboot,read,write,test,winbox,web,api,rest-api,!ftp,!policy,!password,!sniff,!sensitive,!romon";

/** The router with an admin, a read-only user, and an operator, and RADIUS logins as read-only. */
const withUsers: Device = {
    ...router,
    system: {
        ...router.system,
        users: {
            ...router.system?.users,
            "looking-glass": { role: "read-only", password: { secret: "LOOKING_GLASS_PASSWORD" } },
            noc: { role: "operator", password: { secret: "NOC_PASSWORD" } },
        },
        aaa: {
            radius: [{ address: "192.0.2.10", secret_key: { secret: "RADIUS_KEY" } }],
            remote_role: "read-only",
            accounting_events: ["login"],
        },
    },
};

/** The users' menus as the CHR printed them: in its export, `/user group` and `/user aaa`, and in `/user export`, the users too. */
const groupsPrinted = `/user group
add name=circuit-read-only policy="local,telnet,ssh,read,test,winbox,web,api,r\\
    est-api,!ftp,!reboot,!write,!policy,!password,!sniff,!sensitive,!romon"
add name=circuit-operator policy="local,telnet,ssh,reboot,read,write,test,winb\\
    ox,web,api,rest-api,!ftp,!policy,!password,!sniff,!sensitive,!romon"`;
const aaaPrinted = `/user aaa
set default-group=circuit-read-only exclude-groups=\\
    full,read,write,circuit-read-only,circuit-operator use-radius=yes`;
const usersPrinted = `/user
add group=full name=operator
add group=circuit-read-only name=looking-glass
add group=circuit-operator name=noc`;

const radiusPrinted = "/radius\nadd address=192.0.2.10 service=login";

/** The render with its users' menus and its RADIUS servers replaced by `menus`, as the device printed them. */
function printed(device: Device, menus: string): string {
    const kept = platform
        .render(device)
        .split(/\n(?=\/)/)
        .filter((menu) => !/^\/user( |\n)/.test(menu) && !menu.startsWith("/radius"));
    return `${[...kept, menus].join("\n")}\n`;
}

const sent = (desired: string, current: string) => platform.plan(desired, current, options).steps.flatMap((step) => step.send);

test("a group is written for each role a user or RADIUS takes, admin aside, and its policies deny the rest", () => {
    const rendered = platform.render(withUsers);

    expect(rendered).toContain(
        `/user group\nadd name=circuit-operator policy="${OPERATOR}"\nadd name=circuit-read-only policy="${READ_ONLY}"\n`
    );
    expect(rendered).toContain("add group=circuit-read-only name=looking-glass");
    expect(rendered).toContain("add group=circuit-operator name=noc");
    expect(rendered).toContain(
        'default-group=circuit-read-only exclude-groups="circuit-operator,circuit-read-only,full,read,write" use-radius=yes'
    );

    // Admins alone take RouterOS's own group full, and no group is written.
    expect(platform.render(router)).not.toContain("/user group");
    expect(platform.render(router)).toContain("group=full");
});

test("a router that runs the config plans nothing, with a group printed with skin=default after a set", () => {
    const desired = platform.render(withUsers);
    expect(sent(desired, printed(withUsers, [radiusPrinted, groupsPrinted, usersPrinted, aaaPrinted].join("\n")))).toEqual([]);

    const afterSet = groupsPrinted.replace(
        '!sensitive,!romon"\nadd name=circuit-operator',
        '!sensitive,!romon" skin=default\nadd name=circuit-operator'
    );
    expect(sent(desired, printed(withUsers, [radiusPrinted, afterSet, usersPrinted, aaaPrinted].join("\n")))).toEqual([]);
});

test("users in RouterOS's own groups, as Circuit 1.4 wrote them, move to Circuit's, which are added first", () => {
    const old = `${radiusPrinted}
/user
add group=full name=operator
add group=read name=looking-glass
add group=write name=noc
/user aaa
set exclude-groups=full,read,write use-radius=yes`;

    expect(sent(platform.render(withUsers), printed(withUsers, old))).toEqual([
        `/user group add name=circuit-operator policy=${OPERATOR}`,
        `/user group add name=circuit-read-only policy=${READ_ONLY}`,
        "/user set [ find name=looking-glass ] group=circuit-read-only",
        "/user set [ find name=noc ] group=circuit-operator",
        "/user aaa set default-group=circuit-read-only exclude-groups=circuit-operator,circuit-read-only,full,read,write",
    ]);
});

test("a change to one of RouterOS's own groups, which can't be removed, is reset", () => {
    const changed = `/user group
set read policy="local,telnet,ssh,reboot,read,test,winbox,password,web,sensiti\\
    ve,api,romon,rest-api,!ftp,!write,!policy,!sniff"`;

    expect(sent(platform.render(router), printed(router, `${changed}\n/user\nadd group=full name=operator`))).toEqual([
        "/user group set read policy=local,telnet,ssh,reboot,read,test,winbox,password,web,sniff,sensitive,api,romon,rest-api,!ftp,!write,!policy",
    ]);
});

// The export prints `/user group` and `/user aaa`, and `/user export` prints them again with the users. Read twice, a group would be two entries of one name.
const fake = new FakeSshDevice("operator", (command) => {
    const running = printed(withUsers, [radiusPrinted, groupsPrinted, aaaPrinted].join("\n"));
    if (command === ":put [/system resource get version]") return "7.24.6\n";
    if (command === RouterOsExport.READ) return `# 2026-12-14 23:02:21 by RouterOS 7.24.6\n${running}${RouterOsExport.END}\n`;
    if (command === "/user export")
        return `# 2026-12-14 23:02:21 by RouterOS 7.24.6\n#\n${groupsPrinted}\n${usersPrinted}\n${aaaPrinted}\n`;
    return "";
});

let device: Device;

beforeAll(async () => {
    process.env.ROUTER_PASSWORD = FakeSshDevice.PASSWORD;
    device = { ...withUsers, connection: { host: "127.0.0.1", user: "operator", port: await fake.listen() } };
});

afterAll(() => {
    delete process.env.ROUTER_PASSWORD;
    fake.close();
});

test("a read takes each users' menu once, from the export or from /user export, and plans nothing", async () => {
    const read = await platform.read(device, [device]);

    expect(read.match(/^\/user group$/gm)).toHaveLength(1);
    expect(read.match(/^\/user aaa$/gm)).toHaveLength(1);
    expect(read).toContain("add group=circuit-operator name=noc");
    const plan = platform.plan(platform.render(device), read, options);
    expect(plan.problems).toEqual([]);
    expect(plan.steps).toEqual([]);
});
