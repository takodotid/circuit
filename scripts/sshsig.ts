import { createHash, createPublicKey, sign } from "node:crypto";
import type { KeyObject } from "node:crypto";

// Signs data as `ssh-keygen -Y sign` does, because the installers verify the signature with `ssh-keygen -Y verify`.
export class SshSig {
    static readonly NAMESPACE = "circuit-release";
    static readonly PRINCIPAL = "circuit-release";

    private static readonly LENGTH_BYTES = 4;

    private static readonly ED25519_KEY_BYTES = 32;

    private static string(value: Buffer | string): Buffer {
        const bytes = typeof value === "string" ? Buffer.from(value) : value;
        const length = Buffer.alloc(SshSig.LENGTH_BYTES);
        length.writeUInt32BE(bytes.length);
        return Buffer.concat([length, bytes]);
    }

    static publicKey(pem: string): string {
        return `ssh-ed25519 ${SshSig.publicBlob(createPublicKey(pem)).toString("base64")}`;
    }

    private static publicBlob(key: KeyObject): Buffer {
        const raw = key.export({ type: "spki", format: "der" }).subarray(-SshSig.ED25519_KEY_BYTES);
        return Buffer.concat([SshSig.string("ssh-ed25519"), SshSig.string(raw)]);
    }

    static sign(data: Buffer, privateKey: KeyObject): string {
        const hash = createHash("sha512").update(data).digest();
        const signed = Buffer.concat([
            Buffer.from("SSHSIG"),
            SshSig.string(SshSig.NAMESPACE),
            SshSig.string(""),
            SshSig.string("sha512"),
            SshSig.string(hash),
        ]);
        const signature = sign(null, signed, privateKey);

        const blob = Buffer.concat([
            Buffer.from("SSHSIG"),
            Buffer.from([0, 0, 0, 1]),
            SshSig.string(SshSig.publicBlob(createPublicKey(privateKey))),
            SshSig.string(SshSig.NAMESPACE),
            SshSig.string(""),
            SshSig.string("sha512"),
            SshSig.string(Buffer.concat([SshSig.string("ssh-ed25519"), SshSig.string(signature)])),
        ]);
        const lines = blob.toString("base64").match(/.{1,70}/g)!;
        return `-----BEGIN SSH SIGNATURE-----\n${lines.join("\n")}\n-----END SSH SIGNATURE-----\n`;
    }
}
