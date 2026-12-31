import { expect, test } from "bun:test";
import { Platforms } from "../../src/platforms";

const port = process.env.CIRCUIT_TEST_CHR_CONSOLE;
const LOGIN_MS = 120_000;

test.skipIf(!port)(
    "circuit learn reads a new CHR through its serial console two times, and does not set a password",
    async () => {
        const learn = () => Platforms.get("routeros").learn!({ console: { port: port!, baud: 9600 }, user: "admin", password: "" });
        const chr = { os: expect.stringContaining("MikroTik RouterOS 7."), model: "CHR" };

        expect(await learn()).toEqual(chr);
        await Bun.sleep(3000);
        expect(await learn()).toEqual(chr);
    },
    LOGIN_MS
);
