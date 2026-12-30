export type Channel = {
    write(data: string): unknown;
    on(event: "data", listener: (chunk: Buffer) => void): unknown;
    on(event: "close", listener: () => void): unknown;
    removeListener(event: "data", listener: (chunk: Buffer) => void): unknown;
    removeListener(event: "close", listener: () => void): unknown;
};

export type Guard = { seconds: number; prove: () => Promise<void> };

export class FortiOsCli {
    private static readonly PROMPT = /(?:^|\n)[^\n]*[#$] $/;
    static readonly QUESTION = /\(y\/n\)\s*$/;

    static readonly BANNER = /\(Press 'a' to accept\):\s*$/;

    private static readonly LOGGED_OUT = /(?:^|\n)[^\n]*login: $/;

    private static readonly PAGER = /--More-- \r? *\r/g;

    private static readonly SETTLE_MS = 300;

    prompt = "";

    constructor(
        private readonly channel: Channel,
        private readonly newline = "\n"
    ) {}

    async ready(timeout = 30_000): Promise<void> {
        await this.collect(timeout);
    }

    async run(line: string, timeout = 60_000): Promise<string> {
        this.channel.write(line + this.newline);
        const output = await this.collect(timeout);

        const lines = output.split("\n");
        return lines.slice(1, -1).join("\n");
    }

    answer(reply: "y" | "n", timeout = 60_000): Promise<string> {
        this.channel.write(reply);
        return this.collect(timeout);
    }

    private collect(timeout: number): Promise<string> {
        return new Promise((done, fail) => {
            let raw = "";
            let settle: ReturnType<typeof setTimeout> | undefined;

            const text = () => raw.replace(FortiOsCli.PAGER, "").replace(/\r/g, "");

            const stop = () => {
                clearTimeout(limit);
                clearTimeout(settle);
                this.channel.removeListener("data", onData);
                this.channel.removeListener("close", onClose);
            };

            const finish = () => {
                stop();

                const output = text();
                this.prompt = output.split("\n").at(-1) ?? "";
                done(output);
            };

            const onData = (chunk: Buffer) => {
                raw += chunk.toString("utf8");
                if (raw.endsWith("--More-- ")) this.channel.write(" ");
                if (FortiOsCli.BANNER.test(raw)) this.channel.write("a");

                clearTimeout(settle);

                if (FortiOsCli.LOGGED_OUT.test(text())) {
                    stop();
                    fail(new Error("The device closed the session."));
                } else if (FortiOsCli.PROMPT.test(text()) || FortiOsCli.QUESTION.test(text())) {
                    settle = setTimeout(finish, FortiOsCli.SETTLE_MS);
                }
            };

            const onClose = () => {
                stop();
                fail(new Error("The device closed the session."));
            };

            const limit = setTimeout(() => {
                stop();
                fail(new Error(`The device showed no prompt in ${timeout / 1000} seconds: ${text().slice(-200)}`));
            }, timeout);

            this.channel.on("data", onData);
            this.channel.on("close", onClose);
        });
    }
}
