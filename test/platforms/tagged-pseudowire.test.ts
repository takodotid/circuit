import { beforeAll, expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import { DeviceChecks } from "../../src/checks/device";
import type { Device, Pseudowire } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const options = { secrets: false, rollback: 10 };
const routeros = Platforms.get("routeros");

let core: Record<string, Device>;

beforeAll(async () => {
    core = await Fixtures.example("mpls-core");
});

function withPseudowire(name: string, pseudowire: string, settings: Pseudowire): Device {
    const device = core[name]!;
    return { ...device, interfaces: { ...device.interfaces, pseudowire: { ...device.interfaces!.pseudowire, [pseudowire]: settings } } };
}

const errors = (device: Device) =>
    DeviceChecks.run(device)
        .filter((finding) => finding.level === "error")
        .map((finding) => finding.message);

test("RouterOS writes a trunk pseudowire in tagged mode with a bridge port for tagged frames, and a QinQ pseudowire with a QinQ bridge port", () => {
    const desired = routeros.render(core["pe-02"]!);

    expect(desired).toContain(
        'add cisco-static-id=401 comment="TV station, to site 2 at pe-03" disabled=no name=pw-tv peer=10.255.0.3 pw-type=tagged-ethernet\n'
    );
    expect(desired).toContain("add bridge=bridge frame-types=admit-only-vlan-tagged horizon=2 interface=pw-tv\n");
    expect(desired).toContain('add bridge=bridge comment="TV station, studio" tagged="sfp28-4,pw-tv" vlan-ids=401\n');
    expect(desired).toContain('add cisco-static-id=500 comment="ISP, to handoff 1 at pe-01" disabled=no name=pw-isp peer=10.255.0.1\n');
    expect(desired).toContain("add bridge=bridge horizon=2 interface=pw-isp pvid=500 tag-stacking=yes\n");

    const printed = desired
        .replace("name=pw-tv peer", "mac-address=02:F2:67:95:53:94 name=pw-tv peer")
        .replace("name=pw-isp peer", "mac-address=02:B1:67:31:64:95 name=pw-isp peer");
    expect(routeros.plan(desired, printed, options).steps).toEqual([]);
});

test("RouterOS changes a trunk pseudowire into an access port, and back to raw mode, without a new interface", () => {
    const tv = core["pe-02"]!.interfaces!.pseudowire!["pw-tv"]!;
    const desired = routeros.render(core["pe-02"]!);
    const access = routeros.render(withPseudowire("pe-02", "pw-tv", { ...tv, trunk_vlans: undefined, access_vlan: "tv-studio" }));

    expect(routeros.plan(access, desired, options).steps.flatMap((step) => step.send)).toEqual([
        "/interface vpls set [ find name=pw-tv ] pw-type=raw-ethernet",
        "/interface bridge port set [ find interface=pw-tv ] frame-types=admit-only-untagged-and-priority-tagged pvid=401",
        "/interface bridge vlan set [ find vlan-ids=401 and !dynamic ] tagged=sfp28-4",
        "/interface bridge vlan set [ find vlan-ids=402 and !dynamic ] tagged=sfp28-4",
    ]);
});

test("a pseudowire uses one method to connect to its VLANs, and a trunk has each VLAN one time", () => {
    for (const name of ["pe-01", "pe-02", "pe-03"]) expect(errors(core[name]!)).toEqual([]);

    const tv = core["pe-03"]!.interfaces!.pseudowire!["pw-tv"]!;
    expect(errors(withPseudowire("pe-03", "pw-tv", { ...tv, trunk_vlans: undefined }))).toEqual([
        "interfaces.pseudowire.pw-tv has no VLAN. Write access_vlan, trunk_vlans, or qinq_vlan.",
    ]);
    expect(errors(withPseudowire("pe-03", "pw-tv", { ...tv, access_vlan: "museum", qinq_vlan: "library" }))).toEqual([
        "interfaces.pseudowire.pw-tv has access_vlan and trunk_vlans and qinq_vlan. Write only one of them.",
    ]);
    expect(errors(withPseudowire("pe-03", "pw-tv", { ...tv, trunk_vlans: [] }))).toEqual([
        "interfaces.pseudowire.pw-tv.trunk_vlans is empty. Write the VLANs of the pseudowire, or write access_vlan.",
    ]);
    expect(errors(withPseudowire("pe-03", "pw-tv", { ...tv, trunk_vlans: ["tv-news", "tv-news"] }))).toEqual([
        "interfaces.pseudowire.pw-tv.trunk_vlans has tv-news two times. Remove one of them.",
    ]);
});

test("a pseudowire at the far PE has the same tagged VLAN IDs, or the frames at the two ends are untagged", () => {
    const routers = Object.values(core);
    expect(Checks.run(routers, undefined).filter((finding) => finding.level === "error")).toEqual([]);

    const tv = core["pe-03"]!.interfaces!.pseudowire!["pw-tv"]!;
    const untagged = withPseudowire("pe-03", "pw-tv", { ...tv, trunk_vlans: undefined, access_vlan: "tv-studio" });
    expect(Checks.run([core["pe-02"]!, untagged], undefined).map((finding) => finding.message)).toEqual(
        expect.arrayContaining([
            "interfaces.pseudowire.pw-tv.trunk_vlans has tagged VLANs, but the pseudowire on pe-03 has untagged frames. The two ends must be the same (RFC 4448). Write trunk_vlans at the two ends, or remove it at the two ends.",
            "interfaces.pseudowire.pw-tv has untagged frames, but the pseudowire on pe-02 has tagged VLANs. The two ends must be the same (RFC 4448). Write trunk_vlans at the two ends, or remove it at the two ends.",
        ])
    );

    const fewer = withPseudowire("pe-03", "pw-tv", { ...tv, trunk_vlans: ["tv-studio"] });
    expect(Checks.run([core["pe-02"]!, fewer], undefined).map((finding) => finding.message)).toContain(
        "interfaces.pseudowire.pw-tv.trunk_vlans has VLAN IDs 401, 402, but the pseudowire on pe-03 has 401. A pseudowire does not change the VLAN ID of a frame. Write the same VLAN IDs at the two ends."
    );
});

test("RouterOS rejects the settings that are not tested on a CHR next to a tagged or a QinQ pseudowire, and the error gives the cause", () => {
    const pe02 = core["pe-02"]!;
    const snooping: Device = { ...pe02, switching: { ...pe02.switching, dhcp_snooping: true } };
    expect(routeros.unsupported(snooping)).toContain(
        "interfaces.pseudowire.pw-isp.qinq_vlan with switching.dhcp_snooping: RouterOS runs dhcp_snooping on all VLANs. Remove qinq_vlan or dhcp_snooping."
    );

    const inner: Device = {
        ...pe02,
        interfaces: { ...pe02.interfaces, vlan_interface: { "isp-inner": { vlan: "isp", inner_vlan_id: 10, mtu: 1492 } } },
    };
    expect(routeros.unsupported(inner)).toEqual([
        "switching.vlans.isp: Circuit adds the VLAN interface of its outer tag with MTU 1500. With a pseudowire, RouterOS decreases that MTU to 1496. Write a plain VLAN interface on isp with mtu: 1496.",
    ]);
});
