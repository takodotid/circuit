import { expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";

const TWO_RATES = { cir: "100M", bc: 1_250_000, pir: "200M", be: 2_500_000, exceed: { dscp: "af12" } } as const;

function device(platform: string, model: string, interfaces: object): Device {
    const written = {
        name: "edge-01",
        site: "lab",
        platform,
        model,
        connection: { host: "192.0.2.10", user: "netops" },
        system: { users: { root: { role: "admin", password: { secret: "ROOT" } } } },
        switching: { vlans: { hosts: { id: 10 } } },
        interfaces,
    };
    return written as Device;
}

const twoRates = (found: string[]) => found.filter((message) => message.includes("two rates"));

test("validate accepts two rates with a burst for each and the DSCP of the packets above the rate, and finds a part that is missing", () => {
    const sample = device("routeros", "CHR", {
        ethernet: {
            "virtual-2": { addresses: ["192.0.2.1/30"], rate_limit: { input: TWO_RATES } },
            "virtual-3": {
                addresses: ["198.51.100.1/30"],
                rate_limit: { input: { cir: "200M", bc: 0, pir: "100M", be: 1.5, exceed: { dscp: "af14" } } },
            },
            "virtual-4": { addresses: ["203.0.113.1/30"], rate_limit: { output: { cir: "100M", bc: 1000, pir: "200M" } } },
            "virtual-5": { addresses: ["203.0.113.5/30"], rate_limit: { output: { cir: "100M", bc: 1000, be: 2000 } } },
        },
    });

    const messages = Checks.run([sample], undefined).map((finding) => finding.message);
    expect(messages.filter((message) => message.includes("rate_limit") && !message.startsWith("routeros cannot"))).toEqual([
        "interfaces.ethernet.virtual-3.rate_limit.input.pir 100M is less than cir 200M, but the peak rate cannot be less than the committed rate (RFC 2698). Write 200M or more.",
        "interfaces.ethernet.virtual-3.rate_limit.input.bc 0 is not an integer of 1 or more, in bytes. Each rate must have a burst (RFC 2698).",
        "interfaces.ethernet.virtual-3.rate_limit.input.be 1.5 is not an integer of 1 or more, in bytes. Each rate must have a burst (RFC 2698).",
        "interfaces.ethernet.virtual-4.rate_limit.output.be undefined is not an integer of 1 or more, in bytes. Each rate must have a burst (RFC 2698).",
        'interfaces.ethernet.virtual-4.rate_limit.output.exceed is not set. Write the DSCP of the packets between cir and pir, such as { dscp: "af12" }.',
        "interfaces.ethernet.virtual-5.rate_limit.output has a key for two rates (be or exceed), but it has no pir. Write pir, which is the peak rate, or remove the key.",
        'interfaces.ethernet.virtual-3.rate_limit.input.exceed.dscp "af14" is not a DSCP name. The nearest name is af11.',
    ]);
});

test("each platform rejects two rates, and the error gives the cause", () => {
    const refusals = (platform: string, model: string, port: string, settings: object) =>
        twoRates(Platforms.get(platform).unsupported(device(platform, model, { ethernet: { [port]: settings } })));

    expect(refusals("routeros", "CHR", "virtual-2", { addresses: ["192.0.2.1/30"], rate_limit: { input: TWO_RATES } })).toEqual([
        "interfaces.ethernet.virtual-2.rate_limit.input with two rates: RouterOS has no policer with two rates (RFC 2698). A queue shapes, and the limit of the firewall polices one rate. Write one rate.",
    ]);
    expect(refusals("fortios", "FG-3700D", "sfp-28", { addresses: ["192.0.2.1/30"], rate_limit: { output: TWO_RATES } })).toEqual([
        "interfaces.ethernet.sfp-28.rate_limit.output, two rates: The shaper of a FortiGate marks packets by the measured rate, and has no burst. It does not use the two buckets of RFC 2698. Write one rate.",
    ]);
    expect(refusals("junos", "QFX5100-48S-6Q", "sfp-1", { access_vlan: "hosts", rate_limit: { input: TWO_RATES } })).toEqual([
        "interfaces.ethernet.sfp-1.rate_limit.input: The limit has two rates. A QFX5100 gives the packets above cir a loss priority. Only a rewrite rule writes a DSCP from it, and that rule changes all packets of each class. Write one rate.",
    ]);
    expect(refusals("vrp", "CE6855-48S6Q-HI", "sfp-1", { access_vlan: "hosts", rate_limit: { input: TWO_RATES } })).toEqual([
        "interfaces.ethernet.sfp-1.rate_limit.input, two rates: Above the first rate, CAR on a CE6855 can set a service class and a color, but not a DSCP. Write one rate.",
    ]);
    expect(refusals("raisecom-ros", "RAX721-C-6C48", "sfp-1", { access_vlan: "hosts", rate_limit: { input: TWO_RATES } })).toEqual([
        "interfaces.ethernet.sfp-1.rate_limit.input, two rates: The switch polices them, but writes no DSCP on the packets above them. A policer sets only a local priority. Write one rate.",
    ]);
});
