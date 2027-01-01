import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";

export type FakeCli = {
    login: string;
    prompt: string;
    logout: string;
    answers: Readonly<Record<string, string>>;
    prompts?: Readonly<Record<string, string>>;
    enable?: { command: string; password: string; prompt: string };
};

const DEVICE = `import json, os, pty, sys, tty
cli, password = json.loads(sys.argv[1]), sys.argv[2]
main, port = pty.openpty()
tty.setraw(port)
print(os.ttyname(port), flush=True)
state, prompt = "login", cli["prompt"]

def show(text):
    os.write(main, text.replace("\\n", "\\r\\n").encode())

def line():
    text = ""
    while (character := os.read(main, 1).decode()) != "\\r":
        text += character
    return text

while True:
    text = line()
    print("> " + ("password" if state in ("password", "enable") else text), flush=True)
    if state == "login":
        state = "password" if text else state
        show(text + "\\nPassword: " if text else "\\n" + cli["login"])
    elif state == "password":
        state = "shell" if text == password else "login"
        prompt = cli["prompt"]
        show("\\n" + prompt if text == password else "\\nLogin incorrect\\n" + cli["login"])
    elif state == "enable":
        state = "shell"
        correct = text == cli["enable"]["password"]
        prompt = cli["enable"]["prompt"] if correct else prompt
        show("\\n" + ("" if correct else "% Bad secrets\\n") + prompt)
    elif text == cli.get("enable", {}).get("command", "\\0"):
        state = "enable"
        show(text + "\\nPassword: ")
    elif text == cli["logout"] and prompt == cli["prompt"]:
        state = "login"
        show(text + "\\n" + cli["login"])
    else:
        prompt = cli.get("prompts", {}).get(text, prompt)
        answer = cli["answers"].get(text, "% Unknown command." if text else "")
        show(text + "\\n" + (answer + "\\n" if answer else "") + prompt)
`;

/** A device with a CLI on a serial port of this computer. */
export class FakeSerialDevice {
    readonly lines: string[] = [];

    private constructor(
        readonly port: string,
        private readonly device: ChildProcess
    ) {}

    static async start(cli: FakeCli, password: string): Promise<FakeSerialDevice> {
        const device = spawn("python3", ["-c", DEVICE, JSON.stringify(cli), password], { stdio: ["ignore", "pipe", "inherit"] });
        const port = await new Promise<string>((done) => device.stdout.once("data", (chunk: Buffer) => done(chunk.toString().trim())));

        const console = new FakeSerialDevice(port, device);
        device.stdout.on("data", (chunk: Buffer) => console.lines.push(...chunk.toString().trim().split("\n")));
        return console;
    }

    stop(): void {
        this.device.kill();
    }
}
