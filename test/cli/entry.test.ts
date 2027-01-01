import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { Releases } from "../../src/cli/releases";
import { Remember } from "../../src/cli/remember";
import { VERSION } from "../../src/cli/version";
import { Updates } from "../../src/cli/updates";
import { Versions } from "../../src/cli/versions";
import { Installation } from "../../src/core/installation";
import { OnePassword } from "../../src/core/one-password";
import { StudioServer } from "../../src/studio/server";
import { Ssh } from "../../src/transport/ssh";
import { circuit, copyOf, newFolder, programs, removeFolders } from "./terminal";

const PACKAGE = "node_modules/@takodotid/circuit/src/cli/index.ts";

beforeEach(() => {
    spyOn(globalThis, "fetch").mockRejectedValue(new Error("the test connected to the internet"));
});
afterEach(() => mock.restore());
afterAll(removeFolders);

test("without a command, Circuit prints the help in a script", async () => {
    const { output, exitCode } = await circuit(newFolder(), []);
    expect(output).toStartWith("Usage: circuit [command] [device] [options]\n");
    expect(output).toContain("Core:");
    expect(output).not.toContain("studio-data");
    expect(exitCode).toBe(0);
});

test("without a project, the menu shows only the commands for Circuit", async () => {
    const { output, exitCode } = await circuit(newFolder(), [], { answers: ["Exit"] });
    expect(output).toContain(`Circuit ${VERSION}`);
    expect(output).toContain(
        "? This folder has no Circuit project. Select a command.\n  Start a new project\n  Update Circuit\n  Uninstall Circuit (Circuit does not remove your projects)\n  Exit\n"
    );
    expect(exitCode).toBe(0);
});

test("in a project, the menu runs the selected command", async () => {
    const validate = await circuit(copyOf("single-site"), [], { answers: ["Validate"] });
    expect(validate.output).toContain("  Diff (show the changes to a device)\n");
    expect(validate.output).toContain("✔ 2 device(s), no errors.");

    const exit = await circuit(copyOf("single-site"), [], { answers: ["Exit"] });
    expect(exit.output).toEndWith("  Exit\n");
    expect(exit.exitCode).toBe(0);
});

test("in a folder without a project, the menu runs the selected command", async () => {
    const { output } = await circuit(newFolder(), [], { answers: ["Uninstall"] });
    expect(output).toContain("This Circuit runs from its source code. There is no installed app to remove.");
});

test("the messages of the SSH connection and of 1Password go to the terminal", async () => {
    spyOn(Remember, "forget").mockImplementation(async () => {
        Ssh.report?.("Circuit logs in to edge-01", false);
        Ssh.report?.("The key of edge-01 is new", true);
        for (const waiting of [Ssh.waiting, OnePassword.waiting]) waiting?.("An approval is necessary")();
    });
    const { output } = await circuit(newFolder(), ["secrets", "forget"], { answers: [] });
    expect(output).toContain("   Circuit logs in to edge-01\n");
    expect(output).toContain("  warn   The key of edge-01 is new\n");
});

test("a full install runs the Circuit of the project, with the same arguments and the same exit code", async () => {
    const script = `await Bun.write("ran.txt", process.argv.slice(2).join(" ") + " " + process.env.CIRCUIT_LOCAL); process.exit(3);\n`;
    const folder = copyOf("single-site", { [PACKAGE]: script });
    spyOn(Installation, "binary").mockReturnValue(join(folder, "bin", "circuit"));
    spyOn(Releases, "tidy").mockReturnValue(undefined);
    spyOn(Updates, "guard").mockResolvedValue(undefined);
    spyOn(Updates, "check").mockResolvedValue(undefined);

    const { exitCode } = await circuit(folder, ["validate", "--experimental"], { environment: { CIRCUIT_LOCAL: undefined } });
    expect(await Bun.file(join(folder, "ran.txt")).text()).toBe("validate --experimental 1");
    expect(exitCode).toBe(3);
});

test.skipIf(process.platform === "win32")("a full install without Bun tells you to install Bun", async () => {
    const folder = copyOf("single-site", {
        [PACKAGE]: "",
        "package.json": JSON.stringify({ devDependencies: { "@takodotid/circuit": "1.2.3" } }),
    });
    spyOn(Installation, "binary").mockReturnValue(join(folder, "bin", "circuit"));
    spyOn(Releases, "tidy").mockReturnValue(undefined);
    spyOn(Updates, "guard").mockResolvedValue(undefined);
    spyOn(Updates, "check").mockResolvedValue(undefined);

    const environment = { CIRCUIT_LOCAL: undefined, PATH: programs({}) };
    const { output, exitCode } = await circuit(folder, ["validate"], { environment });
    expect(output).toContain("This project runs Circuit 1.2.3 with Bun, but Bun is not installed. Install Bun from https://bun.sh.");
    expect(exitCode).toBe(1);
});

test("the installed app keeps a list of the projects, and starts the version of the project", async () => {
    const folder = copyOf("single-site");
    spyOn(Installation, "binary").mockReturnValue(join(folder, "bin", "circuit"));
    spyOn(Releases, "tidy").mockReturnValue(undefined);
    const remember = spyOn(Versions, "remember").mockReturnValue(undefined);
    const run = spyOn(Versions, "run").mockResolvedValue(undefined);

    await circuit(folder, ["validate"]);
    expect(remember).toHaveBeenCalledWith(folder);
    expect(run).toHaveBeenCalledWith(folder, ["validate"], undefined);
});

test("studio starts the server with the options, and opens the browser only on this computer", async () => {
    const start = spyOn(StudioServer, "start").mockResolvedValue("http://127.0.0.1:4700");
    const browser = spyOn(StudioServer, "openBrowser").mockReturnValue(undefined);

    const folder = copyOf("single-site");
    const local = await circuit(folder, ["studio", "--port", "4700"]);
    expect(start).toHaveBeenLastCalledWith({ root: folder, port: 4700, host: "127.0.0.1", allowHosts: [] });
    expect(local.output).toContain("✔ Circuit Studio is at http://127.0.0.1:4700. To stop it, press Ctrl+C.");
    expect(browser).toHaveBeenCalledWith("http://127.0.0.1:4700");

    browser.mockClear();
    const shared = await circuit(folder, ["studio", "--host", "0.0.0.0", "--allow-host", "studio.example.com"]);
    expect(start).toHaveBeenLastCalledWith({ root: folder, port: 4600, host: "0.0.0.0", allowHosts: ["studio.example.com"] });
    expect(shared.output).toContain("All persons that can connect to this address can see the project.");
    expect(browser).not.toHaveBeenCalled();
});

test("Studio gets the data of the project as JSON", async () => {
    const folder = copyOf("single-site");
    const { output } = await circuit(newFolder(), ["studio-data", folder]);
    const data = JSON.parse(output) as { devices: { name: string }[] };
    expect(data.devices.map((device) => device.name)).toEqual(["router", "switch"]);
});

test("Circuit has only one git hook", async () => {
    const { output, exitCode } = await circuit(newFolder(), ["hook", "pre-push"]);
    expect(output).toContain("Circuit has no hook pre-push. The only hook is pre-commit.");
    expect(exitCode).toBe(1);
});

test("update in a full install adds the selected version with Bun", async () => {
    const manifest = (version: string) => JSON.stringify({ devDependencies: { "@takodotid/circuit": version } });
    const select = spyOn(Releases, "select").mockResolvedValue("1.9.0");
    const environment = { PATH: programs({ bun: 'echo "$@" > bun.txt' }) };

    const folder = copyOf("single-site", { "package.json": manifest("^1.2.3") });
    const updated = await circuit(folder, ["update", "--confirm"], { environment });
    expect(select).toHaveBeenCalledWith({ confirmed: true }, "1.2.3", "This project");
    expect(await Bun.file(join(folder, "bun.txt")).text()).toBe("add --dev --exact @takodotid/circuit@1.9.0\n");
    expect(updated.exitCode).toBe(0);

    const failing = { PATH: programs({ bun: "echo 'no network' >&2; exit 1" }) };
    const failed = await circuit(copyOf("single-site", { "package.json": manifest("1.2.3") }), ["update"], { environment: failing });
    expect(failed.output).toContain("`bun add` stopped with an error: no network");
    expect(failed.exitCode).toBe(1);

    select.mockResolvedValue(undefined);
    const stayed = copyOf("single-site", { "package.json": manifest("1.2.3") });
    await circuit(stayed, ["update"], { environment });
    expect(existsSync(join(stayed, "bun.txt"))).toBe(false);
});

test("update changes the version of a project, or the app if the folder has no project", async () => {
    const project = spyOn(Versions, "updateProject").mockResolvedValue("1.9.0");
    const app = spyOn(Updates, "select").mockResolvedValue(undefined);
    const folder = copyOf("single-site");

    await circuit(folder, ["update", "--confirm"]);
    await circuit(folder, ["upgrade", "1.8.0"]);
    expect(project.mock.calls).toEqual([
        [realpathSync(folder), { confirmed: true }],
        [realpathSync(folder), { version: "1.8.0", confirmed: false }],
    ]);
    expect(app).not.toHaveBeenCalled();

    await circuit(folder, ["update", "--app", "--latest"]);
    await circuit(newFolder(), ["update", "1.10.0"]);
    expect(app.mock.calls).toEqual([[{ latest: true, confirmed: false }], [{ version: "1.10.0", confirmed: false }]]);
});

test("the offer of a newer app comes after the command, and an update of Circuit does not check the app", async () => {
    const guard = spyOn(Updates, "guard").mockResolvedValue(undefined);
    spyOn(Updates, "check").mockResolvedValue("1.900.0");
    const offer = spyOn(Updates, "offer").mockImplementation(async (target) => console.log(`offer ${target}`));
    spyOn(Updates, "select").mockResolvedValue(undefined);
    const environment = { CIRCUIT_LOCAL: undefined };

    const { output } = await circuit(copyOf("single-site"), ["validate"], { environment });
    expect(output).toEndWith("no errors.\noffer 1.900.0\n");
    expect(guard).toHaveBeenCalledWith(["validate"]);

    guard.mockClear();
    offer.mockClear();
    for (const command of ["update", "upgrade"]) await circuit(newFolder(), [command], { environment });
    expect(guard).not.toHaveBeenCalled();
    expect(offer).not.toHaveBeenCalled();
});
