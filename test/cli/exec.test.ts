import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { Platforms } from "../../src/platforms";
import { circuit, copyOf, removeFolders } from "./terminal";

const SECOND_MS = 1000;

let sent: string[] = [];
let answer: (command: string) => string = () => "";
const close = mock(() => {});

beforeEach(() => {
    sent = [];
    answer = (command) => `answer of ${command}\r\n`;
    close.mockClear();
    const run = async (command: string) => {
        sent.push(command);
        return answer(command);
    };
    for (const name of ["routeros", "fortios"] as const) spyOn(Platforms.get(name), "session").mockResolvedValue({ run, close });
});
afterEach(() => mock.restore());
afterAll(removeFolders);

test("exec prints the output of each command, and closes the connection", async () => {
    const { output, exitCode } = await circuit(copyOf("single-site"), ["exec", "router", "/ip address print", "/ip route print"]);
    expect(output).toMatch(
        />>> \/ip address print {2}\(\d\.\ds\)\nanswer of \/ip address print\n\n>>> \/ip route print {2}\(\d\.\ds\)\nanswer of \/ip route print\n\n$/
    );
    expect(exitCode).toBe(0);
    expect(close).toHaveBeenCalledTimes(1);
});

test("`--file` adds each line of a file, but not the comments and the empty lines", async () => {
    const folder = copyOf("single-site", { "commands.txt": "# addresses\r\n/ip address print\r\n\r\n  /ip route print  \r\n" });
    await circuit(folder, ["exec", "router", "/system resource print", "--file", "commands.txt"]);
    expect(sent).toEqual(["/system resource print", "/ip address print", "/ip route print"]);
});

test("without a command, exec shows a prompt in a terminal, and an error in a script", async () => {
    const terminal = await circuit(copyOf("single-site"), ["exec"], { answers: ["router", " ", "/ip address print"] });
    expect(terminal.output).toContain("? Type a command.\nType a command.\n? Type a command.\n");
    expect(sent).toEqual(["/ip address print"]);

    const script = await circuit(copyOf("single-site"), ["exec", "router"]);
    expect(script.output).toContain("Give a command, or a file with `--file`.");
    expect(script.exitCode).toBe(1);
});

test("exec sends no command if one of them makes a change", async () => {
    const { output, exitCode } = await circuit(copyOf("single-site"), ["exec", "router", "/ip address print", "/system reboot"]);
    expect(output).toEndWith("To make a change, use `circuit apply`.\n  /system reboot\n");
    expect(exitCode).toBe(1);
    expect(sent).toEqual([]);
});

test("exec shows that a command stopped at the limit of the time", async () => {
    let now = Date.now();
    spyOn(Date, "now").mockImplementation(() => now);
    answer = () => {
        now += 2 * SECOND_MS;
        return "a part of the output";
    };
    const { output, exitCode } = await circuit(copyOf("single-site"), ["exec", "router", "/ip route print", "--timeout", "2"]);
    expect(output).toEndWith(">>> /ip route print  (2.0s)\na part of the output\n(stopped at the limit of 2 seconds)\n\n");
    expect(exitCode).toBe(0);
});

test("on a FortiGate without VDOMs, exec rejects `--vdom` and `--global`", async () => {
    for (const context of [["--vdom", "root"], ["--global"]]) {
        const { output, exitCode } = await circuit(copyOf("backbone"), ["exec", "core-02", "get system status", ...context]);
        expect(output).toContain("The config of core-02 has no system.vdoms.");
        expect(exitCode).toBe(1);
    }
    expect(sent).toEqual([]);
});
