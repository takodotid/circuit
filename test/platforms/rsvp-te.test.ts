import { expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import { DeviceChecks } from "../../src/checks/device";
import type { Device, Mpls, RsvpTe } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const options = { secrets: false, rollback: 10 };
const routeros = Platforms.get("routeros");

const LDP: Mpls["ldp"] = { lsr_id: "192.0.2.255", interfaces: ["uplink"] };

const RSVP_TE: RsvpTe = {
    interfaces: { uplink: { bandwidth: "10G" } },
    tunnels: {
        "pe-02": {
            destination: "192.0.2.2",
            bandwidth: "1.5G",
            explicit_path: [
                { address: "192.0.2.9", hop_type: "strict" },
                { address: "192.0.2.2", hop_type: "loose" },
            ],
        },
        "pe-03": { description: "pe-03, the clinic's pseudowire", destination: "192.0.2.3", cspf: true },
    },
};

function withRsvpTe(rsvpTe: RsvpTe | undefined, te = true, fixture = "platforms--example-router"): Device {
    const device = Fixtures.device(fixture);
    const ospf = device.routing!.ospf!;
    const backbone = ospf.areas["0.0.0.0"]!;
    const interfaces = { ...backbone.interfaces, loopback: { passive: true } };
    const areas = { ...ospf.areas, "0.0.0.0": { ...backbone, interfaces, ...(te ? { traffic_engineering: true as const } : {}) } };
    return { ...device, routing: { ...device.routing, ospf: { ...ospf, areas }, mpls: { ldp: LDP, rsvp_te: rsvpTe } } };
}

const errors = (device: Device) =>
    DeviceChecks.run(device)
        .filter((finding) => finding.level === "error")
        .map((finding) => finding.message);

const sent = (desired: string, current: string) => routeros.plan(desired, current, options).steps.flatMap((step) => step.send);

test("the device has no errors, and RouterOS writes OSPF traffic engineering, RSVP-TE on each link, and a path and a tunnel for each tunnel", () => {
    const device = withRsvpTe(RSVP_TE);
    expect(errors(device)).toEqual([]);

    const desired = routeros.render(device);
    expect(desired).toContain("add mpls-te-address=192.0.2.255 mpls-te-area=0.0.0.0 name=ospf-v2");
    expect(desired).toContain(
        '/mpls traffic-eng interface\nadd bandwidth=10G interface=uplink\n/mpls traffic-eng path\nadd hops="192.0.2.9/strict,192.0.2.2/loose" name=pe-02\nadd name=pe-03 use-cspf=yes\n'
    );
    expect(desired).toContain(
        '/mpls traffic-eng tunnel\nadd bandwidth=1500M from-address=192.0.2.255 name=pe-02 primary-path=pe-02 to-address=192.0.2.2\nadd comment="pe-03, the clinic\'s pseudowire" from-address=192.0.2.255 name=pe-03 primary-path=pe-03 to-address=192.0.2.3\n'
    );

    const without = routeros.render(withRsvpTe(undefined, false));
    const printed = desired.replace("bandwidth=10G ", "bandwidth=10000Mbps ").replace("bandwidth=1500M ", "bandwidth=1500000kbps ");
    expect(sent(desired, printed)).toEqual([]);

    expect(sent(desired, without)).toEqual([
        "/routing ospf instance set [ find name=ospf-v2 ] mpls-te-address=192.0.2.255 mpls-te-area=0.0.0.0",
        "/mpls traffic-eng interface add bandwidth=10G interface=uplink",
        "/mpls traffic-eng path add hops=192.0.2.9/strict,192.0.2.2/loose name=pe-02",
        "/mpls traffic-eng path add name=pe-03 use-cspf=yes",
        "/mpls traffic-eng tunnel add bandwidth=1500M from-address=192.0.2.255 name=pe-02 primary-path=pe-02 to-address=192.0.2.2",
        '/mpls traffic-eng tunnel add comment="pe-03, the clinic\'s pseudowire" from-address=192.0.2.255 name=pe-03 primary-path=pe-03 to-address=192.0.2.3',
    ]);
    const ospfTeAlone = routeros.render(withRsvpTe(undefined));
    expect(routeros.plan(ospfTeAlone, desired, options)).toEqual({
        steps: [
            expect.objectContaining({
                send: ["/mpls traffic-eng tunnel remove [ find name=pe-02 ]", "/mpls traffic-eng tunnel remove [ find name=pe-03 ]"],
            }),
            expect.objectContaining({
                send: ["/mpls traffic-eng path remove [ find name=pe-02 ]", "/mpls traffic-eng path remove [ find name=pe-03 ]"],
            }),
            expect.objectContaining({ send: ["/mpls traffic-eng interface remove [ find interface=uplink ]"] }),
        ],
        problems: [],
    });
});

test("RouterOS stops a plan that disables OSPF traffic engineering, because each method crashed its routing process", () => {
    const device = withRsvpTe(RSVP_TE);
    const desired = routeros.render(device);
    const problem =
        "/routing ospf instance ospf-v2: Circuit does not disable the traffic engineering of OSPF. In each test, this change crashed the routing process of RouterOS 7.24. Keep traffic_engineering on the area. As an alternative, disable it manually when all routing protocols of the router can restart. Then apply.";
    expect(routeros.plan(routeros.render(withRsvpTe(undefined, false)), desired, options).problems).toEqual([problem]);
    expect(
        routeros.plan(routeros.render({ ...device, routing: { ...device.routing, ospf: undefined, mpls: undefined } }), desired, options)
            .problems
    ).toEqual([problem]);
});

test("RouterOS changes a tunnel without a new tunnel, from its hops to CSPF and back, and removes its bandwidth", () => {
    const explicit = routeros.render(withRsvpTe(RSVP_TE));
    const pe02 = RSVP_TE.tunnels!["pe-02"]!;
    const computed = routeros.render(
        withRsvpTe({ ...RSVP_TE, tunnels: { ...RSVP_TE.tunnels, "pe-02": { destination: pe02.destination, cspf: true } } })
    );

    expect(sent(computed, explicit)).toEqual([
        "/mpls traffic-eng path unset [ find name=pe-02 ] hops",
        "/mpls traffic-eng path set [ find name=pe-02 ] use-cspf=yes",
        "/mpls traffic-eng tunnel unset [ find name=pe-02 ] bandwidth",
    ]);
    expect(sent(explicit, computed)).toEqual([
        "/mpls traffic-eng path set [ find name=pe-02 ] hops=192.0.2.9/strict,192.0.2.2/loose use-cspf=no",
        "/mpls traffic-eng tunnel set [ find name=pe-02 ] bandwidth=1500M",
    ]);
});

test("RSVP-TE uses links with an IPv4 address and a bandwidth, and its tunnels end at a different router along a path", () => {
    const loopback = withRsvpTe({ interfaces: { loopback: { bandwidth: "1G" } } });
    expect(errors(loopback)).toContain(
        "routing.mpls.rsvp_te.interfaces.loopback is a loopback, but RSVP-TE runs on links to other routers. Remove it."
    );

    const none = withRsvpTe({ interfaces: { uplink: { bandwidth: "0M" } }, tunnels: { self: { destination: "192.0.2.255", cspf: true } } });
    expect(errors(none)).toEqual([
        "routing.mpls.rsvp_te.interfaces.uplink.bandwidth 0M is not a rate of more than 0, such as 200M, 1.5G, or 64k.",
        "routing.mpls.rsvp_te.tunnels.self.destination 192.0.2.255 is the LSR ID of this router. Write the LSR ID of the far router.",
    ]);

    const pathless = withRsvpTe({
        interfaces: { uplink: { bandwidth: "1G" } },
        tunnels: {
            both: { destination: "192.0.2.2", cspf: true, explicit_path: [] } as never,
            neither: { destination: "192.0.2.3" } as never,
        },
    });
    expect(errors(pathless)).toEqual([
        "routing.mpls.rsvp_te.tunnels.both has explicit_path and cspf. Remove one of them.",
        "routing.mpls.rsvp_te.tunnels.both.explicit_path has no hop. Write each router on the path. The last hop is the router at the end of the tunnel.",
        "routing.mpls.rsvp_te.tunnels.neither has no path. Write explicit_path, which gives each hop, or write cspf: true, and the router calculates the path.",
    ]);
});

test("CSPF needs OSPF traffic engineering, which needs OSPFv2 and the main routing table", () => {
    expect(errors(withRsvpTe(RSVP_TE, false))).toEqual([
        "routing.mpls.rsvp_te.tunnels.pe-03.cspf calculates the path from the bandwidth of each link, but OSPF does not announce this data. Write traffic_engineering: true on the OSPF area of routing.mpls.rsvp_te.interfaces.",
    ]);
    expect(errors(withRsvpTe(undefined))).toEqual([]);

    const ipv6 = withRsvpTe(RSVP_TE);
    const ospf = { ...ipv6.routing!.ospf!, address_families: ["ipv6" as const] };
    expect(errors({ ...ipv6, routing: { ...ipv6.routing, ospf } })).toContain(
        "routing.ospf.areas.0.0.0.0.traffic_engineering is a function of OSPFv2 (RFC 3630), but routing.ospf.address_families has no ipv4. Add ipv4 there, or remove traffic_engineering."
    );
});

test("RouterOS uses OSPF traffic engineering in only one area", () => {
    const device = withRsvpTe(RSVP_TE);
    const ospf = device.routing!.ospf!;
    const areas = { ...ospf.areas, "0.0.0.1": { traffic_engineering: true as const, interfaces: {} } };
    expect(routeros.unsupported({ ...device, routing: { ...device.routing, ospf: { ...ospf, areas } } })).toContain(
        "routing.ospf.areas.0.0.0.1.traffic_engineering on a second area: RouterOS runs traffic engineering only in one OSPF area. Write it on one area."
    );
});

test("Junos rejects RSVP-TE while its MPLS is experimental, and all platforms other than RouterOS reject OSPF traffic engineering", () => {
    const device = withRsvpTe(RSVP_TE);
    expect(Platforms.get("junos").unsupported(device)).toContain(
        "routing.mpls.rsvp_te: Circuit does not build this on Junos at this time. MPLS was not tested on a Junos router."
    );
    for (const platform of ["junos", "fortios", "raisecom-ros"])
        expect(Platforms.get(platform).unsupported(device)).toContain(
            "routing.ospf.areas.0.0.0.0.traffic_engineering: This is not tested on a device of this platform. Remove it."
        );
});

test("each router of the network on the path of a tunnel, or at its end, has RSVP-TE", async () => {
    const devices = Object.values(await Fixtures.example("metro-ring"));
    const head = devices.find((device) => device.routing?.mpls?.rsvp_te?.tunnels);
    expect(head).toBeDefined();
    const ends = devices.map((device) =>
        device === head || !device.routing?.mpls
            ? device
            : { ...device, routing: { ...device.routing, mpls: { ldp: device.routing.mpls.ldp } } }
    );
    const found = Checks.run(ends, undefined)
        .filter((finding) => finding.level === "error")
        .map((finding) => finding.message);
    expect(found.some((message) => /does not run RSVP-TE\. Thus the tunnel does not start\./.test(message))).toBe(true);
    expect(Checks.run(devices, undefined).filter((finding) => finding.level === "error")).toEqual([]);
});
