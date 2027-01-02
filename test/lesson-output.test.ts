import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { RouterFile } from "../docs/.vitepress/theme/academy/widgets/PlanEditor";
import { BrowserCode } from "./browser-code";
import type { Node } from "./browser-code";
import { diff, edge, example, office, project, root, switches, trunkTo, validate, vlansWithGuests } from "./lesson-projects";

const WIDGETS = "docs/.vitepress/theme/academy/widgets";
const CLEAN = /^✔ \d+ device\(s\), no errors\.$/m;

const widget = (name: string) => readFileSync(join(root, WIDGETS, name), "utf8");

async function validateAll(folders: string[]): Promise<string[]> {
    const outputs: string[] = [];
    for (const folder of folders) outputs.push(await validate(folder));
    return outputs;
}

function replaceLines(text: string, old: string, wanted: string): string {
    const lines = text.split("\n");
    const oldLines = old.split("\n").map((line) => line.trim());
    const at = lines.findIndex((_, index) => oldLines.every((line, offset) => lines[index + offset]?.trim() === line));
    if (at === -1) throw new Error(`The example does not have these lines:\n${old}`);
    return lines.toSpliced(at, oldLines.length, ...wanted.split("\n")).join("\n");
}

const button = (page: Node, label: string) => page.all("button").find((entry) => entry.content === label)!;
const codeIn = (page: Node) => page.all("CodeView").map((view) => String(view.props["code"]));

async function click(target: Node) {
    target.click();
    await Bun.sleep(0);
}

async function eachCombination(page: Node, visit: () => Promise<void>, questions = page.all("fieldset")): Promise<void> {
    const [question, ...others] = questions;
    if (!question) return visit();
    for (const choice of question.all("button")) {
        await click(choice);
        await eachCombination(page, visit, others);
    }
}

type Join = { name: string; from: string; file: string; index: string; list: [string, string]; changed: string[] };

const joins: Join[] = [
    {
        name: "MemberJoin.vue",
        from: "internet-exchange",
        file: "fastly",
        index: "members/index.ts",
        list: ["cloudflare, google]", "cloudflare, google, fastly]"],
        changed: ["ix-sw-01", "ix-sw-02"],
    },
    {
        name: "TenantJoin.vue",
        from: "colocation",
        file: "elemech",
        index: "tenants/index.ts",
        list: ["terramix]", "terramix, elemech]"],
        changed: ["edge-01", "tor-01"],
    },
];

for (const { name, from, file, index, list, changed } of joins) {
    test(`${name} shows the output of Circuit for each combination`, async () => {
        const page = await BrowserCode.render(`${WIDGETS}/${name}`);
        const original = project({}, from);
        const added = example(`${from}/${index}`)
            .replace(/^import /m, `import { ${file} } from "./${file}";\nimport `)
            .replace(...list);
        const shown: { folder: string; terminal: string }[] = [];

        await eachCombination(page, async () => {
            await click(button(page, "Run validate and diff"));
            const [text, terminal] = codeIn(page);
            shown.push({ folder: project({ [`${dirname(index)}/${file}.ts`]: text!, [index]: added }, from), terminal: terminal! });
        });

        const actual = await validateAll(shown.map(({ folder }) => folder));
        for (const [at, { folder }] of shown.entries()) {
            if (!CLEAN.test(actual[at]!)) continue;
            for (const device of changed) {
                const plan = await diff(device, original, folder);
                if (!plan.startsWith("✔")) actual[at] += `\n$ circuit diff ${device}\n${plan}`;
            }
        }
        expect(shown.length).toBeGreaterThan(5);
        expect(shown.map(({ terminal }) => terminal.trimEnd())).toEqual(actual);
    });
}

test("FixTheSite.vue shows the output of Circuit for each error", async () => {
    const page = await BrowserCode.render(`${WIDGETS}/FixTheSite.vue`);
    const original = example("single-site/sites/home/switch.ts");
    const shown: string[] = [];
    const folders: string[] = [];

    for (const tab of page.all("div", "tabs")[0]!.all("button")) {
        await click(tab);
        const [wrong] = codeIn(page);
        await click(button(page, "Run circuit validate"));
        shown.push(codeIn(page).at(-1)!);

        for (const fix of page.all("button").filter((entry) => entry.props["class"] === "ac-button")) {
            if (codeIn(page)[0] === wrong) await click(fix);
        }
        const [fixed] = codeIn(page);
        folders.push(project({ "sites/home/switch.ts": replaceLines(original, fixed!, wrong!) }, "single-site"));
    }

    expect(shown).toHaveLength(5);
    expect(shown).toEqual(await validateAll(folders));
});

test("LoginGate.vue shows the output of Circuit for a port in the management VLAN", async () => {
    const original = example("single-site/sites/home/switch.ts");
    const wrong = original.replace('"Guest access point", access_vlan: "guests"', '"Guest access point", access_vlan: "mgmt"');
    expect(wrong).not.toBe(original);

    const [, finding] = (await validate(project({ "sites/home/switch.ts": wrong }, "single-site"))).split("\n");
    expect(widget("LoginGate.vue")).toContain(`"${finding}"`);
});

test("ValidateCatch.vue shows the output of Circuit for each error", async () => {
    const page = await BrowserCode.render(`${WIDGETS}/ValidateCatch.vue`);
    const shown: string[] = [];
    const folders: string[] = [];

    for (const choice of page.all("button")) {
        await click(choice);
        const [text, terminal] = codeIn(page);
        shown.push(terminal!);
        folders.push(office(text!));
    }

    expect(shown).toHaveLength(5);
    expect(shown).toEqual(await validateAll(folders));
});

test("PlanEditor.vue shows the plan of Circuit for each set of edits", async () => {
    const original = RouterFile.of({ describe: false, removeIntern: false, dns: false, drift: false }).text;
    const withPortOn = original.replace("        ethernet: {\n", '        ethernet: {\n            "sfp-5": {},\n');
    const [router, changedByHand] = [office(original), office(withPortOn)];
    const actual: Record<string, string> = {};

    for (let set = 0; set < 16; set++) {
        const [describe, removeIntern, dns, drift] = [8, 4, 2, 1].map((bit) => Boolean(set & bit)) as [boolean, boolean, boolean, boolean];
        const edits = { describe, removeIntern, dns, drift };
        const wanted = office(RouterFile.of(edits).text);
        actual[RouterFile.key(edits)] = `${await diff("router", drift ? changedByHand : router, wanted)}\n`;
    }

    expect(RouterFile.PLANS).toEqual(actual);
});

const newPorts = [
    {
        from: "single-site",
        file: "sites/home/switch.ts",
        after: '"sfp-4"',
        port: '"sfp-5": { description: "Printer", access_vlan: "home", stp: { edge: true } },',
        device: "switch",
        widgets: ["SiteCommands.vue"],
    },
    {
        from: "colocation",
        file: "tenants/terramix.ts",
        after: '"sfp-2"',
        port: '"sfp-3": { description: "terramix server 3", trunk_vlans: ["terramix-internet", "terramix-private"] },',
        device: "tor-01",
        widgets: ["ChangeWalk.vue", "ChangeReview.vue"],
    },
];

for (const { from, file, after, port, device, widgets } of newPorts) {
    test(`${widgets.join(" and ")} show the plan of Circuit for a new port`, async () => {
        const text = example(`${from}/${file}`);
        const end = text.indexOf("\n", text.indexOf(after));
        const changed = project({ [file]: `${text.slice(0, end)}\n${port}${text.slice(end)}` }, from);
        const plan = (await diff(device, project({}, from), changed)).split("\n").map((line) => JSON.stringify(line));

        for (const name of widgets) expect(widget(name).replace(/\s*\n\s*/g, " ")).toContain(plan.join(", "));
    });
}

type Quote = { widget: string; title: string; folder: () => string; values?: [actual: string | RegExp, inWidget: string][] };

const quotes: Quote[] = [
    {
        widget: "TagBits.vue",
        title: "a VLAN ID above 4094",
        folder: () => switches({ switch: vlansWithGuests(4095) }),
        values: [["4095", "${value}"]],
    },
    { widget: "TagBits.vue", title: "the VLAN ID of home", folder: () => switches({ switch: vlansWithGuests(20) }) },
    { widget: "TagBits.vue", title: "the VLAN ID of cameras", folder: () => switches({ switch: vlansWithGuests(40) }) },
    {
        widget: "TrunkTags.vue",
        title: "two ends that have different VLANs",
        folder: () => switches({ "switch-a": trunkTo("switch-b", '"home", "guests"'), "switch-b": trunkTo("switch-a", '"home"') }),
        values: [
            [/^(\s*error  )switch-[ab]/gm, "$1${end}"],
            [/but switch-[ab]/g, "but ${far}"],
            [/(qsfp-1 has )VLANs? [\d, ]+ tagged, but/g, "$1${words(end)}, but"],
            [/VLANs? [\d, ]+ tagged/g, "${words(far)}"],
        ],
    },
    {
        widget: "EdgeDecisions.vue",
        title: "no import policy",
        folder: () => edge((text) => text.replace('                    import_policy: "transit-import",\n', "")),
    },
    {
        widget: "EdgeDecisions.vue",
        title: "an export policy that accepts all routes",
        folder: () => edge((text) => text.replace('                { description: "Nothing else leaves", then: "reject" },\n', "")),
    },
    {
        widget: "BgpSession.vue",
        title: "an incorrect address of Hurricane Electric and no AS number",
        folder: () =>
            edge((text) =>
                text
                    .replace('address: "203.0.113.1",\n                    remote_as: 6939,', 'address: "203.0.113",')
                    .replaceAll(/^.*communities: .*\n/gm, "")
                    .replace("bgpNeighbors()", "[]")
            ),
        values: [["203.0.113'", "${typedAddress}'"]],
    },
    {
        widget: "RouteLeak.vue",
        title: "an export policy that accepts all routes",
        folder: () =>
            edge((text) =>
                text
                    .replace(
                        "neighbors: {\n",
                        'neighbors: {\n as64510: { address: "192.0.2.20", remote_as: 64510, role: "provider", import_policy: "as64510-import", export_policy: "everything", max_prefixes: 1_200_000 },\n'
                    )
                    .replace("policies: {\n", 'policies: {\n everything: [{ then: "accept" }],\n "as64510-import": [{ then: "reject" }],\n')
            ),
    },
    {
        widget: "VrfSplit.vue",
        title: "the same address on two ports",
        folder: () =>
            office(
                RouterFile.of({ describe: false, removeIntern: false, dns: false, drift: false })
                    .text.replace('name: "router"', 'name: "pe-01"')
                    .replace(
                        '192.168.10.1/24"] },',
                        '172.16.0.1/30"] },\n "sfp-2": { addresses: ["172.16.0.5/30"] },\n "sfp-3": { addresses: ["172.16.0.1/30"] },\n "sfp-4": { addresses: ["172.16.0.5/30"] },'
                    )
            ),
    },
];

for (const { widget: name, title, folder, values = [] } of quotes) {
    test(`${name} shows the errors of Circuit for ${title}`, async () => {
        const output = values.reduce((text, [actual, inWidget]) => text.replace(actual, inWidget), await validate(folder()));
        const errors = output.split("\n").slice(1, -2);
        expect(errors.length).toBeGreaterThan(0);

        const source = widget(name);
        for (const error of errors) expect(source).toContain(error.replace(/^\s*(?:error|warn)\s+(?:switch: )?/, ""));
    });
}
