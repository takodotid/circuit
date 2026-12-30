import { beforeAll, expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import { DeviceChecks } from "../../src/checks/device";
import type { Device, Pseudowire } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const options = { secrets: false, rollback: 10 };
const routeros = Platforms.get("routeros");

let pe01: Device;
let pe02: Device;

beforeAll(async () => {
    const devices = await Fixtures.example("mpls-core");
    pe01 = devices["pe-01"]!;
    pe02 = devices["pe-02"]!;
});

const withPseudowires = (device: Device, pseudowire: Record<string, Pseudowire>): Device => ({
    ...device,
    interfaces: { ...device.interfaces, pseudowire },
});

const errors = (device: Device) =>
    DeviceChecks.run(device)
        .filter((finding) => finding.level === "error")
        .map((finding) => finding.message);

const sent = (desired: string, current: string) => routeros.plan(desired, current, options).steps.flatMap((step) => step.send);

test("RouterOS writes a pseudowire as a VPLS interface with its PW ID, on a bridge port of its VLAN with a split-horizon", () => {
    const desired = routeros.render(pe01);

    expect(desired).toContain(
        '/interface vpls\nadd cisco-static-id=201 comment="Clinic, to site 2 at pe-02" disabled=no name=pw-clinic peer=10.255.0.2 pw-control-word=enabled pw-l2mtu=1500\n'
    );
    expect(desired).toContain(
        "add bridge=bridge frame-types=admit-only-untagged-and-priority-tagged horizon=2 interface=pw-clinic pvid=201\n"
    );

    const printed = desired.replace("disabled=no name=pw-clinic", "disabled=no mac-address=02:90:98:64:A6:F7 name=pw-clinic");
    expect(routeros.plan(desired, printed, options).steps).toEqual([]);
});

test("RouterOS adds the VPLS interface before its bridge port, and removes the bridge port first, because the port uses the interface", () => {
    const desired = routeros.render(pe01);
    const without = routeros.render(withPseudowires(pe01, {}));

    const adding = sent(desired, without);
    const vpls = adding.findIndex((line) => line.startsWith("/interface vpls add"));
    const port = adding.findIndex((line) => line.startsWith("/interface bridge port add") && line.includes("interface=pw-clinic"));
    expect(vpls).toBeGreaterThan(-1);
    expect(port).toBeGreaterThan(vpls);

    const removing = sent(without, desired);
    expect(removing.indexOf("/interface bridge port remove [ find interface=pw-clinic ]")).toBeLessThan(
        removing.indexOf("/interface vpls remove [ find name=pw-clinic ]")
    );
});

test("RouterOS changes the peer and the PW ID of a pseudowire without a new interface", () => {
    const desired = routeros.render(pe01);
    const moved = routeros.render(
        withPseudowires(pe01, {
            ...pe01.interfaces!.pseudowire,
            "pw-clinic": { ...pe01.interfaces!.pseudowire!["pw-clinic"]!, peer: "10.255.0.3", pw_id: 202 },
        })
    );
    expect(sent(moved, desired)).toEqual(["/interface vpls set [ find name=pw-clinic ] cisco-static-id=202 peer=10.255.0.3"]);
});

test("a pseudowire goes to the LSR ID of a different PE through MPLS, has one PW ID for each peer, and has a pseudowire back", () => {
    expect(errors(pe01)).toEqual([]);
    expect(Checks.run([pe01, pe02], undefined).filter((finding) => finding.level === "error")).toEqual([]);

    const twice = withPseudowires(pe01, {
        "pw-a": { peer: "10.255.0.2", pw_id: 0, access_vlan: "clinic" },
        "pw-b": { peer: "10.255.0.1", pw_id: 7, access_vlan: "clinic" },
        "pw-c": { peer: "10.255.0.3", pw_id: 7, access_vlan: "clinic" },
        "pw-d": { peer: "10.255.0.3", pw_id: 7, access_vlan: "clinic" },
    });
    expect(errors(twice)).toEqual([
        "interfaces.pseudowire.pw-a.pw_id 0 is not an integer from 1 to 4294967295. Write the same pw_id at the two ends.",
        "interfaces.pseudowire.pw-b.peer 10.255.0.1 is the LSR ID of this router. Write the LSR ID of the far PE.",
        "interfaces.pseudowire.pw-d has pw_id 7 to 10.255.0.3, and interfaces.pseudowire.pw-c has the same. Give each pseudowire to one peer a different pw_id.",
    ]);

    const withoutMpls: Device = {
        ...pe01,
        routing: { ...pe01.routing, mpls: undefined, bgp: undefined, vrfs: undefined, static_routes: undefined },
    };
    expect(errors(withoutMpls)).toContain(
        "interfaces.pseudowire.pw-clinic is set without routing.mpls, but LDP makes the pseudowire, and the core forwards its frames by label. Write routing.mpls.ldp."
    );

    const otherId = withPseudowires(pe02, { "pw-clinic": { peer: "10.255.0.1", pw_id: 202, access_vlan: "clinic" } });
    expect(Checks.run([pe01, otherId], undefined).map((finding) => finding.message)).toContain(
        "interfaces.pseudowire.pw-clinic: 10.255.0.2 is the LSR ID of pe-02, but pe-02 has no pseudowire to 10.255.0.1 with pw_id 201. Write one there, or correct peer and pw_id here."
    );
});

test("RouterOS accepts a VLAN interface with a pseudowire only at a maximum MTU of 1496, because the pseudowire lowers its MTU", () => {
    const vlanInterface = (mtu?: number): Device => ({
        ...pe01,
        interfaces: { ...pe01.interfaces, vlan_interface: { "vlan-clinic": { vlan: "clinic", mtu, addresses: ["203.0.113.1/26"] } } },
    });

    expect(routeros.unsupported(vlanInterface(1496))).toEqual([]);
    expect(routeros.unsupported(vlanInterface())).toEqual([
        "interfaces.vlan_interface.vlan-clinic.mtu 1500 (the default) with a pseudowire: When the pseudowire runs, RouterOS decreases the MTU to 1496, and accepts no larger MTU. Write mtu: 1496 or less.",
    ]);
    const alone = withPseudowires(vlanInterface(1500), {});
    expect(routeros.unsupported({ ...alone, switching: { vlans: { clinic: pe01.switching!.vlans!.clinic! } } })).toEqual([]);
});

test("the MTU of a pseudowire is an integer in bytes, and is the same at the two ends", () => {
    const near = pe01.interfaces!.pseudowire!["pw-clinic"]!;
    const far = pe02.interfaces!.pseudowire!["pw-clinic"]!;

    expect(errors(withPseudowires(pe01, { "pw-clinic": { ...near, mtu: 70_000 } }))).toContain(
        "interfaces.pseudowire.pw-clinic.mtu 70000 is not an integer from 1 to 65535, in bytes. Write the same mtu at the two ends."
    );

    const larger = withPseudowires(pe02, { "pw-clinic": { ...far, mtu: 1508 } });
    expect(Checks.run([pe01, larger], undefined).map((finding) => finding.message)).toEqual(
        expect.arrayContaining([
            `interfaces.pseudowire.pw-clinic.mtu is ${near.mtu}, but the mtu of the pseudowire on pe-02 is 1508. A pseudowire starts only with the same MTU at the two ends (RFC 8077). Write the same mtu at the two ends.`,
            `interfaces.pseudowire.pw-clinic.mtu is 1508, but the mtu of the pseudowire on pe-01 is ${near.mtu}. A pseudowire starts only with the same MTU at the two ends (RFC 8077). Write the same mtu at the two ends.`,
        ])
    );
});

test("RouterOS writes the MTU and the control word of a pseudowire, and resets each one to its default after removal", () => {
    const pseudowire = pe01.interfaces!.pseudowire!["pw-clinic"]!;
    const desired = routeros.render(withPseudowires(pe01, { "pw-clinic": { ...pseudowire, mtu: 1508, control_word: true } }));
    const without = routeros.render(withPseudowires(pe01, { "pw-clinic": { ...pseudowire, mtu: undefined, control_word: undefined } }));

    expect(desired).toContain("name=pw-clinic peer=10.255.0.2 pw-control-word=enabled pw-l2mtu=1508\n");
    expect(sent(without, desired)).toEqual(["/interface vpls set [ find name=pw-clinic ] pw-control-word=default pw-l2mtu=1500"]);

    expect(routeros.unsupported(withPseudowires(pe01, { "pw-clinic": { ...pseudowire, mtu: 1400 } }))).toEqual([
        "interfaces.pseudowire.pw-clinic.mtu 1400: The MTU of a pseudowire must not be less than the MTU of a VLAN interface on its bridge plus a tag. The plan does not decrease those first. Write 1500 or more.",
    ]);
});

test("Junos, FortiOS, VRP, and Raisecom ROS reject a pseudowire, and each error gives the cause", () => {
    const reasons: Record<string, string> = {
        junos: ": Circuit does not build a pseudowire on Junos at this time. MPLS was not tested on a Junos router.",
        fortios: ", a pseudowire: FortiOS has no MPLS. Remove it.",
        vrp: ", a pseudowire: V200R005 on a CE6855 has none. `display mpls l2vc` is not a command, and a VLAN interface rejects `mpls l2vc`. Remove it.",
        "raisecom-ros": ": Circuit does not build a pseudowire on Raisecom ROS at this time. Remove it.",
    };

    for (const [platform, reason] of Object.entries(reasons)) {
        const device = Fixtures.device(Fixtures.ofPlatform(platform)[0]!);
        const vlan = Object.keys(device.switching?.vlans ?? {})[0] ?? "clinic";
        const pseudowire: Pseudowire = { peer: "192.0.2.2", pw_id: 201, access_vlan: vlan };
        expect(Platforms.get(platform).unsupported(withPseudowires(device, { "pw-clinic": pseudowire }))).toContain(
            `interfaces.pseudowire.pw-clinic${reason}`
        );
    }
});
