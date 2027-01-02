import { expect, test } from "bun:test";
import { NetworkFile } from "../../src/cli/network-file";
import type { AddedModel } from "../../src/cli/network-file";

const MODEL: AddedModel = {
    platform: "routeros",
    model: "RB760iGS",
    spec: { ports: { rj45: 5 }, spelling: { rj45: "ether{n}" }, serial_console: false },
};
const added = (text: string, network = "as64500") => NetworkFile.read(text).with(network, MODEL);

test("the model goes after the last setting, and a comment stays on its line", () => {
    expect(added("export const as64500 = circuit({\n    asn: 64500,\n    sites: {}, // none\n});\n")).toBe(`export const as64500 = circuit({
    asn: 64500,
    sites: {}, // none
    models: {
        routeros: {
            RB760iGS: {
                ports: { rj45: 5 },
                spelling: { rj45: "ether{n}" },
                serial_console: false,
            },
        },
    },
});
`);
});

test("the model goes into the models that are there", () => {
    const text = (models: string) => `export const as64500 = circuit({ asn: 64500, models: { ${models} } });\n`;
    const other = "{ ports: {}, spelling: {} }";

    const samePlatform = added(text(`routeros: { "CCR2116-12G-4S+": ${other} }`))!;
    expect(samePlatform).toContain(`routeros: { "CCR2116-12G-4S+": ${other},\n            RB760iGS: {`);
    expect(NetworkFile.read(samePlatform).has("as64500", MODEL)).toBe(true);

    const otherPlatform = added(text(`junos: { "EX4300-24T": ${other} }`))!;
    expect(otherPlatform).toContain(`junos: { "EX4300-24T": ${other} },\n        routeros: {`);
    expect(NetworkFile.read(otherPlatform).has("as64500", MODEL)).toBe(true);
    expect(NetworkFile.read(text(`junos: { RB760iGS: ${other} }`)).has("as64500", MODEL)).toBe(false);
});

test("the file has the name of each network, and the model goes only into the selected one", () => {
    const text = "export const as64500 = circuit({ asn: 64500 });\nexport const as64501 = circuit({});\nexport default circuit({});\n";

    expect(NetworkFile.read(text).networks).toEqual(["as64500", "as64501", "default"]);
    expect(added(text, "as64501")).toStartWith(
        "export const as64500 = circuit({ asn: 64500 });\nexport const as64501 = circuit({\n    models: {"
    );
    expect(() => added(text, "as64502")).toThrow("circuit.ts has no network as64502.");
});

test("Circuit does not change models that come from a different file", () => {
    expect(added('import { models } from "./models";\nexport const as64500 = circuit({ models });\n')).toBeUndefined();
    expect(NetworkFile.source(MODEL)).toStartWith("    models: {\n        routeros: {\n            RB760iGS: {\n");
});

test("the adapter goes into the list of adapters", () => {
    const withAdapter = (settings: string) =>
        NetworkFile.read(`export const as64500 = circuit({ ${settings} });\n`).withAdapter("as64500", "nxos", "./adapters/nxos");
    const result = (settings: string) => `import { nxos } from "./adapters/nxos";\nexport const as64500 = circuit({ ${settings} });\n`;

    expect(withAdapter("adapters: [frr]")).toBe(result("adapters: [frr, nxos]"));
    expect(withAdapter("adapters: []")).toBe(result("adapters: [nxos]"));
    expect(withAdapter("asn: 64500")).toBe(result("asn: 64500,\n    adapters: [nxos],"));
    expect(withAdapter("adapters")).toBeUndefined();
});
