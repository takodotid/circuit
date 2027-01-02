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

test("a CCR2216 with 7.24.8 gives its ports, but the router does not tell that `ether1` is the management port", async () => {
    const quad = (port: number) => ({
        [`qsfp28-${port}-1`]: HUNDRED,
        [`qsfp28-${port}-2`]: LANE,
        [`qsfp28-${port}-3`]: `${LANE};50G-baseCR2`,
        [`qsfp28-${port}-4`]: LANE,
    });
    const ports = { ether1: GIGABIT, ...quad(1), ...quad(2), ...RouterOsHardware.numbered("sfp28-", 12, LANE) };
    const router = learn("CCR2216-1G-12XS-2XQ", ports, { [RouterOsLearn.SWITCHES]: '0  name="switch1" type=Marvell-98DX8525' });

    const gigabit = ["10m", "100m", "1g"];
    expect(await router.spec()).toEqual({
        ports: { qsfp: 2, sfp: 12, rj45: 1 },
        spelling: { qsfp: "qsfp28-{n}-1", sfp: "sfp28-{n}", rj45: "ether{n}" },
        speeds: {
            qsfp: [...gigabit, "2.5g", "10g", "25g", "40g", "50g", "100g"],
            sfp: [...gigabit, "2.5g", "10g", "25g"],
            rj45: gigabit,
        },
        switch_chip: "98DX8525",
    } as never);
    expect(await router.read()).toEqual({ os: "MikroTik RouterOS 7.24.8", model: "CCR2216-1G-12XS-2XQ" });
});

test("an RB5009 gives the same model that Circuit has, with an `ether1` that is faster than the other ports", async () => {
    const ports = { ether1: `${GIGABIT};2.5G-baseT`, ...RouterOsHardware.numbered("ether", 7, GIGABIT, 2), "sfp-sfpplus1": TEN };
    const router = learn("RB5009UG+S+", ports, {
        [RouterOsLearn.SWITCHES]: '0  name="switch1" type=Marvell-88E6393X',
        [RouterOsLearn.SERIAL_PORTS]: "",
    });

    const { speeds, ...spec } = await router.spec();
    const { speeds: _, ...known } = MODELS.routeros["RB5009UG+S+"];
    expect(spec).toEqual(known);
    expect(speeds!["rj45"]).toEqual({ "1": ["10m", "100m", "1g", "2.5g"], "2-8": ["10m", "100m", "1g"] });
});

test("a model that Circuit does not have gives its ports, its switch chip, and its serial console", async () => {
    expect(await learn("CCR2116-12G-4S+", RouterOsHardware.ccr2116()).read()).toEqual({
        os: "MikroTik RouterOS 7.24.8",
        model: "CCR2116-12G-4S+",
        spec: {
            ports: { sfp: 4, rj45: 13 },
            spelling: { sfp: "sfp-sfpplus{n}", rj45: "ether{n}" },
            speeds: { sfp: ["10m", "100m", "1g", "10g"], rj45: ["10m", "100m", "1g"] },
            switch_chip: "98DX3255",
        },
    });
});

test("two types of port can have the same speed, and a model without a switch chip has none", async () => {
    const ports = { sfp1: GIGABIT, ...RouterOsHardware.numbered("ether", 5, GIGABIT) };
    const changes = { [RouterOsLearn.SWITCHES]: "bad command name switch (line 1 column 21)", [RouterOsLearn.SERIAL_PORTS]: "" };

    expect(await learn("RB760iGS", ports, changes).spec()).toEqual({
        ports: { rj45: 5, sfp: 1 },
        spelling: { rj45: "ether{n}", sfp: "sfp{n}" },
        speeds: { rj45: ["10m", "100m", "1g"], sfp: ["10m", "100m", "1g"] },
        serial_console: false,
    });
});

test("two families of the same cage keep the numbers of the front, thus the second family has a different type", async () => {
    const ports = {
        ...RouterOsHardware.numbered("sfp-sfpplus", 2, TEN),
        ...RouterOsHardware.numbered("sfp28-", 2, LANE),
        combo1: GIGABIT,
        "qsfp56-dd-1-1": HUNDRED,
    };
    const { ports: found, spelling } = await learn("CCR-LAB", ports).spec();

    expect(found).toEqual({ qsfpdd: 1, sfp: 2, sfp28: 2, combo: 1 });
    expect(spelling).toMatchObject({ sfp: "sfp-sfpplus{n}", sfp28: "sfp28-{n}", qsfpdd: "qsfp56-dd-{n}-1" });
});

test("Circuit knows a switch chip from the name with its vendor", () => {
    expect(RouterOsSwitchChips.named("Atheros-8327")).toBe("Atheros8327");
    expect(RouterOsSwitchChips.named("MediaTek-MT7621")).toBe("MT7621");
    expect(RouterOsSwitchChips.named("IPQ-PPE")).toBe("IPQ-PPE");
    expect(RouterOsSwitchChips.named("Marvell-98DX9999")).toBe("98DX9999");
});

test("a port that Circuit cannot give a name stops the command", async () => {
    const refused = (ports: Record<string, string>) => learn("RB760iGS", ports).spec();

    await expect(refused({})).rejects.toThrow(`The device showed no Ethernet ports. ${MANUAL}`);
    await expect(refused({ "Port 1": GIGABIT })).rejects.toThrow(`Circuit does not know the port name Port 1. ${MANUAL}`);
    await expect(refused({ ether1: "" })).rejects.toThrow(`The router did not show the maximum speed of ether1. ${MANUAL}`);
    await expect(refused({ ether1: GIGABIT, ether3: GIGABIT })).rejects.toThrow(
        `The rj45 ports of the device are not in sequence at ether3. ${MANUAL}`
    );
});

test("a different OS, a different version, or two switch chips stop the command", async () => {
    const answer = (command: string, text: string) => learn("RB760iGS", { ether1: GIGABIT }, { [command]: text }).read();

    await expect(answer(RouterOsLearn.RESOURCE, "Error: Unrecognized command")).rejects.toThrow(
        "The device did not reply as a RouterOS router."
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
