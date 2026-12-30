// Forward error correction on a port. The RouterOS lines are as a CCR2216 with RouterOS 7.24.8 exported a 100G port to an Arista switch.

import { expect, test } from "bun:test";
import type { Port } from "../../src/config/interfaces";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";

type Fec = NonNullable<Port<string, string, string, string>["fec"]>;

/** A device with one port in use. */
function withPort(platform: string, model: string, port: string, settings: { speed?: "10g" | "40g" | "100g"; fec?: Fec }): Device {
    return {
        name: "edge-01",
        site: "dc-1",
        platform,
        model,
        connection: { host: "192.0.2.1", user: "operator" },
        interfaces: { ethernet: { [port]: settings } },
    } as Device;
}

const ccr = (port: string, settings: { speed?: "10g" | "40g" | "100g"; fec?: Fec }) =>
    withPort("routeros", "CCR2216-1G-12XS-2XQ", port, settings);

/** What RouterOS sends to bring `current` to the device's config, on its second 100G port. */
function sent(device: Device, current: string): string[] {
    const routeros = Platforms.get("routeros");
    const { steps, problems } = routeros.plan(routeros.render(device), current, { secrets: false, rollback: 10 });
    expect(problems).toEqual([]);
    return steps.flatMap((step) => step.send).filter((line) => line.includes("qsfp28-2-1"));
}

const printed = (fec: string) =>
    `/interface ethernet\nset [ find default-name=qsfp28-2-1 ] auto-negotiation=no ${fec}speed=100G-baseSR4-LR4\n`;

test("RouterOS writes each FEC mode by its own name, and plans nothing on a port that has it", () => {
    const names: Record<Fec, string> = { rs: "fec91", base_r: "fec74", off: "off" };
    for (const [fec, name] of Object.entries(names) as [Fec, string][])
        expect(Platforms.get("routeros").render(ccr("25g-1", { fec }))).toContain(`set [ find default-name=sfp28-1 ] fec-mode=${name}\n`);

    expect(sent(ccr("100g-2", { speed: "100g", fec: "rs" }), printed("fec-mode=fec91 "))).toEqual([]);
});

test("a RouterOS port's FEC set by hand is set back to auto, and one at auto is no change", () => {
    const device = ccr("100g-2", { speed: "100g" });

    expect(sent(device, printed("fec-mode=fec91 "))).toEqual(["/interface ethernet set [ find default-name=qsfp28-2-1 ] fec-mode=auto"]);
    expect(sent(device, printed("fec-mode=auto "))).toEqual([]);
    expect(sent(device, printed(""))).toEqual([]);
});

test("RouterOS refuses a FEC mode the port's speed doesn't have", () => {
    const refused = (port: string, settings: Parameters<typeof ccr>[1]) =>
        Platforms.get("routeros")
            .unsupported(ccr(port, settings))
            .filter((message) => message.includes(".fec"));

    expect(refused("100g-2", { fec: "base_r" })).toEqual([
        "interfaces.ethernet.100g-2.fec base_r, which RouterOS doesn't have at the port's speed: it has rs at 25g, 50g, and 100g, and base_r at 25g, 40g, and 50g",
    ]);
    expect(refused("100g-2", { speed: "40g", fec: "rs" })).toHaveLength(1);
    expect(refused("25g-1", { speed: "10g", fec: "rs" })).toHaveLength(1);
    expect(refused("1g-1", { fec: "off" })).toHaveLength(1);
    expect(refused("100g-2", { speed: "40g", fec: "base_r" })).toEqual([]);
    expect(refused("100g-2", { fec: "rs" })).toEqual([]);
});

test("every other platform refuses FEC", () => {
    const others = [
        ["vrp", "CE6855-48S6Q-HI", "40g-1"],
        ["raisecom-ros", "RAX721-C-6C48", "100g-1"],
        ["junos", "QFX5100-48S-6Q", "40g-1"],
        ["fortios", "FG-3700D", "40g-1"],
        ["eos", "DCS-7060CX-32S", "100g-1"],
    ] as const;

    for (const [platform, model, port] of others)
        expect(
            Platforms.get(platform)
                .unsupported(withPort(platform, model, port, { fec: "rs" }))
                .join("\n")
        ).toContain(`interfaces.ethernet.${port}.fec`);
});
