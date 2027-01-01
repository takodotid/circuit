import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { Secrets } from "../../src/core/secrets";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { AdapterPlan } from "../../src/platforms/adapter-plan";
import type { Platform } from "../../src/platforms/platform";
import { ConsoleShell } from "../../src/transport/console";
import { Ssh } from "../../src/transport/ssh";
import { Fixtures } from "../fixtures";
import { FakeSshDevice } from "./fake-ssh";

const OPTIONS = { secrets: false, rollback: 10 };
const SHORT_WAIT_MS = 50;

let platform: Platform;
let device: Device;
let config = "";
let version = "FRRouting 8.4.4 (rs-01)";

const server = new FakeSshDevice(
    "operator",
    (command) => {
        if (command === "show version") return `${version}\r\n`;
        if (command === "show running-config") return config.replaceAll("\n", "\r\n");
        return command.startsWith("show ") || command === "terminal length 0" ? "" : "% Unknown command.\r\n";
    },
    { banner: "\r\nrs-01# ", prompt: () => "rs-01# " }
);

const waits = [
    spyOn(Secrets, "valueOf").mockReturnValue(FakeSshDevice.PASSWORD),
    spyOn(Ssh, "retrying").mockImplementation((login) => login()),
];
const settle = ConsoleShell.SETTLE;

beforeAll(async () => {
    Object.assign(ConsoleShell, { SETTLE: SHORT_WAIT_MS });
    const written = (await Fixtures.example("route-server"))["rs-01"]!;
    platform = Platforms.get("frr");
    device = { ...written, connection: { ...written.connection, host: "127.0.0.1", port: await server.listen() } };
});
afterAll(() => {
    Object.assign(ConsoleShell, { SETTLE: settle });
    for (const wait of waits) wait.mockRestore();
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
        expect(server.shellLines.slice(0, 3)).toEqual(["terminal length 0", "show version", "show running-config"]);
    });

    test("stops when the device has a different version", async () => {
        version = "FRRouting 10.1 (rs-01)";
        const failure = await platform.read(device, [device]).catch((error: Error) => error.message);
        version = "FRRouting 8.4.4 (rs-01)";
        expect(failure).toBe("rs-01 is not FRRouting 8.4, or has a different version. It replied to show version: FRRouting 10.1 (rs-01)");
    });

    test("stops when the device rejects the command that reads the config", async () => {
        config = "% Command incomplete.\n";
        await expect(platform.read(device, [device])).rejects.toThrow("show running-config\n    The device replied: % Command incomplete.");
    });

    test("gives a session for circuit exec", async () => {
        const session = await platform.session(device);
        expect(await session.run("show version")).toBe(version);
        session.close();
    });
});

test("circuit exec sends only the read-only commands, and does not send a second command", () => {
    expect(
        ["show bgp summary", "configure terminal", "show version; configure terminal", "show version\nconfigure", "show ?"].map((each) =>
            platform.readOnly(each)
        )
    ).toEqual([true, false, false, false, false]);
});

test("circuit apply is not available for an adapter", async () => {
    expect(platform.canApply).toBe(false);
    await expect(platform.apply(device, [device], { steps: [], problems: [] }, OPTIONS)).rejects.toThrow("Circuit cannot apply the config");
});
