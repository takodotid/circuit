import { expect, test } from "bun:test";
import { MODELS } from "../../src/config/models";
import { RouterOsLearn } from "../../src/platforms/routeros/learn";
import { RouterOsSwitchChips } from "../../src/platforms/routeros/switch-chips";
import { GIGABIT, RouterOsHardware } from "./routeros-hardware";

const TEN = `${GIGABIT};10G-baseSR-LR;10G-baseCR`;
const LANE = `${GIGABIT};2.5G-baseT;10G-baseCR;25G-baseSR-LR;25G-baseCR`;
const HUNDRED = `${LANE};50G-baseCR2;40G-baseCR4;100G-baseSR4-LR4;100G-baseCR4`;
const MANUAL = "Write the model manually, as https://circuit.tako.id/guide/project#a-new-model shows.";

const learn = (model: string, ports: Record<string, string>, changes: Record<string, string> = {}) => {
    const answers: Record<string, string> = RouterOsHardware.answers(model, ports, changes);
    const session = { run: async (command: string) => answers[command]!, close: () => {} };
    return { read: () => RouterOsLearn.read(session), spec: () => RouterOsLearn.spec(session) };
};

test("a CCR2216 with 7.24.8 gives the same model that Circuit has", async () => {
    const quad = (port: number) => ({
        [`qsfp28-${port}-1`]: HUNDRED,
        [`qsfp28-${port}-2`]: LANE,
        [`qsfp28-${port}-3`]: `${LANE};50G-baseCR2`,
        [`qsfp28-${port}-4`]: LANE,
    });
    const ports = { ether1: GIGABIT, ...quad(1), ...quad(2), ...RouterOsHardware.numbered("sfp28-", 12, LANE) };
    const router = learn("CCR2216-1G-12XS-2XQ", ports, { [RouterOsLearn.SWITCHES]: '0  name="switch1" type=Marvell-98DX8525' });

    const { limits: _, ...known } = MODELS.routeros["CCR2216-1G-12XS-2XQ"];
    expect(await router.spec()).toEqual(known);
    expect(await router.read()).toEqual({ os: "MikroTik RouterOS 7.24.8", model: "CCR2216-1G-12XS-2XQ" });
});

test("an RB5009 gives the same model that Circuit has, with an `ether1` that is faster than the other ports", async () => {
    const ports = { ether1: `${GIGABIT};2.5G-baseT`, ...RouterOsHardware.numbered("ether", 7, GIGABIT, 2), "sfp-sfpplus1": TEN };
    const router = learn("RB5009UG+S+", ports, {
        [RouterOsLearn.SWITCHES]: '0  name="switch1" type=Marvell-88E6393X',
        [RouterOsLearn.SERIAL_PORTS]: "",
    });

    expect(await router.spec()).toEqual(MODELS.routeros["RB5009UG+S+"]);
});

test("a model that Circuit does not have gives its ports, its switch chip, and its serial console", async () => {
    expect(await learn("CCR2116-12G-4S+", RouterOsHardware.ccr2116()).read()).toEqual({
        os: "MikroTik RouterOS 7.24.8",
        model: "CCR2116-12G-4S+",
        spec: {
            ports: { "10g": 4, "1g": 13 },
            spelling: { "10g": "sfp-sfpplus{n}", "1g": "ether{n}" },
            switch_chip: "98DX3255",
        },
    });
});

test("two types of port with one speed are two classes, and a model without a switch chip has none", async () => {
    const ports = { sfp1: GIGABIT, ...RouterOsHardware.numbered("ether", 5, GIGABIT) };
    const changes = { [RouterOsLearn.SWITCHES]: "bad command name switch (line 1 column 21)", [RouterOsLearn.SERIAL_PORTS]: "" };

    expect(await learn("RB760iGS", ports, changes).spec()).toEqual({
        ports: { "1g": 5, sfp: 1 },
        spelling: { "1g": "ether{n}", sfp: "sfp{n}" },
        serial_console: false,
    });
});

test("Circuit knows a switch chip from the name with its vendor", () => {
    expect(RouterOsSwitchChips.named("Atheros-8327")).toBe("Atheros8327");
    expect(RouterOsSwitchChips.named("MediaTek-MT7621")).toBe("MT7621");
    expect(RouterOsSwitchChips.named("IPQ-PPE")).toBe("IPQ-PPE");
    expect(RouterOsSwitchChips.named("Marvell-98DX9999")).toBe("98DX9999");
});

test("a port that Circuit cannot put in a class stops the command", async () => {
    const refused = (ports: Record<string, string>) => learn("RB760iGS", ports).spec();

    await expect(refused({})).rejects.toThrow(`The router showed no Ethernet ports. ${MANUAL}`);
    await expect(refused({ "Port 1": GIGABIT })).rejects.toThrow(`Circuit does not know the port name Port 1. ${MANUAL}`);
    await expect(refused({ ether1: "" })).rejects.toThrow(`The router did not show the maximum speed of ether1. ${MANUAL}`);
    await expect(refused({ ether1: GIGABIT, ether2: TEN, ether3: GIGABIT })).rejects.toThrow(
        `The 1g ports of the router are not in sequence at ether3. ${MANUAL}`
    );
});

test("a different OS, a different version, or two switch chips stop the command", async () => {
    const answer = (command: string, text: string) => learn("RB760iGS", { ether1: GIGABIT }, { [command]: text }).read();

    await expect(answer(RouterOsLearn.RESOURCE, "Error: Unrecognized command")).rejects.toThrow(
        "The device did not reply as a RouterOS router. `circuit learn` works only with RouterOS."
    );
    await expect(answer(RouterOsLearn.RESOURCE, "version: 6.49.18 (stable)\nboard-name: hEX S")).rejects.toThrow(
        "The router runs RouterOS 6.49.18. Circuit configures only RouterOS 7."
    );
    await expect(answer(RouterOsLearn.SWITCHES, "not enough permissions (9)")).rejects.toThrow(
        "The router did not show its switch chip: not enough permissions (9)"
    );
    await expect(answer(RouterOsLearn.SWITCHES, "0 type=Atheros-8327\n1 type=Atheros-8227")).rejects.toThrow(
        `The router has different switch chips: Atheros8327 and Atheros8227. A model has one. ${MANUAL}`
    );
});

test("Circuit identifies each command of the reader as a read", async () => {
    const { Platforms } = await import("../../src/platforms");
    const commands = Object.keys(RouterOsHardware.answers("RB760iGS", {}));

    expect(commands.filter((command) => !Platforms.get("routeros").readOnly(command))).toEqual([]);
});
