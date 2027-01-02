import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { join } from "node:path";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { PathCheck } from "../../src/transport/path-check";
import { circuit, copyOf, newFolder, removeFolders } from "./terminal";

const routeros = Platforms.get("routeros");
const vrp = Platforms.get("vrp");
const junos = Platforms.get("junos");

/** The device has no config, or it has the config of its file. */
function deviceHas(platform: typeof routeros, config: "nothing" | "its file"): void {
    const running = async (device: Device) => (config === "nothing" ? "" : platform.render(device));
    spyOn(platform, "read").mockImplementation(running);
}

beforeEach(() => {
    spyOn(PathCheck, "measure").mockResolvedValue(undefined);
    spyOn(vrp, "neighbors").mockResolvedValue([]);
});
afterEach(() => mock.restore());
afterAll(removeFolders);

const lab = (settings: string, devices: Readonly<Record<string, string>> = {}) =>
    newFolder({
        "circuit.ts": settings,
        ...Object.fromEntries(Object.entries(devices).map(([path, text]) => [`sites/${path}`, text])),
    });

const device = (network: string, name: string, fields = "") => `import { ${network} } from "../../circuit";

export default ${network}.device({
    name: "${name}",
    site: "lab",
    platform: "routeros",
    model: "RB5009UG+S+",
    connection: { host: "192.0.2.1", user: "netops" },
    system: { users: { netops: { role: "admin", password: secret("LAB_PASSWORD") } } },
    ${fields}
});
`;

test("in a folder without a project, a command tells you how to start a project", async () => {
    const { output, exitCode } = await circuit(newFolder(), ["validate"]);
    expect(output).toBe(
        "This folder and the folders above it have no `circuit.ts`. Go to the folder of a project, or start a project with `circuit new`.\n"
    );
    expect(exitCode).toBe(1);
});

test("a command uses the project of a folder above it", async () => {
    const { output, exitCode } = await circuit(join(copyOf("single-site"), "sites", "home"), ["validate"]);
    expect(output).toContain("✔ 2 device(s), no errors.");
    expect(exitCode).toBe(0);
});

test("an error in a file of the project stops each command, with the file, the line, and the number of errors", async () => {
    const folder = lab("export const as64500 = circuit({ asn: 64500, sites: { lab: {} } });\n", {
        "lab/edge-01.ts": device("as64500", "edge-01", "descripton: 1,"),
    });
    const { output, exitCode } = await circuit(folder, ["validate"]);
    expect(output).toContain("sites/lab/edge-01.ts:10: edge-01: descripton: Circuit has no field with this name.");
    expect(output).toEndWith("\n\n1 error(s).\n");
    expect(exitCode).toBe(1);
});

test("two networks cannot have devices with the same hostname", async () => {
    const folder = lab(
        "export const as64500 = circuit({ asn: 64500, sites: { lab: {} } });\nexport const as64501 = circuit({ asn: 64501, sites: { lab: {} } });\n",
        { "lab/a.ts": device("as64500", "edge-01"), "lab/b.ts": device("as64501", "edge-01") }
    );
    const { output, exitCode } = await circuit(folder, ["validate"]);
    expect(output).toContain("edge-01: two networks use the same hostname. Give each device a different hostname.");
    expect(exitCode).toBe(1);
});

test("validate shows a warning, but the exit code stays 0", async () => {
    const file = "sites/home/switch.ts";
    const text = await Bun.file(join(import.meta.dir, "..", "..", "examples", "single-site", file)).text();
    const folder = copyOf("single-site", { [file]: text.replace('"router sfp28-1"', '"The router"') });

    const { output, exitCode } = await circuit(folder, ["validate"]);
    expect(output).toContain('interfaces.ethernet.sfp-1.description is "The router". Write the far end in it: router sfp28-1.');
    expect(exitCode).toBe(0);
});

test("without the name of a device, Circuit shows a list in a terminal, and an error in a script", async () => {
    deviceHas(vrp, "its file");
    const terminal = await circuit(copyOf("single-site"), ["diff"], { answers: ["switch"] });
    expect(terminal.output).toContain("? Select a device.\n  router (routeros)\n  switch (vrp)\n");
    expect(terminal.output).toContain("switch matches its config.");
    expect(terminal.exitCode).toBe(0);

    const script = await circuit(copyOf("single-site"), ["diff"]);
    expect(script.output).toContain("Give the name of the device.");
    expect(script.exitCode).toBe(1);
});

test("an unknown device name gives the names of the project", async () => {
    const unknown = await circuit(copyOf("single-site"), ["diff", "firewall"]);
    expect(unknown.output).toContain("The project has no device firewall. Its devices are: router, switch");
    expect(unknown.exitCode).toBe(1);

    const empty = await circuit(lab("export const as64500 = circuit({ asn: 64500, sites: {} });\n"), ["diff"]);
    expect(empty.output).toContain("The project has no devices.");
});

test("diff shows each command, and its exit code is 1 if the device is different", async () => {
    deviceHas(routeros, "nothing");
    const { output, exitCode } = await circuit(copyOf("single-site"), ["diff", "router"]);
    expect(output).toMatch(/router: \d+ command\(s\) in \d+ step\(s\)/);
    expect(output).toContain("Internet provider");
    expect(exitCode).toBe(1);
});

test("diff shows a problem that Circuit cannot correct, and apply does not send the changes", async () => {
    deviceHas(routeros, "nothing");
    const problem = "ether1: an example of a problem.";
    spyOn(routeros, "plan").mockReturnValue({ steps: [], problems: [problem] });
    const apply = spyOn(routeros, "apply").mockResolvedValue(undefined);

    const diff = await circuit(copyOf("single-site"), ["diff", "router"]);
    expect(diff.output).toContain(problem);
    expect(diff.exitCode).toBe(1);

    const applied = await circuit(copyOf("single-site"), ["apply", "router", "--confirm"]);
    expect(applied.output).toContain("Circuit did not send the changes. First correct the problems above.");
    expect(applied.exitCode).toBe(1);
    expect(apply).not.toHaveBeenCalled();
});

test("diff shows a link that is different from the neighbor that LLDP finds", async () => {
    deviceHas(vrp, "its file");
    spyOn(vrp, "neighbors").mockResolvedValue([{ port: "qsfp-5", system: "printer", remote_port: "ether1" }]);
    const { output } = await circuit(copyOf("internet-exchange"), ["diff", "ix-sw-01"]);
    expect(output).toContain(
        "ix-sw-01: port qsfp-5: LLDP finds printer ether1, but link gives ix-sw-02 qsfp-5. Correct the cable or the link."
    );
});

test("diff shows the warnings about the modules, and continues if it cannot read them", async () => {
    deviceHas(junos, "its file");
    spyOn(junos, "neighbors").mockResolvedValue([]);
    const close = mock(() => {});
    const session = spyOn(junos, "session").mockResolvedValue({ run: async () => "", close });
    const modules = spyOn(junos, "moduleWarnings").mockResolvedValue(["port sfp-1: an example of a warning"]);

    const found = await circuit(copyOf("backbone"), ["diff", "core-01"]);
    expect(found.output).toContain("core-01: port sfp-1: an example of a warning");
    expect(found.output).toContain("core-01 matches its config.");
    expect(found.exitCode).toBe(0);
    expect(close).toHaveBeenCalledTimes(1);

    modules.mockRejectedValue(new Error("no answer"));
    const unread = await circuit(copyOf("backbone"), ["diff", "core-01"]);
    expect(unread.output).toContain("core-01: Circuit cannot check the modules in the ports: no answer");
    expect(unread.exitCode).toBe(0);
    expect(close).toHaveBeenCalledTimes(2);

    session.mockRejectedValue(new Error("the device closed the connection"));
    const closed = await circuit(copyOf("backbone"), ["diff", "core-01"]);
    expect(closed.output).toContain("the device closed the connection");
});

test("apply sends the changes only after you agree", async () => {
    deviceHas(vrp, "nothing");
    const apply = spyOn(vrp, "apply").mockResolvedValue(undefined);

    const script = await circuit(copyOf("single-site"), ["apply", "switch"]);
    expect(script.output).toContain("Circuit did not send the changes. Without a terminal, add `--confirm`.");
    expect(script.exitCode).toBe(1);

    const declined = await circuit(copyOf("single-site"), ["apply", "switch"], { answers: [false] });
    expect(declined.output).toEndWith("? Send these changes to switch?\nCircuit did not send the changes.\n");
    expect(declined.exitCode).toBe(0);
    expect(apply).not.toHaveBeenCalled();

    const agreed = await circuit(copyOf("single-site"), ["apply", "switch", "--secrets", "--rollback", "3"], { answers: [true] });
    expect(agreed.output).toEndWith("✔ Circuit applied the changes to switch.\n");
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[0]![3]).toEqual({ secrets: true, rollback: 3 });
});

test("apply sends no command if the device agrees with its file", async () => {
    deviceHas(vrp, "its file");
    const apply = spyOn(vrp, "apply").mockResolvedValue(undefined);
    const { output, exitCode } = await circuit(copyOf("single-site"), ["apply", "switch", "--confirm"]);
    expect(output).toEndWith("✔ switch matches its config.\n");
    expect(exitCode).toBe(0);
    expect(apply).not.toHaveBeenCalled();
});

test("after the changes, apply shows the problems of the device, and the exit code is 1", async () => {
    deviceHas(routeros, "nothing");
    spyOn(routeros, "apply").mockResolvedValue(undefined);
    spyOn(routeros, "health").mockResolvedValue({ run: async () => ["BGP neighbor transit is down"] });

    const { output, exitCode } = await circuit(copyOf("single-site"), ["apply", "router", "--confirm"]);
    expect(output).toEndWith("Circuit sent the changes, but the device has these problems:\n  BGP neighbor transit is down\n");
    expect(exitCode).toBe(1);
});

test("with `--console`, Circuit does not measure the path, and the device must have `connection.console`", async () => {
    const without = await circuit(copyOf("single-site"), ["diff", "router", "--console"]);
    expect(without.output).toContain("router: `connection.console` is necessary for `--console`.");
    expect(without.exitCode).toBe(1);

    const measure = spyOn(PathCheck, "measure").mockResolvedValue({ sent: 20, times: [] });
    measure.mockClear();
    const read = spyOn(routeros, "read").mockImplementation(async (each) => routeros.render(each));
    const consoleOnly = device("as64500", "edge-01")
        .replace('host: "192.0.2.1", user: "netops"', 'user: "netops", console: { port: "/dev/ttyUSB0", baud: 115200 }')
        .replace("RB5009UG+S+", "CCR2216-1G-12XS-2XQ");
    const folder = lab("export const as64500 = circuit({ asn: 64500, sites: { lab: {} } });\n", { "lab/edge-01.ts": consoleOnly });

    const applied = await circuit(folder, ["apply", "edge-01", "--confirm"]);
    expect(applied.output).toContain("edge-01 matches its config.");
    expect(read.mock.calls.at(-1)![2]).toMatchObject({ console: true });
    expect(measure).not.toHaveBeenCalled();
});

const FILTERED = `routing: {
        prefix_sets: { customer: { source: { registry: "ripe-stat", query: "AS64501", family: "ipv4" } } },
    },`;

test("before a plan, Circuit gets the prefixes of a registry, and an error of the registry stops the command", async () => {
    deviceHas(routeros, "nothing");
    const plan = spyOn(routeros, "plan");
    const request = spyOn(globalThis, "fetch").mockImplementation((async () =>
        Response.json({ data: { prefixes: [{ prefix: "198.51.100.0/24" }] } })) as never);
    const project = () =>
        lab("export const as64500 = circuit({ asn: 64500, sites: { lab: {} } });\n", {
            "lab/edge-01.ts": device("as64500", "edge-01", FILTERED),
        });

    const { output } = await circuit(project(), ["diff", "edge-01"]);
    expect(output).toContain("customer: ripe-stat AS64501 gave 1 ipv4 prefix");
    expect(plan.mock.calls[0]![0]).toContain("198.51.100.0/24");

    request.mockImplementation((async () => new Response("", { status: 500 })) as never);
    const failed = await circuit(project(), ["diff", "edge-01"]);
    expect(failed.output).toContain("routing.prefix_sets.customer: ripe-stat AS64501: ripe-stat replied with status 500.");
    expect(failed.exitCode).toBe(1);
});

test("addresses shows the used and the free address space, as text or as JSON", async () => {
    const text = await circuit(copyOf("backbone"), ["addresses", "198.51.100.0/24"]);
    expect(text.output).toContain("198.51.100.0/24");
    expect(text.output).not.toContain("2001:db8:100::/48");

    const json = await circuit(copyOf("backbone"), ["addresses", "--format", "json"]);
    const report = JSON.parse(json.output.slice(json.output.indexOf("{\n"))) as { spaces: { prefix: string; owner: string }[] };
    expect(report.spaces.map((space) => [space.prefix, space.owner])).toContainEqual([
        "198.51.100.0/24",
        "prefixes ours.v4 in circuit.ts, BGP origin on core-01, core-02",
    ]);

    const address = await circuit(copyOf("backbone"), ["addresses", "192.0.2.0"]);
    expect(address.output).toContain("192.0.2.0 is not a prefix. Write a prefix such as 192.0.2.0/24.");
    expect(address.exitCode).toBe(1);
});

test("in a project with two networks, addresses writes the network before the name of the prefixes", async () => {
    const network = (asn: number, prefix: string) =>
        `export const as${asn} = circuit({ asn: ${asn}, sites: {}, prefixes: { ours: { v4: "${prefix}" } } });\n`;
    const { output } = await circuit(lab(network(64500, "198.51.100.0/24") + network(64501, "203.0.113.0/24")), ["addresses"]);
    expect(output).toContain("as64500.ours");
    expect(output).toContain("as64501.ours");
});

test("nat lookup prints the subscriber of a port, as text or as JSON", async () => {
    const text = await circuit(copyOf("edge-router"), ["nat", "lookup", "198.51.100.7", "40000"]);
    expect(text.output).toContain("edge-01: 198.51.100.7:40000 is 100.64.0.243");

    const json = await circuit(copyOf("edge-router"), ["nat", "lookup", "198.51.100.7", "40000", "--format", "json"]);
    expect(json.output).toContain('"subscriber": "100.64.0.243"');
});

test("nat lookup tells you why it does not find an address", async () => {
    const lookup = async (example: string, ...args: string[]) => circuit(copyOf(example), ["nat", "lookup", ...args]);

    expect((await lookup("edge-router", "2001:db8::1")).output).toContain(
        "2001:db8::1 is not an IPv4 address. Write an address such as 198.51.100.7."
    );
    expect((await lookup("edge-router", "198.51.100.7", "80")).output).toContain("port 80 is less than 1024");
    expect((await lookup("edge-router", "203.0.113.200")).output).toContain(
        "203.0.113.200 is not in a NAT pool, and not in a prefix of subscribers (`if.src`). The pools are:\n  edge-01: to_pool 198.51.100.0/27 for 100.64.0.0/22"
    );
    const none = await lookup("single-site", "203.0.113.200");
    expect(none.output).toContain("No device has a `firewall.nat.source` rule with `to_pool`.");
    expect(none.exitCode).toBe(1);
});

const scheme = (asn: number, communities = "") => `export const as${asn} = circuit({ asn: ${asn}, sites: {}, ${communities} });\n`;
const BLACKHOLE = "communities: { blackhole: { code: 666 } },";

test("communities uses the only network that has communities, and prints them in the selected format", async () => {
    const one = scheme(64500, BLACKHOLE) + scheme(64501);
    expect((await circuit(lab(one), ["communities"])).output).toContain("# AS64500 communities written by Circuit");
    expect((await circuit(lab(one), ["communities", "--format", "alice"])).output).toContain("[bgp_communities]");
});

test("if two networks have communities, you must select one of them", async () => {
    const two = scheme(64500, BLACKHOLE) + scheme(64501, BLACKHOLE);
    const terminal = await circuit(lab(two), ["communities"], { answers: ["as64501"] });
    expect(terminal.output).toContain("? Select a network.\n  as64500 (AS64500)\n  as64501 (AS64501)\n");
    expect(terminal.output).toContain("# AS64501 communities written by Circuit");

    const script = await circuit(lab(two), ["communities"]);
    expect(script.output).toContain("Give one of the networks: as64500, as64501.");
    expect(script.exitCode).toBe(1);

    expect((await circuit(lab(two), ["communities", "as64500"])).output).toContain("# AS64500 communities written by Circuit");
});

test("communities tells you if a network is unknown or has no communities", async () => {
    const one = scheme(64500, BLACKHOLE) + scheme(64501);
    expect((await circuit(lab(one), ["communities", "lab"])).output).toContain(
        "The project has no network lab. Its networks are: as64500, as64501"
    );
    expect((await circuit(lab(one), ["communities", "as64501"])).output).toContain("as64501 has no communities in `circuit.ts`.");

    const none = await circuit(lab(scheme(64500)), ["communities"]);
    expect(none.output).toContain("No network has communities in `circuit.ts`.");
    expect(none.exitCode).toBe(1);
});
