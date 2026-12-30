import { expect, test } from "bun:test";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const coreSwitch = Fixtures.device("platforms--example-core-switch");

test("the plan of example-core-switch is empty for the output of the device", () => {
    const adapter = Platforms.get("raisecom-ros");
    const rendered = adapter.render(coreSwitch);
    const printed = rendered
        .replace(
            /^snmp-server access (\S+) read internet usm authpriv$/m,
            "snmp-server access $1 read internet notify internet usm authpriv"
        )
        .replace(
            /^snmp-server user (\S+) authentication sha \S+ privacy aes128 \S+$/m,
            "snmp-server user $1 authkey sha <redacted> privkey  aes128 <redacted>"
        )
        .replace(/^interface port-channel (\d+)$/m, "interface port-channel $1\nportswitch");

    expect(printed).not.toEqual(rendered);

    const plan = adapter.plan(rendered, printed, { secrets: false, rollback: 10 });
    expect(plan.steps.flatMap((step) => step.show)).toEqual([]);
});

test("a Raisecom port without storm control in pps goes back to kbps", () => {
    const adapter = Platforms.get("raisecom-ros");
    const current = ["interface tengigabitethernet 1/3/12", "storm-control mode pps", "storm-control broadcast pps 1000"].join("\n");
    const desired = ["interface tengigabitethernet 1/3/12", "shutdown"].join("\n");

    const sent = adapter.plan(desired, current, { secrets: false, rollback: 10 }).steps.flatMap((step) => step.send);
    expect(sent).toContain("storm-control mode kbps");
    expect(sent).not.toContain("no storm-control mode");
});

test("the speed and duplex of a Raisecom port at auto give an empty plan", () => {
    const adapter = Platforms.get("raisecom-ros");
    const desired = ["interface tengigabitethernet 1/3/12", "shutdown"].join("\n");
    const current = ["interface tengigabitethernet 1/3/12", "duplex auto", "speed auto", "shutdown"].join("\n");

    expect(adapter.plan(desired, current, { secrets: false, rollback: 10 }).steps).toEqual([]);
});
