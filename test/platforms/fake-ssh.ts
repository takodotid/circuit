import { generateKeyPairSync } from "node:crypto";
import type { AddressInfo } from "node:net";
import { Server, utils } from "ssh2";
import type { SFTPWrapper } from "ssh2";

export type FakeShell = {
    banner: string;
    prompt: () => string;
};

export type FakeParts = { parts: { text: string; after: number }[] };

export class FakeSshDevice {
    static readonly PASSWORD = "lab-pass";

    /** All devices have one key, because the system can give the same port again in one run. */
    private static readonly HOST_KEY = generateKeyPairSync("rsa", {
        modulusLength: 2048,
        privateKeyEncoding: { type: "pkcs1", format: "pem" },
        publicKeyEncoding: { type: "pkcs1", format: "pem" },
    }).privateKey;

    readonly commands: string[] = [];
    readonly shellLines: string[] = [];
    readonly files = new Map<string, Buffer>();
    private readonly server: Server;

    constructor(
        private readonly user: string | readonly string[],
        private readonly answer: (command: string) => string | FakeParts,
        private readonly shell?: FakeShell,
        name?: string
    ) {
        this.server = new Server({ hostKeys: [FakeSshDevice.HOST_KEY], ...(name ? { ident: name } : {}) }, (client) => {
            client.on("authentication", (context) => {
                const allowed =
                    context.method === "password" &&
                    [this.user].flat().includes(context.username) &&
                    context.password === FakeSshDevice.PASSWORD;

                if (allowed) context.accept();
                else context.reject(["password"]);
            });

            client.on("ready", () => {
                client.on("session", (accept) => {
                    const session = accept();

                    session.on("exec", (acceptExec, _reject, info) => {
                        const stream = acceptExec();

                        stream.write(FakeSshDevice.whole(this.run(info.command)));
                        stream.exit(0);
                        stream.end();
                    });

                    session.on("sftp", (acceptSftp) => this.serveFiles(acceptSftp()));
                    session.on("pty", (acceptPty) => acceptPty?.());
                    session.on("shell", (acceptShell, reject) => {
                        if (!this.shell) return reject?.();

                        const stream = acceptShell();
                        const shell = this.shell;
                        let typed = "";

                        stream.write(shell.banner);
                        stream.on("data", (chunk: Buffer) => {
                            typed += chunk.toString("utf8");

                            for (let end = typed.search(/\r?\n|\r/); end >= 0; end = typed.search(/\r?\n|\r/)) {
                                const line = typed.slice(0, end);
                                typed = typed.slice(end).replace(/^\r?\n|^\r/, "");
                                this.shellLines.push(line);
                                const answer = this.run(line);

                                if (typeof answer === "string") {
                                    stream.write(`${line}\r\n${answer}${shell.prompt()}`);
                                    continue;
                                }

                                stream.write(`${line}\r\n`);
                                let delay = 0;
                                for (const part of answer.parts) {
                                    delay += part.after;
                                    setTimeout(() => stream.write(part.text), delay);
                                }
                                setTimeout(() => stream.write(shell.prompt()), delay);
                            }
                        });
                    });
                });
            });

            client.on("error", () => {});
        });
    }

    private static whole(answer: string | FakeParts): string {
        return typeof answer === "string" ? answer : answer.parts.map((part) => part.text).join("");
    }

    private serveFiles(sftp: SFTPWrapper): void {
        const { STATUS_CODE } = utils.sftp;
        const opened: Buffer[] = [];
        const contentOf = (handle: Buffer) => opened[handle.readUInt32BE(0)];

        const written = new Map<number, string>();

        sftp.on("OPEN", (request, path, flags) => {
            const writes = Boolean(flags & utils.sftp.OPEN_MODE.WRITE) && !path.endsWith("/");
            const content = writes ? Buffer.alloc(0) : this.files.get(path);
            if (!content) return sftp.status(request, STATUS_CODE.NO_SUCH_FILE);

            const handle = Buffer.alloc(4);
            const number = opened.push(content) - 1;
            handle.writeUInt32BE(number);
            if (writes) written.set(number, path);
            sftp.handle(request, handle);
        });
        sftp.on("WRITE", (request, handle, _offset, data) => {
            const number = handle.readUInt32BE(0);
            opened[number] = Buffer.concat([opened[number]!, data]);
            this.files.set(written.get(number)!, opened[number]);
            sftp.status(request, STATUS_CODE.OK);
        });
        sftp.on("FSETSTAT", (request) => sftp.status(request, STATUS_CODE.OK));
        sftp.on("FSTAT", (request, handle) => {
            const size = contentOf(handle)?.length ?? 0;
            sftp.attrs(request, { mode: 0o644, uid: 0, gid: 0, size, atime: 0, mtime: 0 });
        });
        sftp.on("READ", (request, handle, offset, length) => {
            const content = contentOf(handle) ?? Buffer.alloc(0);
            if (offset >= content.length) return sftp.status(request, STATUS_CODE.EOF);
            sftp.data(request, content.subarray(offset, offset + length));
        });
        sftp.on("CLOSE", (request) => sftp.status(request, STATUS_CODE.OK));
    }

    private run(command: string): string | FakeParts {
        this.commands.push(command);
        return this.answer(command);
    }

    listen(): Promise<number> {
        return new Promise((done) => this.server.listen(0, "127.0.0.1", () => done((this.server.address() as AddressInfo).port)));
    }

    close(): void {
        this.server.close();
    }
}
