import { EventEmitter } from "node:events";
import { expect, test } from "bun:test";
import { FortiOsCli } from "../../src/platforms/fortios/cli";

class FakeChannel extends EventEmitter {
    readonly written: string[] = [];

    constructor(private readonly reply: (data: string) => string | undefined) {
        super();
    }

    write(data: string): void {
        this.written.push(data);
        const reply = this.reply(data);
        if (reply !== undefined) queueMicrotask(() => this.emit("data", Buffer.from(reply)));
    }
}

const cliOf = (replies: Record<string, string>) => {
    const channel = new FakeChannel((data) => replies[data]);
    return { channel, cli: new FortiOsCli(channel) };
};

test("the output of a command has no echo, no prompt, and no page stops", async () => {
    const { channel, cli } = cliOf({
        "show system dns\n": "show system dns\r\nconfig system dns\r\n--More-- ",
        " ": "\r         \r    set primary 192.0.2.53\r\nend\r\n\r\nfw-01 # ",
    });

    expect(await cli.run("show system dns")).toBe("config system dns\n    set primary 192.0.2.53\nend\n");
    expect(channel.written).toEqual(["show system dns\n", " "]);
    expect(cli.prompt).toBe("fw-01 # ");
});

test("Circuit accepts the login banner before the first prompt", async () => {
    const { channel, cli } = cliOf({ a: "a\r\nfw-01 # " });
    const ready = cli.ready();
    channel.emit("data", Buffer.from("Authorized users only\r\n(Press 'a' to accept):"));
    await ready;

    expect(channel.written).toEqual(["a"]);
    expect(cli.prompt).toBe("fw-01 # ");
});

test("a question of the device is a prompt, and Circuit replies with one character", async () => {
    const { channel, cli } = cliOf({ "set opmode nat\n": "set opmode nat\r\nDo you want to continue? (y/n)", n: "n\r\nfw-01 # " });

    await cli.run("set opmode nat");
    expect(FortiOsCli.QUESTION.test(cli.prompt)).toBe(true);
    await cli.answer("n");
    expect(channel.written.at(-1)).toBe("n");
    expect(cli.prompt).toBe("fw-01 # ");
});

test("when the device shows its login prompt or closes the channel, the command is an error", async () => {
    const { cli } = cliOf({ "get system status\n": "get system status\r\nfw-01 login: " });
    await expect(cli.run("get system status")).rejects.toThrow("The device closed the session.");

    const closed = cliOf({});
    const run = closed.cli.run("get system status");
    closed.channel.emit("close");
    await expect(run).rejects.toThrow("The device closed the session.");
});

test("when the device shows no prompt in time, the error gives the last text of the device", async () => {
    const { cli } = cliOf({ "get system status\n": "get system status\r\nVersion: " });

    await expect(cli.run("get system status", 20)).rejects.toThrow(
        "The device showed no prompt in 0.02 seconds: get system status\nVersion: "
    );
});
