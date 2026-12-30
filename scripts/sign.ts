import { createPrivateKey, sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { Signing } from "../src/cli/signing";
import { SshSig } from "./sshsig";

// Writes the signature for Circuit in `<file>.sig`, and the signature for the installers in `<file>.sshsig`.
const file = process.argv[2];
const key = process.env.RELEASE_SIGNING_KEY;
if (!file) throw new Error("Write the path of the file after the command, such as `dist/release/SHA256SUMS`.");
if (!key) throw new Error("Set RELEASE_SIGNING_KEY to the private key of the release.");

const data = readFileSync(file);
const privateKey = createPrivateKey(key);
const signature = sign(null, data, privateKey).toString("base64");
if (!Signing.verify(data, signature))
    throw new Error("RELEASE_SIGNING_KEY does not agree with a key in src/cli/signing.ts, thus Circuit will reject this release.");

writeFileSync(`${file}.sig`, `${signature}\n`);
writeFileSync(`${file}.sshsig`, SshSig.sign(data, privateKey));
console.log(`Signed ${file}.`);
