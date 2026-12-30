import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Secrets } from "../../src/core/secrets";
import { SecretsFile } from "../../src/core/secrets-file";
import { Platforms } from "../../src/platforms";
import { STUDIO_ASSETS } from "../../src/studio/assets.generated";
import { StudioDataReader } from "../../src/studio/data";
import { StudioServer } from "../../src/studio/server";
import type { SecretsListing, StudioData } from "../../src/studio/types";
import { SecretsCrypto } from "../../src/studio/app/src/lib/secrets-crypto";
import { Fixtures } from "../fixtures";

const folder = mkdtempSync(join(tmpdir(), "circuit-studio-"));
const port = 46000 + Math.floor(Math.random() * 1000);
const url = `http://127.0.0.1:${port}`;

beforeAll(async () => {
    writeFileSync(
        join(folder, "circuit.ts"),
        `export const colocation = circuit({ asn: 64500, sites: { colocation: { description: "colocation" } } });\n`
    );
    mkdirSync(join(folder, "sites", "colocation"), { recursive: true });

    for (const name of Fixtures.names().filter((name) => name.startsWith("colocation--"))) {
        writeFileSync(
            join(folder, "sites", "colocation", `${name.split("--")[1]}.ts`),
            `import { colocation } from "../../circuit";\n\nexport default colocation.device(${JSON.stringify(Fixtures.device(name), null, 4)});\n`
        );
    }

    const secrets = SecretsFile.at(folder);
    secrets.unlock("a password for the test");
    secrets.set("EDGE_01_PASSWORD", "s3cret-value");
    writeFileSync(secrets.path, `${await Bun.file(secrets.path).text()}PLAIN_ONE=never-sent\n`);

    await StudioServer.start({
        root: folder,
        port,
        host: "127.0.0.1",
        allowHosts: [],
        gather: async (root) => JSON.stringify(await StudioDataReader.gather(root)),
    });
});

afterAll(() => {
    StudioServer.stopAll();
    rmSync(folder, { recursive: true, force: true });
});

const get = (path: string, init?: RequestInit) => fetch(`${url}${path}`, init);

describe("the server", () => {
    test("sends the page that is in the binary", async () => {
        const page = await get("/");
        expect(page.status).toBe(200);
        expect(page.headers.get("content-type")).toContain("text/html");
        expect(await page.text()).toContain("<title>Circuit Studio</title>");
    });

    test("sends the page for the path of each view, thus a bookmark opens the view", async () => {
        for (const path of [
            "/devices/edge-01",
            "/devices/edge-01/ports",
            "/secrets",
            "/tools/trace/192.0.2.5",
            "/tools/firewall?device=edge-01",
        ]) {
            const page = await get(path);
            expect(page.status).toBe(200);
            expect(page.headers.get("content-type")).toContain("text/html");
            expect(page.headers.get("cache-control")).toBe("no-store");
            expect(page.headers.get("x-robots-tag")).toContain("noindex");
            expect(await page.text()).toContain("<title>Circuit Studio</title>");
        }
    });

    test("sends its files by path, and sends the status 404 for a missing file", async () => {
        const script = Object.keys(STUDIO_ASSETS).find((file) => file.startsWith("assets/") && file.endsWith(".js"));
        const answer = await get(`/${script}`);
        expect(answer.status).toBe(200);
        expect(answer.headers.get("content-type")).toContain("text/javascript");
        expect(answer.headers.get("cache-control")).toContain("immutable");

        expect((await get("/api/nothing")).status).toBe(404);
        expect((await get("/assets/index-gone.js")).status).toBe(404);
        expect((await get("/devices/edge-01", { method: "POST" })).status).toBe(404);
    });

    test("sends the data of the project: devices, problems, configs, cables, and the graph", async () => {
        const data = (await (await get("/api/data")).json()) as StudioData;

        expect(data.devices.map((device) => device.name).sort()).toEqual(["edge-01", "tor-01"]);
        expect(Array.isArray(data.findings)).toBe(true);
        expect(data.rendered["edge-01"]!.length).toBeGreaterThan(100);
        expect(data.rendered["edge-01"]).not.toContain("Circuit cannot render");
        expect(data.files["edge-01"]).toBe("sites/colocation/edge-01.ts");
        expect(data.ports["tor-01"]!.length).toBeGreaterThan(0);
        expect(data.cables).toEqual([expect.objectContaining({ device: "edge-01", farDevice: "tor-01" })]);
        expect(data.graph.edges.some((edge) => edge.layer === "l1" && edge.from === "device:edge-01" && edge.to === "device:tor-01")).toBe(
            true
        );
        expect(data.secrets).toContain("EDGE_01_PASSWORD");
    });

    test("shows a warning of the project on its device", async () => {
        const data = (await (await get("/api/data")).json()) as StudioData;

        const farEnd = data.findings.filter((finding) => finding.message.includes("Write the far end in it"));
        expect(farEnd.map((finding) => `${finding.level} ${finding.device}`).toSorted((a, b) => a.localeCompare(b))).toEqual([
            "warning edge-01",
            "warning tor-01",
        ]);
    });

    test("sends only the encrypted values of the secrets", async () => {
        const listing = (await (await get("/api/secrets")).json()) as SecretsListing;
        expect(listing.files.map((file) => file.file)).toEqual([SecretsFile.DEFAULT]);
        const byName = Object.fromEntries(listing.files[0]!.entries.map((entry) => [entry.name, entry]));

        expect(byName.EDGE_01_PASSWORD).toMatchObject({ kind: "encrypted", needed: true });
        expect(byName.EDGE_01_PASSWORD!.ciphertext).toStartWith("encrypted:");
        expect(byName.PLAIN_ONE).toEqual({ name: "PLAIN_ONE", kind: "not encrypted", needed: false });
        expect(JSON.stringify(listing)).not.toContain("never-sent");
        expect(JSON.stringify(listing)).not.toContain("s3cret-value");
    });

    test("gives the correction if the project is not in git", async () => {
        expect(await (await get("/api/refs")).json()).toEqual({ error: "The project is not in git. Run git init in its folder." });
    });

    test("rejects a request with a different host name", async () => {
        const answer = await fetch(`${url}/api/data`, { headers: { host: "evil.example" } });
        expect(answer.status).toBe(403);
    });

    test("accepts its loopback names and the permitted host names", () => {
        const allowed = (host: string | undefined) => StudioServer.hostAllowed(host, port, ["studio.example.com"]);
        for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`, "studio.example.com", "STUDIO.example.com:443"])
            expect(allowed(host), host).toBe(true);
        for (const host of [undefined, "", "127.0.0.1:1", "example.com", "studio.example.com.evil.example"])
            expect(allowed(host), host).toBe(false);
        expect(["127.0.0.1", "127.9.9.9", "::1", "localhost"].every(StudioServer.isLoopback)).toBe(true);
        expect(["0.0.0.0", "192.0.2.1", "127.example.com"].some(StudioServer.isLoopback)).toBe(false);
    });

    test("tells search engines not to index the project", async () => {
        expect(await (await get("/robots.txt")).text()).toBe("User-agent: *\nDisallow: /\n");
        expect((await get("/api/data")).headers.get("x-robots-tag")).toContain("noindex");
    });

    test("tells which commit or device is not in the project", async () => {
        expect(await (await get("/api/compare?ref=--x")).json()).toEqual({
            error: "--x is not a branch, a tag, or a commit of the project.",
        });
        expect(await (await get("/api/history?device=nobody")).json()).toEqual({ error: "The project has no device nobody." });
    });

    test("tells the user to select a different port if the port is in use", async () => {
        const second = StudioServer.start({ root: folder, port, host: "127.0.0.1", allowHosts: [], gather: () => Promise.resolve("{}") });
        await expect(second).rejects.toThrow(`Port ${port} is in use. Select a different port with --port.`);
    });

    test("does not read a device if Studio runs on a server", async () => {
        await StudioServer.start({
            root: folder,
            port: port + 1,
            host: "0.0.0.0",
            allowHosts: [],
            gather: () => Promise.resolve(JSON.stringify({ devices: [] })),
        });
        const answer = await fetch(`http://127.0.0.1:${port + 1}/api/read?device=edge-01`, {
            method: "POST",
            headers: { [StudioServer.REQUEST_HEADER]: "1" },
        });
        expect(await answer.json()).toEqual({
            error: "Studio does not read devices from a server. Run circuit diff, or run Studio on your computer.",
        });
    });

    test("reads a device only after a POST with the header of Studio", async () => {
        expect((await get("/api/read?device=edge-01")).status).toBe(403);
        expect((await get("/api/read?device=edge-01", { method: "POST" })).status).toBe(403);

        const unknown = await get("/api/read?device=nobody", { method: "POST", headers: { [StudioServer.REQUEST_HEADER]: "1" } });
        expect(await unknown.json()).toEqual({ error: "The project has no device nobody." });
    });
});

test("the server reads the project again after a change, and tells each open page", async () => {
    const root = mkdtempSync(join(tmpdir(), "circuit-studio-change-"));
    try {
        let reads = 0;
        const address = await StudioServer.start({
            root,
            port: port + 2,
            host: "127.0.0.1",
            allowHosts: [],
            gather: () => Promise.resolve(JSON.stringify({ reads: ++reads })),
        });
        const events = (await fetch(`${address}/api/events`)).body!.getReader();
        const next = async () => new TextDecoder().decode((await events.read()).value);
        expect(await next()).toBe(": connected\n\n");

        writeFileSync(join(root, "edge-01.ts"), "a change");
        expect(await next()).toBe("data: changed\n\n");
        expect(((await (await fetch(`${address}/api/data`)).json()) as { reads: number }).reads).toBeGreaterThan(1);
        await events.cancel();
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

describe("a comparison with a commit of the project", () => {
    const repository = mkdtempSync(join(tmpdir(), "circuit-studio-compare-"));
    const withoutGit = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
    const git = (...args: string[]) =>
        execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], {
            cwd: repository,
            env: withoutGit,
        });
    const commit = (text: string) => {
        writeFileSync(join(repository, "edge-01.ts"), text);
        git("add", "edge-01.ts");
        git("commit", "--no-verify", "-m", `Set ${text}`);
    };
    const files = { "edge-01": "edge-01.ts" };
    let reads: string[] = [];
    let address = "";
    let isBroken = false;

    beforeAll(async () => {
        git("init", "-b", "main");
        commit("first");
        git("tag", "v1");
        commit("second");
        address = await StudioServer.start({
            root: repository,
            port: port + 3,
            host: "127.0.0.1",
            allowHosts: [],
            gather: (root) => {
                const file = join(root, "edge-01.ts");
                const text = existsSync(file) ? readFileSync(file, "utf8") : "removed";
                reads.push(text);
                return Promise.resolve(JSON.stringify(isBroken ? { error: "no device" } : { project: text, files }));
            },
        });
    });
    afterAll(() => rmSync(repository, { recursive: true, force: true }));

    const json = async (path: string) => (await fetch(`${address}${path}`)).json();

    test("the history of a device has the commits of its file", async () => {
        const history = (await json("/api/history?device=edge-01")) as { subject: string }[];
        expect(history.map(({ subject }) => subject)).toEqual(["Set second", "Set first"]);
    });

    test("Studio reads the project at a commit one time, but it reads a project with an error again", async () => {
        reads = [];
        const compared = { commit: { subject: "Set first" }, network: { project: "first" } };
        isBroken = true;
        expect(await json("/api/compare?ref=v1")).toMatchObject({ commit: { subject: "Set first" }, network: { error: "no device" } });
        isBroken = false;
        expect(await json("/api/compare?ref=v1")).toMatchObject(compared);
        expect(await json("/api/compare?ref=HEAD~1")).toMatchObject(compared);
        expect(reads.filter((text) => text === "first")).toHaveLength(2);
    });
});

test("Studio reads the project in a different process, and gives the error of the project", async () => {
    const script = process.argv[1]!;
    process.argv[1] = join(import.meta.dir, "..", "..", "src", "cli", "index.ts");
    try {
        const data = JSON.parse(await StudioServer.gather(folder)) as StudioData;
        expect(data.devices.map(({ name }) => name).toSorted()).toEqual(["edge-01", "tor-01"]);

        process.argv[1] = join(folder, "missing.ts");
        const failed = JSON.parse(await StudioServer.gather(folder)) as { error: string };
        expect(failed.error).toContain("missing.ts");
    } finally {
        process.argv[1] = script;
    }
});

test("a secret from 1Password shows its vault, its item, and its field, and a secret without a value is missing", () => {
    const root = mkdtempSync(join(tmpdir(), "circuit-studio-secrets-"));
    try {
        mkdirSync(join(root, ".circuit"));
        writeFileSync(SecretsFile.at(root).path, "EDGE_01_PASSWORD=op://network/edge-01/login/password\n");
        const networks = [{ secretsFile: SecretsFile.DEFAULT, secrets: ["EDGE_01_PASSWORD", "TOR_01_PASSWORD"] }];
        expect(StudioServer.secretsListing(root, { networks } as unknown as StudioData).files[0]!.entries).toEqual([
            {
                name: "EDGE_01_PASSWORD",
                kind: "1password",
                onePassword: { vault: "network", item: "edge-01", field: "login/password" },
                needed: true,
            },
            { name: "TOR_01_PASSWORD", kind: "missing", needed: true },
        ]);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test.skipIf(process.platform === "win32")(
    "Studio opens its address in the browser, and a system without a browser gives no error",
    async () => {
        const programs = mkdtempSync(join(tmpdir(), "circuit-studio-browser-"));
        const path = process.env.PATH;
        try {
            const opened = join(programs, "opened");
            for (const name of ["open", "xdg-open"])
                writeFileSync(
                    join(programs, name),
                    `#!/bin/sh\nprintf '%s' "$1" > '${opened}.part'\n/bin/mv '${opened}.part' '${opened}'\n`,
                    {
                        mode: 0o755,
                    }
                );

            process.env.PATH = programs;
            StudioServer.openBrowser(url);
            while (!existsSync(opened)) await Bun.sleep(5);
            expect(readFileSync(opened, "utf8")).toBe(url);

            process.env.PATH = join(programs, "nothing");
            StudioServer.openBrowser(url);
        } finally {
            process.env.PATH = path;
            rmSync(programs, { recursive: true, force: true });
        }
    }
);

describe("the config on a device", () => {
    const root = mkdtempSync(join(tmpdir(), "circuit-studio-read-"));
    const device = Fixtures.device("colocation--edge-01");
    const projectOf = (one: object) =>
        ({ devices: [one], networks: [{ devices: ["edge-01"], secretsFile: SecretsFile.DEFAULT }] }) as unknown as StudioData;
    const read = (one: object) => StudioServer.readDevice(root, projectOf(one), "edge-01");
    const rootBefore = Secrets.file().path.slice(0, -SecretsFile.DEFAULT.length);

    afterAll(() => {
        Secrets.useRoot(rootBefore);
        rmSync(root, { recursive: true, force: true });
    });

    test("the page shows the difference between the file and the device, without a change on the device", async () => {
        const adapter = Platforms.get("routeros");
        const running = adapter.render({ ...device, name: "edge-old" });
        const reader = spyOn(adapter, "read").mockResolvedValue(running);
        try {
            const live = await read(device);
            expect(live).toMatchObject({ device: "edge-01", running, rendered: adapter.render(device), problems: [] });
            expect(live.steps.map(({ show }) => show).join("\n")).toContain("edge-01");
            expect(Date.parse(live.readAt)).toBeGreaterThan(0);

            await read({ ...device, connection: { user: "operator" } });
            expect(reader.mock.calls.map(([, , options]): unknown => options)).toEqual([
                { secrets: false, rollback: 10 },
                { secrets: false, rollback: 10, console: true },
            ]);
        } finally {
            reader.mockRestore();
        }
    });

    test("Studio tells the user that the platform is unknown, or that it has no password for the secrets", async () => {
        await expect(read({ ...device, platform: "unknown" })).rejects.toThrow("Circuit has no platform unknown.");

        const other = SecretsFile.at(mkdtempSync(join(root, "source-")));
        other.unlock("a password for the test");
        other.set("EDGE_01_PASSWORD", "s3cret-value");
        mkdirSync(join(root, ".circuit"));
        writeFileSync(join(root, SecretsFile.DEFAULT), readFileSync(other.path, "utf8"));
        const password = process.env[SecretsFile.PASSWORD];
        delete process.env[SecretsFile.PASSWORD];
        try {
            await expect(read(device)).rejects.toThrow(
                `${SecretsFile.DEFAULT} is encrypted, and Studio has no password for it. Keep the password in 1Password or in ${SecretsFile.PASSWORD}.`
            );
        } finally {
            if (password !== undefined) process.env[SecretsFile.PASSWORD] = password;
        }
    });
});

test("the binary contains each file that the index of the page uses", () => {
    const index = Buffer.from(STUDIO_ASSETS["index.html"]!.body, "base64").toString("utf8");
    const named = [...index.matchAll(/(?:src|href)="\/([^"]+)"/g)].map((match) => match[1]!);

    expect(named.length).toBeGreaterThan(2);
    for (const file of named) expect(STUDIO_ASSETS[file]).toBeDefined();
});

describe("the browser decrypts a secret", () => {
    const root = mkdtempSync(join(tmpdir(), "circuit-studio-crypto-"));
    afterAll(() => rmSync(root, { recursive: true, force: true }));

    test("decrypts a value of Circuit only with the correct password and name", async () => {
        const file = SecretsFile.at(root);
        file.unlock("correct horse battery staple");
        file.set("A_PASSWORD", "pässword with # and spaces");
        const value = file.values().A_PASSWORD!;

        expect(await new SecretsCrypto("correct horse battery staple").decrypt("A_PASSWORD", value)).toBe("pässword with # and spaces");
        await expect(new SecretsCrypto("wrong password").decrypt("A_PASSWORD", value)).rejects.toThrow();
        await expect(new SecretsCrypto("correct horse battery staple").decrypt("B_PASSWORD", value)).rejects.toThrow();
    }, 60_000);

    test("does not decrypt a value that Circuit did not encrypt", async () => {
        const crypto = new SecretsCrypto("correct horse battery staple");
        expect(await crypto.decrypt("A_PASSWORD", "plain text")).toBe("plain text");
        await expect(crypto.decrypt("A_PASSWORD", `encrypted:${btoa("short")}`)).rejects.toThrow("Circuit did not encrypt this value.");
    });
});
