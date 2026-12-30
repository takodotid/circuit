import type { AddressInfo } from "node:net";
import { expect, test } from "bun:test";
import { Server } from "ssh2";
import { SerialConsole } from "../../src/transport/console";
import { FakeSshDevice } from "../platforms/fake-ssh";

test("a console relay that stops on the jump host is an error at once, with the relay's text", async () => {
    process.env.CONSOLE_JUMP_PASSWORD = FakeSshDevice.PASSWORD;
    const server = new Server({ hostKeys: [Reflect.get(FakeSshDevice, "HOST_KEY") as string] }, (client) => {
        client.on("authentication", (context) => {
            if (context.method === "password" && context.password === FakeSshDevice.PASSWORD) context.accept();
            else context.reject(["password"]);
        });
        client.on("session", (accept) => {
            accept().on("exec", (acceptExec, _reject, info) => {
                const stream = acceptExec();
                const isRelay = info.command.startsWith("python3 ");
                if (isRelay) stream.stderr.write("sh: python3: not found\n");
                stream.exit(isRelay ? 127 : 0);
                stream.end();
            });
        });
        client.on("error", () => {});
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
    const { port } = server.address() as AddressInfo;
    const jump = { host: "127.0.0.1", port, user: "netops", password: { secret: "CONSOLE_JUMP_PASSWORD" } };

    try {
        await expect(SerialConsole.open({ port: "/dev/ttyUSB0", baud: 9600, jump })).rejects.toThrow(
            "the console relay stopped: sh: python3: not found"
        );
    } finally {
        delete process.env.CONSOLE_JUMP_PASSWORD;
        server.close();
    }
});
