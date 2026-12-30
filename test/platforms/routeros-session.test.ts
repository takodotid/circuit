import { afterAll, beforeAll, expect, test } from "bun:test";
import { Platforms } from "../../src/platforms";
import type { Device } from "../../src/model";
import { Fixtures } from "../fixtures";
import { FakeSshDevice } from "./fake-ssh";
import { RouterOsExport } from "../../src/platforms/routeros/export";

const platform = Platforms.get("routeros");
const options = { secrets: false, rollback: 10 };

const router = Fixtures.device("single-site--router");

const desired: Device = { ...router, connection: { host: "127.0.0.1", user: "operator" } };
const ethernet = desired.interfaces!.ethernet!;
const before: Device = {
    ...desired,
    interfaces: { ...desired.interfaces, ethernet: { ...ethernet, "25g-1": { ...ethernet["25g-1"]!, description: "Old switch" } } },
};

let version = "7.23.5";
let running = platform.render(before);

const fake = new FakeSshDevice("operator", (command) => {
    if (command === ":put [/system resource get version]") return `${version}\n`;
    if (command === RouterOsExport.READ) return `# 2026-10-23 10:00:00 by RouterOS ${version}\n${running}${RouterOsExport.END}\n`;
    if (
        command === "/user export" ||
        command.startsWith(":foreach c in=[/certificate find]") ||
        command.startsWith(":foreach k in=[/user ssh-keys find]")
    )
        return "";
    if (command.startsWith(":foreach p in=[/interface ethernet find]")) return "# port ether1\r\n# port ether2\r\n";
    if (command.startsWith(":put [:parse ")) return "(evaluate)\n";
    if (/^\/system (backup|scheduler)|^\/file remove/.test(command)) return "";

    running = platform.render(desired);
    return "";
});

let device: Device;

beforeAll(async () => {
    process.env.ROUTER_PASSWORD = FakeSshDevice.PASSWORD;
    device = { ...desired, connection: { ...desired.connection, port: await fake.listen() } };
});

afterAll(() => {
    delete process.env.ROUTER_PASSWORD;
    fake.close();
});

test("A read and an apply through SSH change only the differences, with a backup and a new login as protection, and then converge", async () => {
    const plan = platform.plan(platform.render(device), await platform.read(device, [device]), options);
    expect(plan.steps.flatMap((step) => step.send)).toEqual(["/interface ethernet set [ find default-name=sfp28-1 ] comment=Switch"]);

    await platform.apply(device, [device], plan, options);

    const sent = fake.commands.filter((command) => !command.startsWith(":put [:parse ") && !command.startsWith(":foreach"));
    expect(sent).toContain("/interface ethernet set [ find default-name=sfp28-1 ] comment=Switch");
    expect(sent.some((command) => command.startsWith("/system backup save name=pre-apply-"))).toBe(true);
    expect(sent.filter((command) => command === '/system scheduler remove [find name="apply-rollback"]')).toHaveLength(2);
    expect(sent.at(-1)).toBe('/file remove [find name~"^pre-apply-[0-9]+.backup"]');

    const again = platform.plan(platform.render(device), await platform.read(device, [device]), options);
    expect(again.steps).toEqual([]);
});

test("Circuit rejects a RouterOS 6 device before it reads the config", async () => {
    version = "6.49.10";
    const count = fake.commands.length;

    await expect(platform.read(device, [device])).rejects.toThrow("router runs RouterOS 6.49.10. This adapter renders for version 7.");
    expect(fake.commands.slice(count)).toEqual([":put [/system resource get version]"]);

    version = "7.23.5";
});

test("A read of a CHR also gives its virtual ports, because the plan must disable a port that is not in the config", async () => {
    const { name, site, platform: os, connection, system } = device;
    const interfaces = { ethernet: { "virtual-1": { description: "Uplink" } } };
    const chr: Device = { name, site, platform: os, connection, system, model: "CHR", interfaces };
    running = platform.render(chr);

    const current = await platform.read(chr, [chr]);
    expect(current).toEndWith("\n# port ether1\n# port ether2\n");
    expect(platform.plan(platform.render(chr), current, options).steps.flatMap((step) => step.send)).toEqual([
        "/interface ethernet set [ find default-name=ether2 ] disabled=yes",
    ]);
});
