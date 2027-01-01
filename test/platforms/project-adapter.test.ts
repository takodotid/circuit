import { afterAll, beforeAll, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { adapter } from "../../src/config/adapter";
import { Secrets } from "../../src/core/secrets";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { AdapterPlan } from "../../src/platforms/adapter-plan";
import type { ApplyOptions, Plan, Platform } from "../../src/platforms/platform";
import { ProjectPlatform } from "../../src/platforms/project-platform";
import { ConsoleShell } from "../../src/transport/console";
import { Ssh } from "../../src/transport/ssh";
import { Fixtures } from "../fixtures";
import { FakeSshDevice } from "./fake-ssh";

const OPTIONS = { secrets: false, rollback: 10 };
const SHORT_WAIT_MS = 50;
const HOUR_MS = 3_600_000;

let platform: Platform;
let device: Device;
let config = "";
let version = "FRRouting 8.4.4 (rs-01)";

const BASH = "operator@rs-01:~$ ";
const READ = 'vtysh -c "show running-config"';
const VERSION = 'vtysh -c "show version"';
const ARM = /^sudo systemd-run /;
let prompt = BASH;
let refused: RegExp | undefined;
let slow: RegExp | undefined;

const prompts: Readonly<Record<string, string>> = { vtysh: "rs-01# ", "configure terminal": "rs-01(config)# ", end: "rs-01# " };

function answer(command: string): string {
    prompt = prompts[command] ?? prompt;
    if (command === "exit" && prompt === "rs-01# ") prompt = BASH;
    if (slow?.test(command)) setSystemTime(Date.now() + HOUR_MS);
    if (refused?.test(command)) return `% Unknown command: ${command}\r\n`;
    if (command === VERSION) return `${version}\r\n`;
    return command === READ ? config.replaceAll("\n", "\r\n") : "";
}

const server = new FakeSshDevice("operator", answer, { banner: `\r\n\u001b[?2004h${BASH}`, prompt: () => prompt });

const valueOf = Secrets.valueOf.bind(Secrets);
process.env.LAB_PASSWORD = FakeSshDevice.PASSWORD;
const secretValue = spyOn(Secrets, "valueOf").mockImplementation(() => valueOf("LAB_PASSWORD"));
const login = spyOn(Ssh, "retrying").mockImplementation((open) => open());
const settle = ConsoleShell.SETTLE;

beforeAll(async () => {
    Object.assign(ConsoleShell, { SETTLE: SHORT_WAIT_MS });
    const written = (await Fixtures.example("route-server"))["rs-01"]!;
    platform = Platforms.get("frr");
    device = { ...written, connection: { ...written.connection, host: "127.0.0.1", port: await server.listen() } };
});
afterAll(() => {
    Object.assign(ConsoleShell, { SETTLE: settle });
    secretValue.mockRestore();
    login.mockRestore();
    delete process.env.LAB_PASSWORD;
    server.close();
});

/** The config as FRR prints it, with the values of the passwords. */
const printed = (text: string) =>
    ["Building configuration...", "", "Current configuration:", "!", "frr version 8.4.4", "frr defaults traditional", text, "end", ""]
        .join("\n")
        .replace(/<secret:\w+>/g, "lab-password");

const planOf = (change: (text: string) => string, experimental = false) =>
    platform.plan(platform.render(device), change(platform.scrubOutput!(printed(platform.render(device)))), {
        ...OPTIONS,
        ...(experimental ? { experimental } : {}),
    });

describe("the plan of an adapter", () => {
    test("is empty when the device has the config", () => {
        expect(planOf((text) => text)).toEqual({ steps: [], problems: [] });
    });

    test("removes a line that the adapter knows, and adds a missing line, in the block of the line", () => {
        const plan = planOf((text) =>
            text
                .replace("  neighbor 203.0.113.11 activate", "  neighbor 203.0.113.99 activate")
                .replace("ip prefix-list google seq 10 permit 198.51.100.0/24 le 32", "ip prefix-list old seq 10 permit 192.0.2.0/24")
        );
        expect(plan.problems).toEqual([]);
        expect(plan.steps.map(({ send }) => send)).toEqual([
            ["no ip prefix-list old seq 10 permit 192.0.2.0/24", "ip prefix-list google seq 10 permit 198.51.100.0/24 le 32"],
            [
                "router bgp 64500",
                "address-family ipv4 unicast",
                "no neighbor 203.0.113.99 activate",
                "neighbor 203.0.113.11 activate",
                "exit",
                "exit",
            ],
        ]);
    });

    test("replaces a setting with one value (the AS of Cloudflare), and does not remove it first", () => {
        const plan = planOf((text) => text.replace("neighbor 203.0.113.11 remote-as 13335", "neighbor 203.0.113.11 remote-as 64511"));
        expect(plan.steps.map(({ show }) => show)).toEqual([["+ neighbor 203.0.113.11 remote-as 13335"]]);
    });

    test("removes `no` from a line that starts with it", () => {
        const plan = platform.plan(
            "router bgp 64500\n bgp router-id 192.0.2.1\n",
            "router bgp 64500\n bgp router-id 192.0.2.1\n no bgp default ipv4-unicast\n",
            OPTIONS
        );
        expect(plan.steps.map(({ send }) => send)).toEqual([["router bgp 64500", "bgp default ipv4-unicast", "exit"]]);
    });

    test("removes a line with a secret, and the command does not contain the secret", () => {
        const password = " neighbor 203.0.113.9 password lab-password\n";
        const plan = planOf((text) => text.replace(" address-family", `${password} address-family`));
        expect(plan.steps.map(({ send }) => send)).toEqual([["router bgp 64500", "no neighbor 203.0.113.9 password", "exit"]]);
    });

    test("stops if the command that removes a line contains a secret", () => {
        const plans = new AdapterPlan("lab", { known: [/^snmp-server /] }, [/^snmp-server community /]);
        expect(plans.of("", "snmp-server community <redacted> ro\n", OPTIONS).problems).toEqual([
            "The adapter lab cannot send this command, because it has no value for the secret: no snmp-server community <redacted> ro. In plan.undo, give a command without the secret.",
        ]);
    });

    test("removes a top-level line last, because a different block can use it", () => {
        const plan = planOf((text) =>
            `${text}route-map old permit 10\nexit\n`.replace(
                "router bgp 64500\n",
                "router bgp 64500\n neighbor 203.0.113.9 remote-as 64511\n"
            )
        );
        expect(plan.steps.map(({ send }) => send)).toEqual([
            ["router bgp 64500", "no neighbor 203.0.113.9 remote-as 64511", "exit"],
            ["no route-map old permit 10"],
        ]);
    });

    test("stops at a line that the adapter does not know, and shows its block", () => {
        const plan = planOf((text) => text.replace(" no bgp default ipv4-unicast", " no bgp default ipv4-unicast\n timers bgp 3 9"));
        expect(plan.steps).toEqual([]);
        expect(plan.problems).toEqual([
            "The adapter frr does not know these lines of the device:\n    router bgp 64500 > timers bgp 3 9\n  Write them in the config. If Circuit can remove them, add them to plan.known. To keep them on the device, add --experimental.",
        ]);
    });

    test("with --experimental, keeps an unknown line and the block that contains it", () => {
        const plan = planOf(
            (text) =>
                `${text}router bgp 64501\n neighbor 192.0.2.9 remote-as 64511\n timers bgp 3 9\nexit\nline vty\n exec-timeout 5 0\nexit\n`,
            true
        );
        expect(plan).toEqual({
            steps: [
                {
                    title: "These lines stay on the device",
                    show: ["line vty", "router bgp 64501 > timers bgp 3 9"],
                    send: [],
                },
            ],
            problems: [],
        });
    });

    test("with --secrets, sends each line with a secret again", () => {
        const text = platform.scrubOutput!(printed(platform.render(device)));
        const sent = platform.plan(platform.render(device), text, { ...OPTIONS, secrets: true }).steps.flatMap(({ show }) => show);
        expect(sent).toEqual([
            "+ neighbor 203.0.113.11 password <secret:CLOUDFLARE_BGP_PASSWORD>",
            "+ neighbor 203.0.113.12 password <secret:GOOGLE_BGP_PASSWORD>",
        ]);
    });
});

describe("through SSH, an adapter", () => {
    test("reads the config and removes its secrets", async () => {
        config = printed(platform.render(device));
        const live = await platform.read(device, [device]);

        expect(live).toContain(" neighbor 203.0.113.11 password <redacted>");
        expect(live).not.toContain("lab-password");
        expect(platform.plan(platform.render(device), live, OPTIONS)).toEqual({ steps: [], problems: [] });
        expect(server.shellLines).toEqual([VERSION, READ]);
    });

    test("stops when the device has a different version", async () => {
        version = "FRRouting 10.1 (rs-01)";
        const failure = await platform.read(device, [device]).catch((error: Error) => error.message);
        version = "FRRouting 8.4.4 (rs-01)";
        expect(failure).toBe(`rs-01 is not FRRouting 8.4, or has a different version. It replied to ${VERSION}: FRRouting 10.1 (rs-01)`);
    });

    test("stops when the device rejects the command that reads the config", async () => {
        config = "% Command incomplete.\n";
        await expect(platform.read(device, [device])).rejects.toThrow(`${READ}\n    The device replied: % Command incomplete.`);
    });

    test("gives a session for circuit exec", async () => {
        const session = await platform.session(device);
        expect(await session.run(VERSION)).toBe(version);
        session.close();
    });
});

test("circuit exec sends only the read-only commands, and does not send a second command", () => {
    const readOnly = (command: string) => platform.readOnly(command);
    expect(readOnly('vtysh -c "show bgp summary"')).toBe(true);
    expect(
        ["vtysh", `${VERSION}; reboot`, `${VERSION}\nreboot`, `${VERSION} > file`, 'vtysh -c "show $(reboot)"'].filter(readOnly)
    ).toEqual([]);
});

describe("apply of an adapter", () => {
    const plan: Plan = {
        steps: [{ title: "", show: [], send: ["router bgp 64500", "neighbor 203.0.113.11 password <secret:KEY>", "exit"] }],
        problems: [],
    };
    const apply = async (target: Platform = platform, options: Partial<ApplyOptions> = {}): Promise<string> => {
        server.shellLines.length = 0;
        prompt = BASH;
        const result = await target.apply(device, [device], plan, { ...OPTIONS, ...options }).then(
            () => "applied",
            (error: Error) => error.message
        );
        setSystemTime();
        refused = undefined;
        slow = undefined;
        return result;
    };
    const before = [
        "sudo systemd-run --unit=circuit-rollback --on-active=10m --timer-property=AccuracySec=1s systemctl restart frr",
        'sudo vtysh -c "write memory"',
    ];
    const changes = [
        "vtysh",
        "configure terminal",
        "router bgp 64500",
        `neighbor 203.0.113.11 password ${FakeSshDevice.PASSWORD}`,
        "exit",
        "end",
        "exit",
    ];
    const after = ["sudo systemctl stop circuit-rollback.timer", 'sudo vtysh -c "write memory"'];

    const withoutRollback = new ProjectPlatform(
        adapter({
            name: "lab",
            os: "FRRouting 8.4",
            models: {},
            cli: { prompt: /[#$] $/, identify: { command: VERSION, answer: /8\.4/ }, refused: /^% /m, read_only: /^show$/ },
            read: READ,
            secrets: [/^neighbor \S+ password /],
            plan: { known: [] },
            apply: { enter: ["configure terminal"], leave: ["end"], save: ["write memory"] },
            render: () => "",
        })
    );

    test("arms the rollback, sends the changes, logs in again, disarms the rollback, and saves the config", async () => {
        expect(await apply()).toBe("applied");
        expect(server.shellLines).toEqual([VERSION, ...before, ...changes, VERSION, ...after]);
    });

    test("stops at a rejected command, does not disarm the rollback, and does not show the secret", async () => {
        refused = /password/;
        const failure = await apply();
        expect(failure).toStartWith("neighbor 203.0.113.11 password <secret:KEY>\n    The device replied: % Unknown command");
        expect(failure).toEndWith("\n  If the rollback is armed, the device loads the previous config after 10 minute(s).");
        expect(failure).not.toContain(FakeSshDevice.PASSWORD);
        expect(server.shellLines).not.toContain(after[0]!);
    });

    test("sends no change if the device rejects the rollback", async () => {
        refused = ARM;
        expect(await apply()).toContain("The device replied: % Unknown command");
        expect(server.shellLines).toEqual([VERSION, before[0]!]);
    });

    test("does not disarm the rollback if a new login is not possible", async () => {
        login.mockRejectedValueOnce(new Error("connect ETIMEDOUT"));
        expect(await apply()).toBe(
            "connect ETIMEDOUT\n  If the rollback is armed, the device loads the previous config after 10 minute(s)."
        );
        expect(server.shellLines).not.toContain(after[0]!);
    });

    test.each([
        ["before a change", /^router bgp/],
        ["before the new login", /^end$/],
    ])("stops if the time of the rollback ends %s", async (_, command) => {
        slow = command;
        expect(await apply()).toStartWith("The changes needed more than 10 minute(s), and the rollback of the device started.");
        expect(server.shellLines).not.toContain(after[0]!);
    });

    test("tells the user that the device has the changes if it does not save them", async () => {
        refused = /^write memory$/;
        expect(await apply(withoutRollback, { experimental: true })).toStartWith(
            "The device has the changes, but it did not save them: write memory\n"
        );
    });

    test("without a rollback, needs --experimental", async () => {
        expect(await apply(withoutRollback)).toStartWith("rs-01: The adapter lab has no rollback.");
        expect(server.shellLines).toEqual([]);

        expect(await apply(withoutRollback, { experimental: true })).toBe("applied");
        expect(server.shellLines).toEqual([VERSION, "configure terminal", ...changes.slice(2, 5), "end", VERSION, "write memory"]);

        refused = /^router/;
        expect(await apply(withoutRollback, { experimental: true })).toEndWith(
            "The device has no rollback, thus it can have a part of the changes. Run `circuit diff` to see them."
        );
    });

    test("does not connect if the CLI cannot accept a secret", async () => {
        secretValue.mockReturnValueOnce("what?");
        expect(await apply()).toStartWith("The secret KEY contains a ? or a control character");
        expect(server.shellLines).toEqual([]);
    });
});
