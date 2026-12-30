import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Device } from "../../src/model";
import { FortiOs } from "../../src/platforms/fortios";
import { FortiOsCli } from "../../src/platforms/fortios/cli";
import { FortiOsRender } from "../../src/platforms/fortios/render";
import { Fixtures } from "../fixtures";
import { FakeSshDevice } from "./fake-ssh";
import { shortWaits } from "./short-waits";

const platform = new FortiOs();
const firewall = Fixtures.device("platforms--example-firewall");
let device: Device;
let restoreWaits = () => {};

let version = "v6.2.2,build1010,191008 (GA)";

function shown(section: string): string {
    const lines = platform.render(device).split("\n");
    const start = lines.indexOf(`config ${section}`);
    if (start === -1) return "";

    const end = lines.indexOf("end", start);
    return `${lines.slice(start, end + 1).join("\r\n")}\r\n`;
}

const fake = new FakeSshDevice(
    "netops",
    (command) => {
        if (command === "get system status") return `Version: FortiGate-3700D ${version}\r\nHostname: example-firewall\r\n`;

        const section = /^show (?:full-configuration )?(.+)$/.exec(command)?.[1];
        return section ? shown(section) : "";
    },
    {
        banner: "example-firewall # ",
        prompt: () => "example-firewall # ",
    }
);

beforeAll(async () => {
    restoreWaits = shortWaits(FortiOsCli, { SETTLE_MS: 20 });
    process.env.EXAMPLE_NETOPS_PASSWORD = FakeSshDevice.PASSWORD;
    device = { ...firewall, connection: { host: "127.0.0.1", port: await fake.listen(), user: "netops" } };
});

afterAll(() => {
    restoreWaits();
    delete process.env.EXAMPLE_NETOPS_PASSWORD;
    fake.close();
});

test("a read through SSH gets the version first, and then each section that Circuit manages", async () => {
    const current = await platform.read(device, [device]);

    const shows = [...FortiOsRender.SECTIONS, ...FortiOsRender.OPTIONAL_SECTIONS].map(
        (section) => `${FortiOsRender.FULL.includes(section) ? "show full-configuration" : "show"} ${section}`
    );
    expect(fake.commands).toEqual(["get system status", ...shows]);
    expect(current).toContain("config system global");
}, 60_000);

test("Circuit rejects a device with a different FortiOS version before it reads the configuration", async () => {
    version = "v7.0.12,build0523,230707 (GA.M)";
    const count = fake.commands.length;

    await expect(platform.read(device, [device])).rejects.toThrow("has FortiOS 7.0.12, but this adapter needs FortiOS 6.2");
    expect(fake.commands.slice(count)).toEqual(["get system status"]);

    version = "v6.2.2,build1010,191008 (GA)";
});
