import { afterAll, beforeAll, expect, test } from "bun:test";
import { Platforms } from "../../src/platforms";
import { RouterOsExport } from "../../src/platforms/routeros/export";
import type { Device } from "../../src/model";
import { Fixtures } from "../fixtures";
import { FakeSshDevice } from "./fake-ssh";

const platform = Platforms.get("routeros");
const options = { secrets: false, rollback: 10 };

const router = Fixtures.device("single-site--router");
const exported = `# 2026-11-19 19:21:27 by RouterOS 7.24.6\n${platform.render(router)}`;

let writeFile: (file: string) => string;

const fake = new FakeSshDevice("operator", (command) => {
    if (command === ":put [/system resource get version]") return "7.24.6\n";
    if (command === RouterOsExport.READ) return exported.slice(0, exported.length / 2);

    const file = /^\/export file=\S+; :put \[\/file get (\S+) size\]$/.exec(command)?.[1];
    if (file) return writeFile(file);

    return "";
});

let device: Device;

beforeAll(async () => {
    process.env.ROUTER_PASSWORD = FakeSshDevice.PASSWORD;
    device = { ...router, connection: { host: "127.0.0.1", user: "operator", port: await fake.listen() } };
});

afterAll(() => {
    delete process.env.ROUTER_PASSWORD;
    fake.close();
});

test("If the export stops before its end, Circuit reads the full export from a file, and then removes the file", async () => {
    writeFile = (file) => {
        fake.files.set(file, Buffer.from(exported));
        return `${exported.length}\n`;
    };

    const read = await platform.read(device, [device]);
    expect(platform.plan(platform.render(router), read, options).steps).toEqual([]);

    const [file] = [...fake.files.keys()];
    expect(file).toMatch(/^circuit-read-\d+\.rsc$/);
    expect(fake.commands).toContain(`/file remove [find name="${file}"]`);
});

test("If the device rejects the file, the read stops, and the error gives the role that can write one", async () => {
    writeFile = () => "not enough permissions (9) (:export; line 1)\n";

    const read = platform.read(device, [device]);
    await expect(read).rejects.toThrow("router: The export through SSH stopped before its end");
    await expect(read).rejects.toThrow('Set system.users.operator.role to "admin"');
});

test("If the file is too short, the read stops", async () => {
    writeFile = (file) => {
        fake.files.set(file, Buffer.from(exported.slice(0, 100)));
        return `${exported.length}\n`;
    };

    await expect(platform.read(device, [device])).rejects.toThrow(`SFTP gave 100 of the ${exported.length} bytes of the file.`);
});
