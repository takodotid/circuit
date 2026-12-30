import { expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import type { Device, DhcpServer, IPv4 } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const options = { secrets: false, rollback: 10 };

const RELAYED: DhcpServer = {
    interface: "servers",
    relay: "198.51.100.129",
    network: "198.51.100.128/26",
    gateway: "198.51.100.129",
    pool: ["198.51.100.140", "198.51.100.160"],
};

function relaying(name: string, serverOn?: string): Device {
    const device = structuredClone(Fixtures.device(name));
    const relays = device.services?.dhcp_relay ?? {};
    device.services = {
        ...device.services,
        dhcp_relay: { ...relays, guests: { ...relays.guests!, relay_agent_information: true } },
        ...(serverOn ? { dhcp_server: { relayed: { ...RELAYED, interface: serverOn } } } : {}),
    };
    return device;
}

const refusedDhcp = (platform: string, device: Device) =>
    Platforms.get(platform)
        .unsupported(device)
        .filter((reason) => reason.startsWith("services.dhcp_"));

const errors = (device: Device) =>
    Checks.run([device], undefined)
        .filter((finding) => finding.level === "error" && finding.message.startsWith("services.dhcp_"))
        .map((finding) => finding.message);

test("RouterOS writes the relay of the server and Option 82 of the relay, and resets the two after their removal", () => {
    const routeros = Platforms.get("routeros");
    const device = relaying("platforms--example-router", "servers");
    const desired = routeros.render(device);

    expect(desired).toContain("add address-pool=relayed interface=servers name=relayed relay=198.51.100.129");
    expect(desired).toContain("add add-relay-info=yes dhcp-server=198.51.100.66 disabled=no interface=guests name=guests");
    expect(refusedDhcp("routeros", device)).toEqual([]);

    const plain = structuredClone(device);
    delete plain.services!.dhcp_relay!.guests!.relay_agent_information;
    delete plain.services!.dhcp_server!.relayed!.relay;
    const sent = routeros.plan(routeros.render(plain), desired, options).steps.flatMap((step) => step.send);
    expect(sent).toContain("/ip dhcp-relay set [ find name=guests ] add-relay-info=no");
    expect(sent).toContain("/ip dhcp-server set [ find name=relayed ] relay=0.0.0.0");
});

test("Junos adds Option 82 to the group of the relay, and gives leases to relay clients from the one group of the interface, with `--experimental`", () => {
    const junos = Platforms.get("junos");
    const device = relaying("platforms--example-aggregation-switch", "management");
    const own = Fixtures.device("platforms--example-aggregation-switch").services!.dhcp_server!.management!;
    device.services!.dhcp_server = { management: own, relayed: device.services!.dhcp_server!.relayed! };
    const desired = junos.render(device);

    expect(desired).toContain("set routing-instances guests forwarding-options dhcp-relay group guests relay-option-82 circuit-id");
    expect(desired).toContain("set system services dhcp-local-server group management interface irb.10");
    expect(desired).not.toContain("dhcp-local-server group relayed");
    expect(desired).toContain("set access address-assignment pool relayed family inet network 198.51.100.128/26");
    expect(junos.experimental!(device)).toEqual(
        expect.arrayContaining(["services.dhcp_relay.guests.relay_agent_information", "services.dhcp_server.relayed.relay"])
    );
    expect(refusedDhcp("junos", device)).toEqual([]);
});

test("Junos rejects a relay out of the network of the server, because the switch selects the pool from the address of the relay", () => {
    const device = relaying("platforms--example-aggregation-switch", "management");
    device.services!.dhcp_server!.relayed = { ...RELAYED, interface: "management", relay: "192.0.2.1" };

    expect(refusedDhcp("junos", device)).toEqual([
        "services.dhcp_server.relayed.relay 192.0.2.1: The relay is not in the network 198.51.100.128/26. Junos selects the pool with a network that contains the address of the relay. Write the network of the relay.",
    ]);
});

test("FortiOS keeps Option 82 on only when the config has it, with `--experimental`, and gives leases to relay clients in the network of the relay", () => {
    const fortios = Platforms.get("fortios");
    const device = relaying("platforms--example-firewall", "servers");

    expect(fortios.render(device)).not.toContain("dhcp-relay-agent-option");
    expect(fortios.render(Fixtures.device("platforms--example-firewall"))).toContain("set dhcp-relay-agent-option disable");
    expect(fortios.experimental!(device)).toContain("services.dhcp_relay.guests.relay_agent_information");
    expect(refusedDhcp("fortios", device)).toEqual([]);
    expect(fortios.render(device)).toMatch(
        /config system dhcp server\n {4}edit 1\n {8}set default-gateway 198\.51\.100\.129\n {8}set netmask 255\.255\.255\.192\n {8}set interface "servers"\n/
    );

    device.services!.dhcp_server!.relayed = { ...RELAYED, interface: "servers", relay: "192.0.2.1" };
    expect(refusedDhcp("fortios", device)).toEqual([
        "services.dhcp_server.relayed.relay 192.0.2.1: This address is not in the network 198.51.100.128/26. FortiOS uses the DHCP server whose network contains the address of the relay. Write the network of the relay.",
    ]);
});

test("FortiOS identifies a DHCP server by its network, and deletes a removed server before it adds or changes a server", () => {
    const fortios = Platforms.get("fortios");
    const relayed = relaying("platforms--example-firewall", "servers");
    const both = structuredClone(relayed);
    both.services!.dhcp_server = {
        ...Fixtures.device("platforms--example-firewall").services!.dhcp_server,
        ...relayed.services!.dhcp_server,
    };
    const opening = (device: Device, current: string) => {
        const sent = fortios.plan(fortios.render(device), current, options).steps.flatMap((step) => step.send);
        const table = sent.indexOf("config system dhcp server");
        return sent.slice(table + 1, table + 3);
    };

    expect(opening(both, fortios.render(relayed))).toEqual(["edit 2", "set lease-time 3600"]);

    const moved = structuredClone(relayed);
    moved.services!.dhcp_server!.relayed = { ...RELAYED, interface: "servers", gateway: "198.51.100.130" };
    expect(opening(moved, fortios.render(relayed))).toEqual(["delete 1", "edit 2"]);
});

test("FortiOS has no more changes after it adds or removes Option 82, and unsets the option and the servers before the relay", () => {
    const fortios = Platforms.get("fortios");
    const plain = Fixtures.device("platforms--example-firewall");
    const none = structuredClone(plain);
    delete none.services!.dhcp_relay!.guests;
    const sent = (device: Device, current: string) =>
        fortios.plan(fortios.render(device), current, options).steps.flatMap((step) => step.send);

    const withoutOption = fortios.render(plain);
    const withOption = withoutOption.replace(/^ *set dhcp-relay-agent-option disable\n/m, "");

    expect(sent(relaying("platforms--example-firewall"), withOption)).toEqual([]);
    expect(sent(relaying("platforms--example-firewall"), withoutOption)).toContain("unset dhcp-relay-agent-option");
    expect(sent(plain, withOption)).toContain("set dhcp-relay-agent-option disable");
    expect(sent(none, withoutOption).filter((line) => line.startsWith("unset dhcp-relay"))).toEqual([
        "unset dhcp-relay-agent-option",
        "unset dhcp-relay-ip",
        "unset dhcp-relay-service",
    ]);
});

test("FortiOS rejects two relays on one interface when only one has Option 82", () => {
    const fortios = Platforms.get("fortios");
    const device = relaying("platforms--example-firewall");
    device.services!.dhcp_relay!.more = { interface: "guests", servers: ["198.51.100.67"] };

    expect(fortios.unsupported(device)).toContain(
        "services.dhcp_relay.guests.relay_agent_information: FortiOS has only one relay on guests, and services.dhcp_relay.more adds no Option 82. Write the same value in the two."
    );
});

test("FortiOS rejects a relay on a loopback, because the firewall does not accept it", () => {
    const fortios = Platforms.get("fortios");
    const device = relaying("platforms--example-firewall");
    device.interfaces = { ...device.interfaces, loopback: { ...device.interfaces?.loopback, "relay-lo": { addresses: ["192.0.2.1/32"] } } };
    device.services!.dhcp_relay!.more = { interface: "relay-lo", servers: ["198.51.100.67"] };

    expect(fortios.unsupported(device)).toContain(
        "services.dhcp_relay.more.interface relay-lo, a loopback: A loopback on FortiOS has no DHCP relay. Write the interface of the clients."
    );
});

test("VRP gives leases to relay clients from a pool for their network, with `--experimental`, and rejects Option 82", () => {
    const vrp = Platforms.get("vrp");
    const device = relaying("platforms--example-switch", "guests");

    expect(refusedDhcp("vrp", device)).toEqual([
        "services.dhcp_relay.guests.relay_agent_information: V200R005 adds no Option 82 where it relays. Remove relay_agent_information.",
    ]);
    expect(vrp.experimental!(device)).toContain("services.dhcp_server.relayed");
    expect(vrp.render(device)).toContain(
        "ip pool relayed\n vpn-instance guests\n gateway-list 198.51.100.129\n network 198.51.100.128 mask 255.255.255.192\n"
    );

    device.services!.dhcp_server!.relayed!.relay = "198.51.100.1";
    expect(refusedDhcp("vrp", device)).toContain(
        "services.dhcp_server.relayed.relay: This address is not in 198.51.100.128/26. The switch uses the address of the relay to select a pool. Write the network of the relay."
    );
});

test("validate accepts only an IPv4 relay address, and only an IPv4 server with Option 82", () => {
    const device = relaying("platforms--example-router", "servers");
    device.services!.dhcp_server!.relayed!.relay = "2001:db8::1" as unknown as IPv4;
    device.services!.dhcp_relay!.guests!.servers = ["2001:db8::67"];

    expect(errors(device)).toEqual([
        "services.dhcp_server.relayed.relay 2001:db8::1 is IPv6, but a DHCP request contains the IPv4 address of the relay (giaddr). Write the IPv4 address of the relay.",
        "services.dhcp_relay.guests.relay_agent_information sends Option 82 only to IPv4 servers, but servers has no IPv4 server. Add one, or remove relay_agent_information.",
    ]);
});
