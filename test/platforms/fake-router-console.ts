import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";

const ROUTER = `import json, os, pty, re, sys, tty
answers, password = json.loads(sys.argv[1]), sys.argv[2]
main, port = pty.openpty()
tty.setraw(port)
print(os.ttyname(port), flush=True)
LOGIN, PROMPT = "\\r\\nMikroTik 7.24.8 (long-term)\\r\\nMikroTik Login: ", "\\r\\n[admin@MikroTik] > "
NEW = "\\r\\nChange your password (Ctrl-C to skip)\\r\\n\\r\\nnew password> "
state = "login"

def show(text):
    os.write(main, text.encode())

def key():
    return os.read(main, 1).decode()

def line():
    text = ""
    while (character := key()) != "\\r":
        text += character
    return text

while True:
    if state == "license":
        state = "new" if key() == "n" else state
        show(NEW)
    elif state == "new":
        if key() == "\\x03":
            state = "shell"
            show(PROMPT)
    else:
        text = line()
        print("> " + ("password" if state == "password" else text), flush=True)
        if state == "login":
            state = "password" if text else state
            show("\\r\\nPassword: " if text else LOGIN)
        elif state == "password":
            state = "license" if text == password else "login"
            show("\\r\\nDo you want to see the software license? [Y/n]: " if text == password else "\\r\\nLogin failed, incorrect username or password\\r\\n" + LOGIN)
        elif text == "/quit":
            state = "login"
            show(LOGIN)
        else:
            echo = "\\r\\n".join(re.findall(".{1,80}", text))
            show(echo + "\\r\\n" + answers.get(text, "").replace("\\n", "\\r\\n") + PROMPT)
`;

/** A router without a password on a serial port of this computer, which shows the questions of the first login. */
export class FakeRouterConsole {
    readonly lines: string[] = [];

    private constructor(
        readonly port: string,
        private readonly router: ChildProcess
    ) {}

    static async start(answers: Readonly<Record<string, string>>, password: string): Promise<FakeRouterConsole> {
        const router = spawn("python3", ["-c", ROUTER, JSON.stringify(answers), password], { stdio: ["ignore", "pipe", "inherit"] });
        const port = await new Promise<string>((done) => router.stdout.once("data", (chunk: Buffer) => done(chunk.toString().trim())));

        const console = new FakeRouterConsole(port, router);
        router.stdout.on("data", (chunk: Buffer) => console.lines.push(...chunk.toString().trim().split("\n")));
        return console;
    }

    stop(): void {
        this.router.kill();
    }
}
