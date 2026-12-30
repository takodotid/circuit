import { afterAll, describe, expect, test } from "bun:test";
import type { Device, IP } from "../../src/model";
import { Platforms } from "../../src/platforms";
import type { Plan } from "../../src/platforms/platform";
import { Ssh } from "../../src/transport/ssh";
import { Fixtures } from "../fixtures";

const chr = process.env.CIRCUIT_TEST_CHR;

const RESTORE_MS = 420_000;

const REFUSED = "/interface bonding add name=lag-restore-probe";

const PROBE_IDENTITY = "circuit-restore-probe";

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

describe.skipIf(!chr)("The restore of a CHR", () => {
    afterAll(() => {
        delete process.env.EDGE_01_PASSWORD;
    });

    test(
        "If the device rejects a command during the apply, it restarts with its backup. After the restart, Circuit removes the backup",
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
                /The apply stopped, and the device loaded pre-apply-\d+\. The device started again with the backup, and Circuit removed it/
            );

            expect(await onChr(":put [/system identity get name]")).toBe(identity);
            expect(await onChr('/interface bonding print count-only where name="lag-restore-probe"')).toBe("0");
            expect(await onChr('/system scheduler print count-only where name="apply-rollback"')).toBe("0");
            expect(await onChr('/file print count-only where name~"^pre-apply-"')).toBe("0");
        },
        RESTORE_MS
    );
});
