# Security

## Report a vulnerability

Send a private report. Do not write about the vulnerability in a public issue. The maintainers need time to fix the problem before it is public.

- **On GitHub.** [Report a vulnerability](https://github.com/takodotid/circuit/security/advisories/new) from the Security tab. Only the maintainers can see the report.
- **By email.** Write to noc@tako.id.

Include these items:

- The Circuit version (`circuit --version`), your OS, and the platform of the device, such as RouterOS 7.23
- The actions that an attacker can do, and the access that the attacker must have first
- The steps or the config that show the problem.

Use documentation addresses. Do not include real passwords, real keys, or device output that contains them.

The maintainers will tell you that they received the report, and they will tell you their results. The release with the fix gives your name. If you do not want this, tell the maintainers.

## Versions that get fixes

The newest release of the newest line gets fixes. It is `latest` on npm. A previous line, such as 1.9.x when 1.16.x is the newest, can also get a security fix as a backport. Before you send a report, run `circuit update`, and check that the problem occurs in the new version.

## Examples of vulnerabilities

A vulnerability is a security error in Circuit. These are examples:

- Circuit prints a secret, logs it, or writes it to a file without encryption.
- Circuit sends a secret to the page of Studio without encryption.
- `circuit exec` sends a command that changes a device.
- Circuit sends a password or a key to a device before it checks the SSH host key against `known_hosts`. This example also applies to the jump host of a console.
- Circuit sends a password or a key although the host key is different from all known keys of that host ([Host keys](https://circuit.tako.id/guide/apply#host-keys)).
- The commit hook that Circuit wrote accepts a secret without encryption.
- A secrets file opens without its password, or a value opens with a different name.
- Studio answers on a host name that is not permitted.
- Studio reads a device when you started it with `--host`.
- After an apply, you cannot connect to the device, and the device does not roll back. This is a vulnerability only if the safe apply of the platform must find that condition.
- Circuit or an installer installs a binary when the release key did not sign its `SHA256SUMS`, or when the binary does not match `SHA256SUMS`.
- A version that is in an advisory runs a command although Circuit can install a version without the problem, or `circuit update` shows a version that is in an advisory.
- A version on npm has no provenance statement from the GitHub Actions of this repository.

If the software of a device has a vulnerability, report it to the vendor. If a config is not safe, such as a firewall that accepts too much traffic, fix the config.

## How users get a fix

If a version has a security problem, this repository publishes a GitHub security advisory. `npm audit` also reads the advisory. Each advisory gives this information:

- The versions with the problem, such as `>= 1.10.0, < 1.16.0` and `< 1.9.5`
- The fixed versions, such as `1.16.0` and `1.9.5`.

Circuit obeys each advisory, for all levels of severity:

- Circuit reads the advisories a maximum of one time in 2 minutes, without a login. `circuit update` reads them each time.
- If a project or the installed app uses a version with the problem, Circuit runs no command until you change that version. The version can be newer, or an older version without the problem.
- If there is no version without the problem, Circuit shows a warning and runs the command. Thus you can always operate your network.
- A release that is less than 24 hours old is an option only if no other newer version is without the problem.
- In CI, the command stops and shows the fixed versions.
- Circuit does not offer a version with the problem.

To publish a fix:

1. Fix the problem on each line that gets fixes.
2. Release the newest version (`1.16.0`) first. Then release each backport (`1.9.5`) from a branch for its line, with the tag `v1.9.5`.
3. On GitHub, go to **Security > Advisories > New draft security advisory**.
4. Select npm, and enter the package `@takodotid/circuit`.
5. For each line, enter the range of versions with the problem, and the fixed version. Then select the severity.
6. Publish the advisory. All installations of Circuit see it in a maximum of 2 minutes.
7. Log in to npm. To show a warning to users who install from npm, run `npm deprecate "@takodotid/circuit@<range>" "Security: GHSA-..., update to 1.16.0 or 1.9.5"`.

Do not remove a version from npm, because projects pin it. If an attacker changed a binary, also delete the files of that binary from the GitHub release.

## Signed releases

The release workflow signs the `SHA256SUMS` file of each release with the Ed25519 release key of Circuit. The key is in the repository secret `RELEASE_SIGNING_KEY`. The workflow makes two signatures:

| File                | Format               | Used by                                                                                                            |
| ------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `SHA256SUMS.sig`    | Ed25519, base64      | Circuit, when it updates the app, and when it downloads the version of a project                                   |
| `SHA256SUMS.sshsig` | `ssh-keygen -Y sign` | The installers (`curl ... \| sh` and `irm ... \| iex`), and the Homebrew tap of Tako before it updates its formula |

Circuit and the installers contain the public keys. They install a binary only if one of these keys signed `SHA256SUMS`, and if the binary matches `SHA256SUMS`.

The installers use `ssh-keygen -Y verify`, because PowerShell 5.1 and the `openssl` of macOS do not have Ed25519. Without `ssh-keygen`, the installers do not install Circuit.

To change the key:

1. Add the new public key next to the previous key in `src/cli/signing.ts` and in the two installers.
2. Add the new public key to `scripts/circuit-release.allowed_signers` in the tap (`takodotid/homebrew-tap`).
3. Release a version.
4. Change the repository secret to the new private key.

## How secrets are encrypted

Circuit encrypts each value in a secrets file independently. It does not encrypt the names. Thus, git shows which secret changed.

- **Encryption.** Circuit uses AES-256-GCM, with a new random 12-byte IV for each value. If a person changes an encrypted value manually, the value does not open.
- **Key:** scrypt (N = 2^17, r = 8, p = 1) makes the key from the password of the file. Each file has a random 16-byte salt. A new password gets a new salt.
- **Name.** The encryption authenticates the name of the secret together with its value. If a person moves a value to a different name, the value does not open.
- **Password.** The password is not in the file. [Secrets](https://circuit.tako.id/guide/secrets) tells you where Circuit gets the password.
- **Studio.** Studio decrypts the values in the browser with the same algorithms. The password stays in the page.

A password must have a minimum of 12 characters. If you do not enter a password, Circuit makes a password of 32 characters.
