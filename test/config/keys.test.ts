import { expect, test } from "bun:test";
import { closest, DEVICE, plainSecrets, unknownKeyHelp, unknownKeys } from "../../src/config/keys";

test("an unknown key in a list has the number of its item in the path", () => {
    const device = {
        interfaces: { ethernet: { "sfp-1": { addresses: [{ address: "192.0.2.1/24" }, { adress: "192.0.2.2/24" }] } } },
        firewall: { filter: { input: { rules: [{ then: "accept" }, { if: { protocl: "tcp" }, then: "drop" }] } } },
    };

    expect(unknownKeys(device, DEVICE).map(({ path, key }) => [path, key])).toEqual([
        ["interfaces.ethernet.sfp-1.addresses[1]", "adress"],
        ["firewall.filter.input.rules[1].if", "protocl"],
    ]);
});

test("a name of the project is not an unknown key", () => {
    expect(unknownKeys({ switching: { vlans: { swiching: { id: 10 } } } }, DEVICE)).toEqual([]);
});

test("a match field accepts one range or a list of ranges and numbers", () => {
    const rule = (dst_port: unknown) => ({ firewall: { filter: { input: { rules: [{ if: { dst_port }, then: "accept" }] } } } });

    expect(unknownKeys(rule({ min: 1, max: 2 }), DEVICE)).toEqual([]);
    expect(unknownKeys(rule([22, { min: 80, max: 443 }]), DEVICE)).toEqual([]);
    expect(unknownKeys(rule([22, { min: 80, mx: 443 }]), DEVICE)).toEqual([
        { path: "firewall.filter.input.rules[0].if.dst_port[1]", key: "mx", known: ["min", "max"] },
    ]);
});

test("a plain-text secret has its path, in a map and in a list", () => {
    const server = { address: "192.0.2.10" };
    const device = {
        system: {
            users: { circuit: { role: "admin", password: "hunter2" }, monitor: { role: "read", password: { secret: "MONITOR" } } },
            aaa: {
                radius: [
                    { ...server, secret_key: { secret_file: "radius.key" } },
                    { ...server, secret_key: "hunter2" },
                ],
            },
        },
    };

    expect(plainSecrets(device, DEVICE)).toEqual(["system.users.circuit.password", "system.aaa.radius[1].secret_key"]);
});

test("the nearest name has a maximum of two different letters, or 25% of the letters of a long name", () => {
    expect(closest("vlan", ["lag", "vlans", "vxlan"])).toBe("vlans");
    expect(closest("mtu", ["address", "description"])).toBeUndefined();
    expect(closest("remove_lrge_comunitis", ["remove_large_communities"])).toBe("remove_large_communities");
});

test("the help for an unknown key gives the nearest name, or all names if no name is near", () => {
    expect(unknownKeyHelp({ path: "", key: "mxa", known: ["min", "max"] })).toBe("The nearest name is min.");
    expect(unknownKeyHelp({ path: "", key: "description", known: ["min", "max"] })).toBe("The permitted names are min, max.");
});
