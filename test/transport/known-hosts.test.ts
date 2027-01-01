import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { KnownHosts } from "../../src/transport/known-hosts";

const ED25519 = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKChVW0KKwfl5tr/aL3zslJSnwwy84oeEYwHXPuhkSmT";
const ED25519_FINGERPRINT = "SHA256:JiA4TR3eOWTrYajJppowRhhBnyWefsh7IYZSuRNttCM";
const OTHER = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIG9XffY/XlPQDuhf76IeSJSoMJk2NgjfsS6/YNI3smOI";
const OTHER_FINGERPRINT = "SHA256:5j+UrRZtWE7kJYDF2fsWZS7A9ZoLdV9aRoUE2ET0FfA";
const RSA =
    "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQC1ohXQukMqRq2+1KKs86nI6zuu6kZlbwVbpDzKvXakFv++MMh1S/C/A3me28RyjaF8PowrCfgCw442qXvUchXFs6NMcIy8OFUZClGVOG9S2W48Ha+vyYgxzkHQDGnMiu1YRuK37lgjNZbqZLrSerwFRbt2uhYPm01uHmr+AINLkV1gbV/aTDdJ8XcsFUZl5LJnlku4w8VwSBGSLCV/WuCn2LTBtqTdZCvvR7NdYyZfJQmO2pnvs0TaewW7aHULVgWQC6hwqhsl6Jb61qSJp1CfBXIc2HerDwqWMaixS58F+ts5u50+LbKI4/GKX4qVjWROGp03iIhLjIO5XCwDUD6b";
const RSA_FINGERPRINT = "SHA256:UjogQ9qVryptAqvt19VBv8G4y0PrdmBdKqhgEfCAv4M";

const HASHED = "|1|S/F3TlyGBd7oe3YSBWB/Whn2XqY=|Ky0vE6i2JiNM/iMSrKBDio/TJ5E=";
const HASHED_PORT = "|1|1/AME0QmxZ7G14IBZzhQhSHV9Lc=|cQvCvXYFZC1nuTt6amj5yCA3oDk=";

const HOST = "10.99.0.1";

const blob = (line: string) => Buffer.from(line.split(" ")[1]!, "base64");

let folder = "";
let file = "";

beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "circuit-known-hosts-"));
    file = join(folder, ".ssh", "known_hosts");
});

afterEach(() => rmSync(folder, { recursive: true, force: true }));

function check(lines: string[], host = HOST, port = 22, allowed?: string[]) {
    const told: string[] = [];
    if (lines.length) {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, `${lines.join("\n")}\n`);
    }
    return { told, ...new KnownHosts(file).check(host, port, allowed, (message) => told.push(message)) };
}

describe("a known host", () => {
    test("a clear-text line, a hashed line, and a list of names agree with their key, and Circuit gives no message", () => {
        for (const line of [`${HOST} ${ED25519}`, `${HASHED} ${ED25519}`, `edge-01.example.net,${HOST} ${ED25519} edge-01`]) {
            const known = check([line]);

            expect(known.verify(blob(ED25519))).toBe(true);
            expect(known.told).toEqual([]);
            expect(readFileSync(file, "utf8")).toBe(`${line}\n`);
        }
    });

    test("a port that is not 22 agrees only with [host]:port, in clear text or hashed", () => {
        for (const line of [`[${HOST}]:2222 ${ED25519}`, `${HASHED_PORT} ${ED25519}`]) {
            expect(check([line], HOST, 2222).verify(blob(OTHER))).toBe(false);
            expect(check([line]).verify(blob(OTHER))).toBe(true);
        }

        expect(check([`${HOST} ${ED25519}`], HOST, 2222).verify(blob(OTHER))).toBe(true);
    });

    test("* and ? agree with all hosts of the pattern, and ! removes a host from them", () => {
        expect(check([`10.99.0.* ${ED25519}`]).verify(blob(OTHER))).toBe(false);
        expect(check([`10.99.0.? ${ED25519}`]).verify(blob(OTHER))).toBe(false);
        expect(check([`10.99.0.?? ${ED25519}`]).verify(blob(OTHER))).toBe(true);
        expect(check([`10.99.0.*,!${HOST} ${ED25519}`]).verify(blob(OTHER))).toBe(true);
        expect(check([`!${HOST},10.99.0.* ${ED25519}`]).verify(blob(OTHER))).toBe(true);
        expect(check([`10.99.0x1 ${ED25519}`]).verify(blob(OTHER))).toBe(true);
    });

    test("uppercase and lowercase names agree", () => {
        expect(check([`EDGE-01.example.net ${ED25519}`], "edge-01.EXAMPLE.net").verify(blob(OTHER))).toBe(false);
    });

    test("the message for a changed key gives the file, the line, the two fingerprints, and the command that removes the previous key", () => {
        const known = check(["# Kept by hand", `${HOST} ${ED25519}`]);

        expect(known.verify(blob(OTHER))).toBe(false);
        const refusal = known.explain(new Error("Host denied (verification failed)"));
        expect(refusal.message).toBe(
            `The host key of ${HOST} changed: it shows the ED25519 key ${OTHER_FINGERPRINT}, but ${file} line 2 contains ${ED25519_FINGERPRINT}. It is possible that an attacker between you and the device wants the password. Thus Circuit sent no password and no key. If you replaced the device or installed it again, remove the previous key with \`ssh-keygen -f ${file} -R ${HOST}\`, and connect again.`
        );
        expect((refusal as Error & { level?: string }).level).toBe(KnownHosts.LEVEL);
        expect(known.told).toEqual([]);
    });

    test("for a port that is not 22, the command puts [host]:port between two ' characters", () => {
        const known = check([`[${HOST}]:2222 ${ED25519}`], HOST, 2222);

        expect(known.verify(blob(OTHER))).toBe(false);
        expect(known.explain(new Error("Host denied (verification failed)")).message).toContain(
            `The host key of ${HOST} on port 2222 changed:`
        );
        expect(known.explain(new Error("Host denied (verification failed)")).message).toContain(
            `\`ssh-keygen -f ${file} -R '[${HOST}]:2222'\``
        );
    });

    test("Circuit accepts each key that the file contains for a host", () => {
        const known = check([`${HOST} ${RSA}`, `${HOST} ${ED25519}`]);

        expect(known.verify(blob(ED25519))).toBe(true);
        expect(known.verify(blob(RSA))).toBe(true);
        expect(known.verify(blob(OTHER))).toBe(false);
    });

    test("Circuit rejects a key with the mark @revoked, also when a different line contains it", () => {
        const known = check([`${HOST} ${ED25519}`, `@revoked * ${ED25519}`]);

        expect(known.verify(blob(ED25519))).toBe(false);
        expect(known.explain(new Error("Host denied (verification failed)")).message).toBe(
            `${HOST} shows the ED25519 key ${ED25519_FINGERPRINT}, and ${file} line 2 marks that key as @revoked. Thus Circuit sent no password and no key. Give the device a new host key.`
        );
    });

    test("a host with only a @revoked line is a new host", () => {
        const known = check([`@revoked * ${OTHER}`]);

        expect(known.algorithms).toBeUndefined();
        expect(known.verify(blob(ED25519))).toBe(true);
    });

    test("Circuit ignores an `@cert-authority` line, because it does not check host certificates", () => {
        const known = check([`@cert-authority * ${ED25519}`]);

        expect(known.verify(blob(OTHER))).toBe(true);
        known.signed();
        expect(known.told).toHaveLength(1);
    });

    test("Circuit reads the file of the system, and does not write it", () => {
        const system = join(folder, "ssh_known_hosts");
        writeFileSync(system, `${HOST} ${ED25519}\n`);
        const known = new KnownHosts(file, [system]).check(HOST, 22);

        expect(known.verify(blob(ED25519))).toBe(true);
        expect(known.verify(blob(OTHER))).toBe(false);
        expect(known.explain(new Error("Host denied (verification failed)")).message).toContain(`${system} line 1 contains`);
        expect(readFileSync(system, "utf8")).toBe(`${HOST} ${ED25519}\n`);
    });
});

describe("a new host", () => {
    test("after the device signs with the key, Circuit adds it to a private file of the user, and tells the fingerprint one time", () => {
        const known = check([]);

        expect(known.algorithms).toBeUndefined();
        expect(known.verify(blob(ED25519))).toBe(true);
        expect(existsSync(file)).toBe(false);
        expect(known.told).toEqual([]);

        known.signed();
        known.signed();
        expect(readFileSync(file, "utf8")).toBe(`${HOST} ${ED25519}\n`);
        expect(known.told).toEqual([
            `First login to ${HOST}: its ED25519 key ${ED25519_FINGERPRINT} was not in ${file}. Circuit added it.`,
        ]);
        if (process.platform !== "win32") {
            expect(statSync(file).mode & 0o777).toBe(0o600);
            expect(statSync(join(folder, ".ssh")).mode & 0o777).toBe(0o700);
        }

        const again = new KnownHosts(file).check(HOST, 22);
        expect(again.verify(blob(ED25519))).toBe(true);
        expect(again.verify(blob(OTHER))).toBe(false);
    });

    test("when Circuit cannot write the file, it accepts the key and tells that the next login cannot check it", () => {
        writeFileSync(join(folder, ".ssh"), "a file, not a folder");
        const known = check([]);

        expect(known.verify(blob(ED25519))).toBe(true);
        known.signed();
        expect(known.told).toEqual([
            expect.stringMatching(
                / is not in .*known_hosts, and Circuit could not add it \(.+\)\. Thus the next login cannot check the key\.$/
            ),
        ]);
    });

    test("for a port that is not 22, Circuit adds the key as [host]:port after the last line", () => {
        const known = check(["# Kept by hand"]);
        writeFileSync(file, "# Kept by hand");

        expect(known.verify(blob(RSA))).toBe(true);
        known.signed();
        expect(readFileSync(file, "utf8")).toBe(`# Kept by hand\n${HOST} ${RSA}\n`);
        expect(known.told).toEqual([`First login to ${HOST}: its RSA key ${RSA_FINGERPRINT} was not in ${file}. Circuit added it.`]);

        const port = check([], "Edge-01.example.net", 2222);
        expect(port.verify(blob(ED25519))).toBe(true);
        port.signed();
        expect(readFileSync(file, "utf8")).toEndWith(`\n[edge-01.example.net]:2222 ${ED25519}\n`);
    });
});

describe("the host key types that Circuit accepts", () => {
    test("Circuit accepts only the types that the file contains for the host", () => {
        expect(check([`${HOST} ${ED25519}`]).algorithms).toEqual(["ssh-ed25519"]);
        expect(check([`${HOST} ${RSA}`, `${HOST} ${ED25519}`]).algorithms).toEqual([
            "ssh-ed25519",
            "rsa-sha2-512",
            "rsa-sha2-256",
            "ssh-rsa",
        ]);
    });

    test("Circuit accepts only the types that the platform accepts", () => {
        expect(check([`${HOST} ${RSA}`], HOST, 22, ["ssh-rsa"]).algorithms).toEqual(["ssh-rsa"]);
        expect(check([], HOST, 22, ["ssh-rsa"]).algorithms).toEqual(["ssh-rsa"]);
    });

    test("when no type agrees, Circuit does not connect, and the message gives the types of the file and of the platform", () => {
        expect(() => check([`${HOST} ${ED25519}`], HOST, 22, ["ssh-rsa"])).toThrow(
            `Circuit cannot check the host key of ${HOST}. ${file} line 1 contains its ssh-ed25519 key, and Circuit logs in to it only with a host key of type ssh-rsa. If you trust the device, add its other keys with \`ssh-keyscan ${HOST} >> ${file}\`, and connect again.`
        );
    });

    test("when a device has none of the types in the file, the message gives the command that removes the previous key", () => {
        const known = check([`[${HOST}]:2222 ${ED25519}`], HOST, 2222);
        const refusal = known.explain(new Error("Handshake failed: no matching host key format"));

        expect(refusal.message).toBe(
            `${HOST} on port 2222 has none of the host key types that ${file} line 1 contains for it (ED25519). It can be a different device, or an attacker between you and the device. Thus Circuit sent no password and no key. If you replaced the device or installed it again, remove the previous key with \`ssh-keygen -f ${file} -R '[${HOST}]:2222'\`, and connect again.`
        );
        expect((refusal as Error & { level?: string }).level).toBe(KnownHosts.LEVEL);

        const other = new Error("Connection lost before handshake");
        expect(known.explain(other)).toBe(other);
    });
});
