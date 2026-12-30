import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { RaisecomRos } from "../../src/platforms/raisecom-ros/index";
import { SerialConsole } from "../../src/transport/console";
import { Ssh } from "../../src/transport/ssh";
import { Fixtures } from "../fixtures";
import { FakeSshDevice } from "./fake-ssh";

const coreSwitch = Fixtures.device("platforms--example-core-switch");
const platform = Platforms.get("raisecom-ros");
let device: Device;

const fake = new FakeSshDevice(
    "operator",
    (command) => {
        if (command === "show version") return "Raisecom Operating System Software\r\nROS Version 6.5.2\r\n";
        if (command !== "show running-config") return "";

        const config = `!ROS version 6.5.2\r\n!System up time: 3 days\r\n${platform
            .render(device)
            .replace(/<secret:[^>]+>/g, "stored-value")
            .replace(/\n/g, "\r\n")}`;
        const half = Math.floor(config.length / 2);

        return {
            parts: [
                { text: config.slice(0, half), after: 0 },
                { text: config.slice(half), after: 8000 },
            ],
        };
    },
    {
        banner: "\r\nexample-core-switch#",
        prompt: () => "\r\nexample-core-switch#",
    }
);

const tooFast = new FakeSshDevice(
    "operator",
    (command) => {
        if (command === "show version") return "Raisecom Operating System Software\r\nROS Version 6.5.2\r\n";
        return command.startsWith("rate-limit egress cir 100000000") ? "Exceed the actual bandwidth of the interface.\r\n" : "";
    },
    {
        banner: "\r\nexample-core-switch#",
        prompt: () => "\r\nexample-core-switch(config)#",
    }
);
let tooFastPort = 0;

beforeAll(async () => {
    process.env.EXAMPLE_OPERATOR_PASSWORD = FakeSshDevice.PASSWORD;
    device = { ...coreSwitch, connection: { host: "127.0.0.1", port: await fake.listen(), user: "operator" } };
    tooFastPort = await tooFast.listen();
});

afterAll(() => {
    delete process.env.EXAMPLE_OPERATOR_PASSWORD;
    fake.close();
    tooFast.close();
});

test("a read through SSH makes sure that the device is ROS, disables its page stops, and waits for the full configuration", async () => {
    const current = await platform.read(device, [device]);

    expect(fake.commands).toEqual(["show version", "terminal page-break disable", "show running-config"]);
    expect(current).not.toContain("System up time");
    expect(current.trim().split("\n")).toHaveLength(platform.render(device).trim().split("\n").length + 1);
}, 60_000);

test("a rate above the port speed stops the apply, also when the answer of the switch has no error word", async () => {
    const target: Device = { ...coreSwitch, connection: { host: "127.0.0.1", port: tooFastPort, user: "operator" } };
    const send = ["interface tengigabitethernet 1/3/12", "rate-limit egress cir 100000000", "exit"];
    const plan = { steps: [{ title: "interface tengigabitethernet 1/3/12", show: [], send }], problems: [] };

    await expect(platform.apply(target, [target], plan, { secrets: false, rollback: 0 })).rejects.toThrow(
        "Exceed the actual bandwidth of the interface."
    );
}, 60_000);

const SHORT_WAITS = {
    DRAIN_SETTLE_MS: 50,
    SETTLE_MS: 50,
    VERSION_SETTLE_MS: 50,
    LINE_SETTLE_MS: 50,
    WRITE_SETTLE_MS: 50,
    DUMP_QUIET_MS: 300,
    COMMAND_TIMEOUT_MS: 1000,
    LOGIN_TIMEOUT_MS: 300,
};

async function onSwitch<T>(
    answer: (command: string) => string,
    use: (target: Device, fake: FakeSshDevice) => Promise<T>,
    prompt = () => "\r\nexample-core-switch#",
    banner = "\r\nexample-core-switch#"
): Promise<T> {
    const waits = Object.fromEntries(Object.keys(SHORT_WAITS).map((name) => [name, Reflect.get(RaisecomRos, name)]));
    const version = "Raisecom Operating System Software\r\nROS Version 6.5.2\r\n";
    const switchOf = new FakeSshDevice("operator", (command) => answer(command) || (command === "show version" ? version : ""), {
        banner,
        prompt,
    });
    const port = await switchOf.listen();
    Object.assign(RaisecomRos, SHORT_WAITS);

    try {
        return await use({ ...coreSwitch, connection: { host: "127.0.0.1", port, user: "operator" } }, switchOf);
    } finally {
        Object.assign(RaisecomRos, waits);
        switchOf.close();
    }
}

const applied = (target: Device, send: string[]) =>
    platform.apply(target, [target], { steps: [{ title: "proof", show: [], send }], problems: [] }, { secrets: false, rollback: 0 });

test("Circuit reads a configuration without a prompt at its end again, and stops after three times", async () => {
    let dumps = 0;
    let ended = true;
    const readWith = (cutDumps: number) => {
        dumps = 0;
        const answer = (command: string) => {
            const dumping = command === "show running-config";
            if (dumping) dumps++;
            ended = !dumping || dumps > cutDumps;
            return dumping ? `!ROS version 6.5.2\r\nhostname ${ended ? "full" : "cut"}\r\n` : "";
        };
        return onSwitch(
            answer,
            (target) => platform.read(target, [target]).catch((error: Error) => error.message),
            () => (ended ? "\r\nexample-core-switch#" : "")
        );
    };

    expect(await readWith(2)).toContain("hostname full");
    expect(dumps).toBe(3);
    expect(await readWith(3)).toBe("example-core-switch sent only a part of its configuration three times");
    expect(dumps).toBe(3);
}, 60_000);

test("Circuit does not use a device that does not reply as ROS", async () => {
    const other = (command: string) => (command === "show version" ? "Arista EOS\r\n" : "");

    await onSwitch(other, async (target, fake) => {
        await expect(platform.read(target, [target])).rejects.toThrow("example-core-switch did not reply as ROS");
        expect(fake.commands).toEqual(["show version"]);
    });
}, 60_000);

test("after a rejected command, Circuit binds the access-lists that the plan released", async () => {
    const rejected = (command: string) => (command === "rule 10 permit ip bad any" ? "% Invalid input\r\n" : "");

    await onSwitch(rejected, async (target, fake) => {
        const send = ["no telnet access-list 1002", "telnet access-list 1002", "no ssh2 access-list 1000", "rule 10 permit ip bad any"];
        await expect(applied(target, send)).rejects.toThrow("The device replied:");
        expect(fake.commands.slice(-3)).toEqual(["end", "config", "ssh2 access-list 1000"]);
    });
}, 60_000);

test("Circuit sends y when the switch shows a question, and does not send it after `Set successfully`", async () => {
    const asked = (command: string) => {
        if (command === "portswitch") return "Please input 'y' to confirm\r\n";
        return command === "switchport mode trunk" ? "Set successfully\r\n" : "";
    };

    await onSwitch(asked, async (target, fake) => {
        await applied(target, ["portswitch", "switchport mode trunk", "exit"]);
        expect(fake.commands).toEqual([
            "show version",
            "terminal page-break disable",
            "config",
            "portswitch",
            "y",
            "switchport mode trunk",
            "exit",
            "exit",
            "show version",
            "terminal page-break disable",
            "write",
        ]);
    });
}, 60_000);

test.each([
    "IP address overlaps with configured interface.",
    "Malformed community-list value.",
    "Parameter is error.",
    "Route target is illegality.",
    "Conflict with previous rule of current ACL.",
    "Acl name has existed.",
    "Please delete the static bind of the pool",
    "Insertion failed - prefix-list entry exists.",
    "The neighbor already exists in AS 64496",
    "This interface does not support this command.",
    "Map is being used.",
])(
    "the answer %p stops the apply, and Circuit does not write the configuration",
    async (answer) => {
        const rejecting = (command: string) => (command === "proof" ? `${answer}\r\n` : "");

        await onSwitch(rejecting, async (target, fake) => {
            await expect(applied(target, ["proof"])).rejects.toThrow(answer);
            expect(fake.commands).not.toContain("write");
        });
    },
    60_000
);

test("a health check of a device without BGP neighbors does not log in", async () => {
    await onSwitch(
        () => "",
        async (target, fake) => {
            await platform.health?.({ ...target, routing: { ...target.routing, bgp: undefined } }, { steps: [], problems: [] });
            expect(fake.commands).toEqual([]);
        }
    );
}, 60_000);

const SUMMARY = (state: string) =>
    [
        "Neighbor                                  V         AS MsgRcvd MsgSent  InQ OutQ Up/Down  State/PfxRcd",
        ` 192.0.2.2                                4      64496      15      12    0    0 00:05:12        ${state}`,
        "",
    ].join("\r\n");
const withNeighbor = (target: Device): Device => ({
    ...target,
    routing: { ...target.routing, bgp: { asn: 64500, neighbors: { transit: { address: "192.0.2.2", remote_as: 64496 } } } },
});

test("a health check finds a BGP session that does not come back after an apply", async () => {
    let state = "3";
    const answer = (command: string) => (command === "show ip bgp summary" ? SUMMARY(state) : "");

    await onSwitch(answer, async (target) => {
        const plan = { steps: [], problems: [] };
        const check = () => platform.health!(withNeighbor(target), plan, { bgp: { seconds: 0.1, every: 0.05 } });

        expect(await (await check()).run()).toEqual([]);

        const health = await check();
        state = "Active";
        expect(await health.run()).toEqual([
            "BGP session transit was established before the apply and is not 0.1 s after it (Active). Look with: circuit bgp example-core-switch",
        ]);
        expect(await (await check()).run()).toEqual([]);
    });
}, 60_000);

test("Circuit reads the LLDP neighbors of the switch", async () => {
    const remotes = [
        "hundredgige1/1/4 has  1 remotes:",
        "Remote 1",
        "ChassisId:                    0200.0000.0100",
        "PortId:                       520",
        "SysName:                      tor-1",
        "",
    ].join("\r\n");

    await onSwitch(
        (command) => (command === "show lldp remote detail" ? remotes : ""),
        async (target) => {
            expect(await platform.neighbors!(target, [target])).toEqual([{ port: "100g-4", system: "tor-1", remote_port: "520" }]);
        }
    );
}, 60_000);

test("Circuit does not use a device that shows no prompt after the login", async () => {
    await onSwitch(
        () => "",
        async (target, fake) => {
            await expect(platform.read(target, [target])).rejects.toThrow("example-core-switch did not reply as ROS");
            expect(fake.commands).toEqual([]);
        },
        undefined,
        "\r\nPlease wait"
    );
}, 60_000);

test("when the second login fails, Circuit does not write the configuration, and tells the user to use the console", async () => {
    const pause = Ssh.loginPauseMs;
    let applying = false;
    const locked = (command: string) => {
        if (command === "proof") applying = true;
        return applying && command === "show version" ? "Login locked\r\n" : "";
    };
    Ssh.loginPauseMs = 1;

    try {
        await onSwitch(locked, async (target, fake) => {
            await expect(applied(target, ["proof"])).rejects.toThrow(
                "Circuit applied the plan, but could not log in again. It did not write the configuration, thus a reboot restores the previous one. Use the console to correct the device."
            );
            expect(fake.commands).not.toContain("write");
        });
    } finally {
        Ssh.loginPauseMs = pause;
    }
}, 60_000);

test("Circuit applies a plan through the console, and logs out and in again before it writes the configuration", async () => {
    const written: string[] = [];
    const listeners = new Set<(chunk: Buffer) => void>();
    const answers: Record<string, string> = {
        "operator\n": "\r\nPassword: ",
        "exit\n": "\r\nexample-core-switch login: ",
        "show version\n": "Raisecom Operating System Software\r\nROS Version 6.5.2\r\nexample-core-switch#",
    };
    const channel = {
        write: (line: string) => {
            written.push(line);
            const blank = written.length === 1 ? "\r\nexample-core-switch login: " : "\r\nexample-core-switch#";
            const answer = answers[line] ?? blank;
            setTimeout(() => listeners.forEach((listener) => listener(Buffer.from(answer))), 1);
            return true;
        },
        on: (_event: string, listener: (chunk: Buffer) => void) => listeners.add(listener),
        removeListener: (_event: string, listener: (chunk: Buffer) => void) => listeners.delete(listener),
    };
    let closed = 0;
    const opening = spyOn(SerialConsole, "open").mockResolvedValue({
        channel: channel as never,
        close: async () => {
            closed++;
        },
    });
    const waits = Object.fromEntries(["SILENCE_MS", "LOGIN_SILENCE_MS"].map((name) => [name, Reflect.get(SerialConsole, name)]));
    const switchWaits = Object.fromEntries(Object.keys(SHORT_WAITS).map((name) => [name, Reflect.get(RaisecomRos, name)]));
    Object.assign(SerialConsole, { SILENCE_MS: 20, LOGIN_SILENCE_MS: 20 });
    Object.assign(RaisecomRos, SHORT_WAITS);

    try {
        const port = { port: "/dev/ttyUSB0", baud: 9600 };
        const target = { ...coreSwitch, connection: { user: "operator", console: port } } as Device;
        const plan = { steps: [{ title: "proof", show: [], send: ["vlan 10"] }], problems: [] };
        await platform.apply(target, [target], plan, { secrets: false, rollback: 0, console: true } as never);

        const login = ["operator\n", `${FakeSshDevice.PASSWORD}\n`];
        const start = written.indexOf("config\n");
        expect(written.slice(0, start)).toEqual(["\n", ...login, "show version\n", "terminal page-break disable\n"]);
        expect(written.slice(start)).toEqual([
            "config\n",
            "vlan 10\n",
            "exit\n",
            "\n",
            "exit\n",
            ...login,
            "terminal page-break disable\n",
            "write\n",
            "exit\n",
        ]);
        expect(closed).toBe(1);

        written.length = 0;
        answers[`${FakeSshDevice.PASSWORD}\n`] = "\r\nLogin incorrect\r\nexample-core-switch login: ";
        await expect(platform.read(target, [target], { console: true })).rejects.toThrow("the console rejected the login of operator");
        expect(closed).toBe(2);
    } finally {
        opening.mockRestore();
        Object.assign(SerialConsole, waits);
        Object.assign(RaisecomRos, switchWaits);
    }
}, 60_000);
