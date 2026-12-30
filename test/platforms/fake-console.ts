import { spyOn } from "bun:test";
import { EventEmitter } from "node:events";
import { SerialConsole } from "../../src/transport/console";

/** A serial console with a device on it, which accepts each login if `logins` does not give a different result. */
export class FakeConsole {
    static readonly PORT = { port: "/dev/ttyUSB0", baud: 9600 } as const;

    readonly commands: string[] = [];
    opened = 0;
    closed = 0;

    logins: ("accepted" | "rejected")[] = [];

    private readonly emitter = new EventEmitter();
    private readonly mocks: { mockRestore(): void }[] = [];

    constructor(
        private readonly answer: (command: string) => string,
        private readonly prompt: () => string
    ) {}

    connect(): void {
        const channel = {
            write: (data: string) => {
                const command = data.replace(/\n$/, "");
                this.commands.push(command);
                const answer = this.answer(command);
                queueMicrotask(() => this.emitter.emit("data", Buffer.from(`${command}\r\n${answer}${this.prompt()}`)));
                return true;
            },
            on: this.emitter.on.bind(this.emitter),
            removeListener: this.emitter.removeListener.bind(this.emitter),
        };
        const close = async () => {
            this.closed++;
        };

        this.mocks.push(
            spyOn(SerialConsole, "open").mockImplementation(async () => {
                this.opened++;
                return { channel, close } as never;
            }),
            spyOn(SerialConsole, "login").mockImplementation(async (_channel, _dialect, user) => {
                if (this.logins.shift() === "rejected") throw new Error(`the console rejected the login of ${user}`);
            })
        );
    }

    disconnect(): void {
        for (const mock of this.mocks.splice(0)) mock.mockRestore();
    }

    reset(): void {
        this.commands.length = 0;
        this.opened = 0;
        this.closed = 0;
        this.logins = [];
    }
}
