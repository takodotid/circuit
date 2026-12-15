// An apply to the first CHR of the devices workflow, refused in its middle. The CHR restarts with the backup taken before the apply, and Circuit removes the backup once the CHR runs it. Skipped without a CHR.

import { afterAll, describe, expect, test } from "bun:test";
import type { Device, IP } from "../../src/model";
import { Platforms } from "../../src/platforms";
import type { Plan } from "../../src/platforms/platform";
import { Ssh } from "../../src/transport/ssh";
import { Fixtures } from "../fixtures";

/** The CHR's SSH, as `host:port`. Its user `operator` has the password in CIRCUIT_TEST_CHR_PASSWORD. */
const chr = process.env.CIRCUIT_TEST_CHR;

/** The apply, the restart, and the wait until the CHR runs its backup. */
const RESTORE_MS = 420_000;

/** A command that passes `:parse` and is refused once it runs, as a LAG without members is (TRAPS.md). */
const REFUSED = "/interface bonding add name=lag-restore-probe";

/** An identity the apply sets before the refused command, which the restore must undo. */
const PROBE_IDENTITY = "circuit-restore-probe";

/** Runs one command on the CHR over SSH, as Circuit logs in. */
async function onChr(command: string): Promise<string> {
    const [host, port] = chr!.split(":");
    const client = await Ssh.connect({
        host: host!,
        port: Number(port),
        user: "operator",
        password: () => process.env.CIRCUIT_TEST_CHR_PASSWORD ?? "",
    });
    try {
        return (await Ssh.exec(client, command)).trim();
    } finally {
        client.end();
    }
}

describe.skipIf(!chr)("a CHR", () => {
    afterAll(() => {
        delete process.env.EDGE_01_PASSWORD;
    });

    test(
        "a command refused mid-apply restarts it with its backup, and the backup is removed once it runs it",
        async () => {
            const [host, port] = chr!.split(":");
            process.env.EDGE_01_PASSWORD = process.env.CIRCUIT_TEST_CHR_PASSWORD;
            const edge = Fixtures.device("edge-router--edge-01");
            const device: Device = { ...edge, model: "CHR", connection: { host: host as IP, port: Number(port), user: "operator" } };

            const identity = await onChr(":put [/system identity get name]");
            expect(identity).not.toBe(PROBE_IDENTITY);

            const plan: Plan = {
                problems: [],
                steps: [{ title: "probe", show: [], send: [`/system identity set name=${PROBE_IDENTITY}`, REFUSED] }],
            };
            const applied = Platforms.get("routeros").apply(device, [device], plan, { secrets: false, rollback: 10 });
            await expect(applied).rejects.toThrow(
                /apply failed, so pre-apply-\d+ was loaded: the device restarted with it, and Circuit removed it/
            );

            expect(await onChr(":put [/system identity get name]")).toBe(identity);
            expect(await onChr('/interface bonding print count-only where name="lag-restore-probe"')).toBe("0");
            expect(await onChr('/system scheduler print count-only where name="apply-rollback"')).toBe("0");
            expect(await onChr('/file print count-only where name~"^pre-apply-"')).toBe("0");
        },
        RESTORE_MS
    );
});
