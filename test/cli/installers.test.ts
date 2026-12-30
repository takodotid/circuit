import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createPrivateKey, generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SshSig } from "../../scripts/sshsig";
import { Signing } from "../../src/cli/signing";

const root = join(import.meta.dir, "..", "..");
const windowsKeygen = join(process.env.WINDIR ?? "C:\\Windows", "System32", "OpenSSH", "ssh-keygen.exe");
const keygen = Bun.which("ssh-keygen") ?? (process.platform === "win32" && existsSync(windowsKeygen) ? windowsKeygen : undefined);

function keyPair(): { publicKey: string; privateKey: string } {
    return generateKeyPairSync("ed25519", {
        publicKeyEncoding: { type: "spki", format: "pem" },
        privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
}

test.skipIf(!keygen)("`ssh-keygen` accepts the signature of a release, but not a changed SHA256SUMS or a different key", () => {
    const folder = mkdtempSync(join(tmpdir(), "circuit-sshsig-"));
    const release = keyPair();
    const sums = Buffer.from("0123abcd  circuit-linux-x64\n4567ef01  circuit-windows-x64.exe\n");
    writeFileSync(
        join(folder, "allowed_signers"),
        `circuit-release namespaces="${SshSig.NAMESPACE}" ${SshSig.publicKey(release.publicKey)}\n`
    );

    const exitCodeFor = (data: Buffer, privateKey: string) => {
        writeFileSync(join(folder, "SHA256SUMS.sshsig"), SshSig.sign(sums, createPrivateKey(privateKey)));
        const args = ["-Y", "verify", "-f", join(folder, "allowed_signers"), "-I", SshSig.PRINCIPAL, "-n", SshSig.NAMESPACE];
        return spawnSync(keygen!, [...args, "-s", join(folder, "SHA256SUMS.sshsig")], { input: data }).status;
    };

    expect(exitCodeFor(sums, release.privateKey)).toBe(0);
    expect(exitCodeFor(Buffer.concat([sums, Buffer.from("x")]), release.privateKey)).not.toBe(0);
    expect(exitCodeFor(sums, keyPair().privateKey)).not.toBe(0);
    rmSync(folder, { recursive: true, force: true });
});

test("each installer has all release keys in the format of `ssh-keygen`", () => {
    for (const installer of ["install", "install.ps1"]) {
        const text = readFileSync(join(root, "docs", "public", installer), "utf8");
        for (const key of Signing.KEYS)
            expect(text).toContain(`${SshSig.PRINCIPAL} namespaces="${SshSig.NAMESPACE}" ${SshSig.publicKey(key)}`);
    }
});
