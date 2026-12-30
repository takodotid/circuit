import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Advisory } from "../../src/cli/advisories";
import { Advisories } from "../../src/cli/advisories";

const HOUR_MS = 3_600_000;
const advisory: Advisory = {
    id: "GHSA-xxxx-xxxx-xxxx",
    summary: "An example",
    severity: "high",
    url: "https://github.com/advisories/GHSA-xxxx-xxxx-xxxx",
    affected: ["< 1.2.0"],
    patched: ["1.2.0"],
};

let home = "";
beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "circuit-advisories-"));
});
afterEach(() => {
    mock.restore();
    rmSync(home, { recursive: true, force: true });
});

const keepAnswer = (checked: number) => writeFileSync(join(home, "advisories.json"), JSON.stringify({ checked, advisories: [advisory] }));

test("Circuit does not connect to GitHub again while the last answer is new", async () => {
    const request = spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    keepAnswer(Date.now());

    expect(await Advisories.read(home)).toEqual({ advisories: [advisory], offline: false });
    expect(request).not.toHaveBeenCalled();
});

test("without a connection, Circuit uses the last answer of GitHub", async () => {
    spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    expect(await Advisories.read(home)).toEqual({ advisories: [], offline: true });

    keepAnswer(Date.now() - HOUR_MS);
    expect(await Advisories.read(home)).toEqual({ advisories: [advisory], offline: true });
});
