import { expect, test } from "bun:test";
import type { Port } from "../../src/config/interfaces";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";

type Fec = NonNullable<Port<string, string, string, string>["fec"]>;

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

function sent(device: Device, current: string): string[] {
    const routeros = Platforms.get("routeros");
    const { steps, problems } = routeros.plan(routeros.render(device), current, { secrets: false, rollback: 10 });
    expect(problems).toEqual([]);
    return steps.flatMap((step) => step.send).filter((line) => line.includes("qsfp28-2-1"));
}

const printed = (fec: string) =>
    `/interface ethernet\nset [ find default-name=qsfp28-2-1 ] auto-negotiation=no ${fec}speed=100G-baseSR4-LR4\n`;

test("RouterOS writes each FEC mode with its name on the router, and the plan for a port with that mode is empty", () => {
    const names: Record<Fec, string> = { rs: "fec91", base_r: "fec74", off: "off" };
    for (const [fec, name] of Object.entries(names) as [Fec, string][])
        expect(Platforms.get("routeros").render(ccr("sfp-1", { fec }))).toContain(`set [ find default-name=sfp28-1 ] fec-mode=${name}\n`);

    expect(sent(ccr("qsfp-2", { speed: "100g", fec: "rs" }), printed("fec-mode=fec91 "))).toEqual([]);
});

test("RouterOS resets a manual FEC setting on a port to auto, and auto on a port is no change", () => {
    const device = ccr("qsfp-2", { speed: "100g" });

    expect(sent(device, printed("fec-mode=fec91 "))).toEqual(["/interface ethernet set [ find default-name=qsfp28-2-1 ] fec-mode=auto"]);
    expect(sent(device, printed("fec-mode=auto "))).toEqual([]);
    expect(sent(device, printed(""))).toEqual([]);
});

test("RouterOS rejects a FEC mode that is not available at the speed of the port", () => {
    const refused = (port: string, settings: Parameters<typeof ccr>[1]) =>
        Platforms.get("routeros")
            .unsupported(ccr(port, settings))
            .filter((message) => message.includes(".fec"));

    expect(refused("qsfp-2", { fec: "base_r" })).toEqual([
        "interfaces.ethernet.qsfp-2.fec base_r: RouterOS does not have this mode at the speed of the port. It has rs at 25g, 50g, and 100g, and base_r at 25g, 40g, and 50g. Write a mode that the speed has.",
    ]);
    expect(refused("qsfp-2", { speed: "40g", fec: "rs" })).toHaveLength(1);
    expect(refused("sfp-1", { speed: "10g", fec: "rs" })).toHaveLength(1);
    expect(refused("mgmt-1", { fec: "off" })).toHaveLength(1);
    expect(refused("qsfp-2", { speed: "40g", fec: "base_r" })).toEqual([]);
    expect(refused("qsfp-2", { fec: "rs" })).toEqual([]);
});

test("all other platforms reject FEC", () => {
    const others = [
        ["vrp", "CE6855-48S6Q-HI", "qsfp-1"],
        ["raisecom-ros", "RAX721-C-6C48", "qsfp-1"],
        ["junos", "QFX5100-48S-6Q", "qsfp-1"],
        ["fortios", "FG-3700D", "qsfp-1"],
        ["eos", "DCS-7060CX-32S", "qsfp-1"],
    ] as const;

    for (const [platform, model, port] of others)
        expect(
            Platforms.get(platform)
                .unsupported(withPort(platform, model, port, { fec: "rs" }))
                .join("\n")
        ).toContain(`interfaces.ethernet.${port}.fec`);
});
