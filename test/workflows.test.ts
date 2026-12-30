import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

type Step = { name?: string; if?: string; run?: string };
type Workflow = {
    on: Record<string, unknown>;
    concurrency?: { group: string; "cancel-in-progress": unknown };
    jobs: Record<string, { steps?: Step[] }>;
};

const root = join(import.meta.dir, "..");
const workflows = join(root, ".github", "workflows");
const files = readdirSync(workflows).filter((file) => file.endsWith(".yml"));
const workflow = (file: string) => Bun.YAML.parse(readFileSync(join(workflows, file), "utf8")) as Workflow;
const stepsOf = (file: string) => Object.values(workflow(file).jobs).flatMap(({ steps }) => steps ?? []);

test("each step of a workflow has a name", () => {
    const unnamed = files.flatMap((file) =>
        stepsOf(file).flatMap((step, index) => (step.name ? [] : [`${file}: step ${index + 1} has no name.`]))
    );

    expect(unnamed).toEqual([]);
});

test("a new commit on a pull request stops the previous run of each workflow", () => {
    const wasteful = files.filter((file) => {
        const { on, concurrency } = workflow(file);
        return "pull_request" in on && !(concurrency?.group.includes("github.ref") && concurrency["cancel-in-progress"]);
    });

    expect(wasteful).toEqual([]);
});

test("the devices workflow runs each CHR test one time", () => {
    const tests = readdirSync(join(root, "test", "platforms")).filter((file) => /^routeros-chr.*\.test\.ts$/.test(file));
    const done = stepsOf("devices.yml").flatMap(({ run }) => /^bun test test\/platforms\/(\S+)$/.exec(run ?? "")?.[1] ?? []);

    expect(done.toSorted()).toEqual(tests.toSorted());
});

test("the user roles come before a test that adds permanent settings, and the test of the restore comes last", () => {
    const group = stepsOf("devices.yml").filter((step) => step.if === "matrix.group == 'te'");

    expect(group.at(0)!.run).toEndWith("routeros-chr-user-roles.test.ts");
    expect(group.at(-1)!.run).toEndWith("routeros-chr-restore.test.ts");
});

test("a released binary does not read `.env` or `bunfig.toml`, and runs on x64 processors without AVX2", () => {
    const build = readFileSync(join(root, "scripts", "build.ts"), "utf8");
    const x64Targets = [...build.matchAll(/"(bun-\w+-x64[\w-]*)"/g)].map(([, target]) => target!);

    expect(build).toContain('"--no-compile-autoload-dotenv"');
    expect(build).toContain('"--no-compile-autoload-bunfig"');
    expect(x64Targets).not.toEqual([]);
    expect(x64Targets.filter((target) => !target.endsWith("-baseline"))).toEqual([]);
});
