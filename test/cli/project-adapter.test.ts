import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Device } from "../../src/model";
import { ProjectPlatform } from "../../src/platforms/project-platform";
import { StudioDataReader } from "../../src/studio/data";
import type { StudioData } from "../../src/studio/types";
import { PathCheck } from "../../src/transport/path-check";
import { circuit, copyOf, removeFolders } from "./terminal";

const UNKNOWN = "line vty\n exec-timeout 5 0\n";

function serverHas(config: (rendered: string) => string) {
    return spyOn(ProjectPlatform.prototype, "read").mockImplementation(async function (this: ProjectPlatform, device: Device) {
        return config(this.render(device));
    });
}

afterEach(() => mock.restore());
afterAll(removeFolders);

test("validate accepts a device with an adapter of the project", async () => {
    const { output, exitCode } = await circuit(copyOf("route-server"), ["validate"]);
    expect(output).toContain("✔ 1 device(s), no errors.");
    expect(exitCode).toBe(0);
});

test("diff shows the changes of an adapter", async () => {
    serverHas((text) => text.replace("log syslog informational", "log syslog errors"));
    const { output, exitCode } = await circuit(copyOf("route-server"), ["diff", "rs-01"]);
    expect(output).toContain("+ log syslog informational");
    expect(exitCode).toBe(1);
});

test("diff shows a line that the adapter does not know, and --experimental keeps it", async () => {
    serverHas((text) => `${text}${UNKNOWN}`);
    const stopped = await circuit(copyOf("route-server"), ["diff", "rs-01"]);
    expect(stopped.output).toContain("The adapter frr does not know these lines of the device:\n    line vty\n");
    expect(stopped.exitCode).toBe(1);

    const kept = await circuit(copyOf("route-server"), ["diff", "rs-01", "--experimental"]);
    expect(kept.output).toContain("These lines stay on the device\n    line vty");
    expect(kept.output).not.toContain("matches its config");
    expect(kept.exitCode).toBe(0);
});

test("apply sends the changes of an adapter after you agree", async () => {
    serverHas((text) => text.replace("log syslog informational", "log syslog errors"));
    spyOn(PathCheck, "measure").mockResolvedValue(undefined);
    const apply = spyOn(ProjectPlatform.prototype, "apply").mockResolvedValue(undefined);
    const { exitCode } = await circuit(copyOf("route-server"), ["apply", "rs-01"], { answers: [true] });
    expect(exitCode).toBe(0);
    expect(apply).toHaveBeenCalledTimes(1);
});

test("apply tells the user that the adapter has no apply, and does not connect to the device", async () => {
    const read = serverHas((text) => text);
    const folder = copyOf("route-server");
    const file = join(folder, "adapters", "frr", "index.ts");
    writeFileSync(file, readFileSync(file, "utf8").replace(/ {4}apply: \{[\s\S]*?\n {4}\},\n/, ""));
    const { output, exitCode } = await circuit(folder, ["apply", "rs-01", "--confirm"]);
    expect(output).toContain("rs-01: `circuit apply` is not available, because the adapter frr does not have the field `apply`.");
    expect(exitCode).toBe(1);
    expect(read).not.toHaveBeenCalled();
});

test("Studio shows the config and the ports of a device with an adapter of the project", async () => {
    const data = (await StudioDataReader.gather(copyOf("route-server"))) as StudioData;
    expect(data.findings).toEqual([]);
    expect(data.rendered["rs-01"]).toStartWith("log syslog informational\n");
    expect(data.portNamesOnDevice["rs-01"]).toEqual({ "10g-1": "enp1s0f0", "10g-2": "enp1s0f1" });
    expect(() => JSON.stringify(data)).not.toThrow();
});
