import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Platforms } from "../../src/platforms";
import { Ssh } from "../../src/transport/ssh";

const chr = process.env.CIRCUIT_TEST_CHR;

const repo = join(import.meta.dir, "..", "..");
const folder = realpathSync(mkdtempSync(join(tmpdir(), "circuit-chr-")));
const deviceFile = join(folder, "sites", "pop-1", "edge-01.ts");

const APPLY_MS = 600_000;

async function onChr(command: string): Promise<string> {
    const [host, port] = chr!.split(":");
    const client = await Ssh.connect({
        host: host!,
        port: Number(port),
        user: "operator",
        password: () => process.env.CIRCUIT_TEST_CHR_PASSWORD ?? "",
    });
    try {
        return await Ssh.exec(client, command);
    } finally {
        client.end();
    }
}

function circuit(...args: string[]): { status: number | null; output: string } {
    const run = spawnSync("bun", [join(repo, "src", "cli", "index.ts"), ...args], {
        cwd: folder,
        encoding: "utf8",
        env: { ...process.env, EDGE_01_PASSWORD: process.env.CIRCUIT_TEST_CHR_PASSWORD },
    });
    const output = `${run.stdout}${run.stderr}`;
    console.log(`$ circuit ${args.join(" ")}\n${output}`);
    return { status: run.status, output };
}

function replaced(text: string, from: string | RegExp, to: string | ((match: string, ...groups: string[]) => string)): string {
    const found = typeof from === "string" ? text.includes(from) : new RegExp(from).test(text);
    if (!found) throw new Error(`The edge router example no longer holds ${String(from)}. Adapt this test to it.`);
    return typeof to === "string" ? text.replace(from, to) : text.replace(from, to);
}

describe.skipIf(!chr)("One CHR with the edge router example", () => {
    let example = "";

    beforeAll(() => {
        cpSync(join(repo, "examples", "edge-router"), folder, { recursive: true });
        const [host, port] = chr!.split(":");

        let text = readFileSync(deviceFile, "utf8");
        text = replaced(text, 'model: "CCR2216-1G-12XS-2XQ"', 'model: "CHR"');
        text = replaced(text, 'host: "10.0.0.1"', `host: "${host}", port: ${port}`);
        text = replaced(text, /\n\s*\/\/ #region edge-acl[\s\S]*?\/\/ #endregion edge-acl/, "");
        text = replaced(text, /, ingress_acl: "edge"/g, "");
        text = replaced(text, /"1g-1"/g, '"virtual-1"');
        text = replaced(text, /"25g-(\d+)"/g, (_, n: string) => `"virtual-${Number(n) + 1}"`);

        example = text;
        writeFileSync(deviceFile, example);
    });

    afterAll(() => rmSync(folder, { recursive: true, force: true }));

    test(
        "The apply makes the CHR match the example, and disables the adapter that is not in the config",
        () => {
            const planned = circuit("diff", "edge-01");
            expect(planned.status).toBe(1);
            expect(planned.output).toContain("set [ find default-name=ether4 ] disabled=yes");
            expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
            expect(circuit("diff", "edge-01").status).toBe(0);
        },
        APPLY_MS
    );

    test(
        "The apply adds a BGP neighbor, a static route, and a firewall rule, and then removes them",
        () => {
            let changed = replaced(
                example,
                '"de-cix-rs-v4": {',
                `"de-cix-rs2-v4": {
                    address: "192.0.2.2",
                    remote_as: 6695,
                    description: "DE-CIX route server 2",
                    role: "rs",
                    max_prefixes: 100_000,
                    import_policy: "exchange-import",
                    export_policy: "export",
                    communities: { groups: ["exchange"] },
                },
                "de-cix-rs-v4": {`
            );
            changed = replaced(
                changed,
                "static_routes: [",
                'static_routes: [\n            { prefix: "203.0.113.64/26", next_hop: "203.0.113.1", description: "Through the transit" },'
            );
            changed = replaced(
                changed,
                '{ description: "Ping", if: { protocol: "icmp" }, then: "accept" },',
                '{ description: "Ping", if: { protocol: "icmp" }, then: "accept" },\n                    { description: "Traceroute", if: { protocol: "udp", dst_port: { min: 33434, max: 33534 } }, then: "accept" },'
            );

            writeFileSync(deviceFile, changed);
            const added = circuit("diff", "edge-01");
            expect(added.status).toBe(1);
            expect(added.output).toContain("name=de-cix-rs2-v4");
            expect(added.output).toContain("203.0.113.64/26");
            expect(added.output).toContain("33434-33534");
            expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
            expect(circuit("diff", "edge-01").status).toBe(0);

            writeFileSync(deviceFile, example);
            expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
            expect(circuit("diff", "edge-01").status).toBe(0);
        },
        APPLY_MS
    );

    test(
        "RouterOS prints the protocol numbers of firewall rules as names, for IPv4 and IPv6, and then the apply removes the rules",
        () => {
            writeFileSync(
                deviceFile,
                replaced(
                    example,
                    '{ description: "Ping", if: { protocol: "icmp" }, then: "accept" },',
                    `{ description: "Ping", if: { protocol: "icmp" }, then: "accept" },
                    { description: "IP in IP", if: { protocol: 4, src: "192.0.2.1/32" }, then: "accept" },
                    { description: "6in4", if: { protocol: 41, src: "192.0.2.1/32" }, then: "accept" },
                    { description: "SCTP", if: { protocol: 132, src: "2001:db8::1/128" }, then: "drop" },
                    { description: "Experimental", if: { protocol: 253 }, then: "drop" },`
                )
            );
            const planned = circuit("diff", "edge-01");
            expect(planned.output).toContain("protocol=ipencap");
            expect(planned.output).toContain("protocol=ipv6-encap");
            expect(planned.output).toContain("protocol=sctp");
            expect(planned.output).toContain("protocol=253");
            expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
            expect(circuit("diff", "edge-01").status).toBe(0);

            writeFileSync(deviceFile, example);
            expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
            expect(circuit("diff", "edge-01").status).toBe(0);
        },
        APPLY_MS
    );

    test(
        "The one uRPF mode of the router changes from the loose mode of the example to strict, and then to the default",
        () => {
            writeFileSync(deviceFile, replaced(example, /urpf: \{ ipv4: "loose" \}/g, 'urpf: { ipv4: "strict" }'));
            expect(circuit("diff", "edge-01").output).toContain("rp-filter=strict");
            expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
            expect(circuit("diff", "edge-01").status).toBe(0);

            writeFileSync(deviceFile, replaced(example, /, urpf: \{ ipv4: "loose" \}/g, ""));
            expect(circuit("diff", "edge-01").output).toContain("rp-filter=no");
            expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
            expect(circuit("diff", "edge-01").status).toBe(0);
        },
        APPLY_MS
    );

    test(
        "The device gets the two prefixes of `management.allow` correctly, and a change of one prefix length is one set in the plan",
        async () => {
            const two = replaced(example, 'allow: ["10.0.0.0/24"]', 'allow: ["10.0.0.0/24", "198.51.100.0/30"]');
            writeFileSync(deviceFile, two);
            expect(circuit("diff", "edge-01").output).toContain("~ set ssh address=10.0.0.0/24,198.51.100.0/30");
            expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
            expect(await onChr(":put [/ip service get ssh available-from]")).toBe("10.0.0.0/24;198.51.100.0/30");
            expect(circuit("diff", "edge-01").status).toBe(0);

            writeFileSync(deviceFile, replaced(two, "198.51.100.0/30", "198.51.100.0/29"));
            const wider = circuit("diff", "edge-01");
            expect(wider.output).toContain("1 command(s) in 1 step(s)");
            expect(wider.output).toContain("~ set ssh address=10.0.0.0/24,198.51.100.0/29");
            expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
            expect(await onChr(":put [/ip service get ssh available-from]")).toBe("10.0.0.0/24;198.51.100.0/29");
            expect(circuit("diff", "edge-01").status).toBe(0);

            writeFileSync(deviceFile, example);
            expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
            expect(circuit("diff", "edge-01").status).toBe(0);
        },
        APPLY_MS
    );

    test(
        "The apply adds BPDU guard, root guard, DHCP snooping, and RA guard, and then removes them",
        () => {
            let changed = replaced(
                example,
                "switching: {",
                "switching: {\n        stp: {},\n        dhcp_snooping: true,\n        ra_guard: true,"
            );
            changed = replaced(
                changed,
                'access_vlan: "transit" }',
                'access_vlan: "transit", stp: { guard: "root" }, dhcp_trusted: true, ra_trusted: true }'
            );
            changed = replaced(changed, 'access_vlan: "exchange" }', 'access_vlan: "exchange", stp: { edge: true, bpdu_guard: true } }');

            writeFileSync(deviceFile, changed);
            const added = circuit("diff", "edge-01");
            expect(added.output).toContain("dhcp-snooping=yes");
            expect(added.output).toContain("bpdu-guard=yes");
            expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
            expect(circuit("diff", "edge-01").status).toBe(0);

            writeFileSync(deviceFile, example);
            expect(circuit("diff", "edge-01").output).toContain("ra-guard=no");
            expect(circuit("apply", "edge-01", "--confirm").status).toBe(0);
            expect(circuit("diff", "edge-01").status).toBe(0);
        },
        APPLY_MS
    );

    test("circuit learn reads the version and the model of a CHR", async () => {
        const [host, port] = chr!.split(":");
        const password = () => process.env.CIRCUIT_TEST_CHR_PASSWORD ?? "";
        const learned = await Platforms.get("routeros").learn!({ host: host!, port: Number(port), user: "operator", password });

        expect(learned).toEqual({ os: expect.stringContaining("MikroTik RouterOS 7."), model: "CHR" });
    });
});
