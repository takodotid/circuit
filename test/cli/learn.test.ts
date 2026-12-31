import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { RouterOsLearn } from "../../src/platforms/routeros/learn";
import { FakeSshDevice } from "../platforms/fake-ssh";
import { RouterOsHardware } from "../platforms/routeros-hardware";
import { circuit, newFolder, removeFolders } from "./terminal";
import type { Answer } from "./terminal";

const PASSWORD = FakeSshDevice.PASSWORD;
const NETWORK = "export const as64500 = circuit({\n    asn: 64500,\n    sites: {},\n});\n";
const ADD = "Add this model to circuit.ts?";

let answers: Record<string, string> = {};
let port = 0;
const router = new FakeSshDevice(["admin+ct300w"], (command) => answers[command] ?? "");

beforeAll(async () => {
    port = await router.listen();
});
afterAll(() => {
    router.close();
    removeFolders();
});

const learn = async (given: Answer[], text = NETWORK, args = ["127.0.0.1", "--user", "admin"]) => {
    answers = RouterOsHardware.answers("CCR2116-12G-4S+", RouterOsHardware.ccr2116());
    const folder = newFolder({ "circuit.ts": text });
    const result = await circuit(folder, ["learn", ...args, "--port", String(port)], { answers: given });
    return { ...result, file: readFileSync(join(folder, "circuit.ts"), "utf8") };
};

test("learn reads a router, shows its hardware, and adds the model to circuit.ts after a question", async () => {
    const { output, exitCode, file } = await learn([PASSWORD, true]);

    expect(output).toContain(`MikroTik RouterOS 7.24.8, CCR2116-12G-4S+
  ports           10g: 4 (sfp-sfpplus1 to sfp-sfpplus4), 1g: 13 (ether1 to ether13)
  switch chip     98DX3255
  serial console  yes
? ${ADD}
`);
    expect(output).toContain('Circuit added the model to circuit.ts. Write `model: "CCR2116-12G-4S+"` in the file of the device.');
    expect(output).not.toContain(PASSWORD);
    expect(exitCode).toBe(0);
    expect(file).toBe(`export const as64500 = circuit({
    asn: 64500,
    sites: {},
    models: {
        routeros: {
            "CCR2116-12G-4S+": {
                ports: { "10g": 4, "1g": 13 },
                spelling: { "10g": "sfp-sfpplus{n}", "1g": "ether{n}" },
                switch_chip: "98DX3255",
            },
        },
    },
});
`);
    expect(new Set(router.commands)).toEqual(new Set(Object.keys(answers)));
});

test("without arguments, learn shows a prompt for the address and the user", async () => {
    const { output, file } = await learn(["router", "127.0.0.1", "admin", PASSWORD, false], NETWORK, []);

    expect(output).toContain("Type an IP address, such as 192.0.2.1.");
    expect(output).toContain("Circuit made no changes.");
    expect(file).toBe(NETWORK);
});

test("in a project with two networks, learn shows a list of them", async () => {
    const { file } = await learn([PASSWORD, "as64501", true], `${NETWORK}${NETWORK.replaceAll("64500", "64501")}`);

    expect(file).toStartWith(NETWORK);
    expect(file.slice(NETWORK.length)).toContain('"CCR2116-12G-4S+"');
});

test("learn does not change a model that circuit.ts has, or models that come from a different file", async () => {
    const present = 'export const as64500 = circuit({ models: { routeros: { "CCR2116-12G-4S+": {} } } });\n';
    const known = await learn([PASSWORD], present);
    expect(known.output).toContain(
        "circuit.ts has the model CCR2116-12G-4S+ in models.routeros. To learn it again, first remove it there."
    );
    expect(known.exitCode).toBe(1);
    expect(known.file).toBe(present);

    const elsewhere = 'import { models } from "./models";\nexport const as64500 = circuit({ models });\n';
    const shown = await learn([PASSWORD], elsewhere);
    expect(shown.output).toContain("Circuit cannot change models in circuit.ts. Add this text to circuit():\n    models: {\n");
    expect(shown.file).toBe(elsewhere);
});

test("a file without the format of Circuit keeps all its other lines", async () => {
    const { file } = await learn([PASSWORD, true], "export const as64500 = circuit({\n  asn:   64500,\n});\n");

    expect(file).toStartWith("export const as64500 = circuit({\n  asn:   64500,\n    models: {\n");
});

test("learn does not add a model that Circuit has", async () => {
    answers = RouterOsHardware.answers("RB5009UG+S+", {});
    const folder = newFolder({ "circuit.ts": NETWORK });
    const { output } = await circuit(folder, ["learn", "127.0.0.1", "--user", "admin", "--port", String(port)], { answers: [PASSWORD] });

    expect(output).toContain('Circuit has this model. Write `model: "RB5009UG+S+"` in the file of the device.');
    expect(readFileSync(join(folder, "circuit.ts"), "utf8")).toBe(NETWORK);
    expect(router.commands.slice(-2)).toEqual([RouterOsLearn.RESOURCE, RouterOsLearn.BOARD]);
});

test("learn stops without a terminal, and for text that is not an address", async () => {
    const folder = newFolder({ "circuit.ts": NETWORK });

    const silent = await circuit(folder, ["learn", "192.0.2.1"]);
    expect(silent.output).toContain("`circuit learn` shows prompts. Run it in a terminal.");
    expect(silent.exitCode).toBe(1);

    const name = await circuit(folder, ["learn", "edge-01"], { answers: [] });
    expect(name.output).toContain("edge-01 is not an IP address. Write an address, such as 192.0.2.1.");
});
