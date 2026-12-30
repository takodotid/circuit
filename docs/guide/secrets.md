---
description: Circuit encrypts passwords and keys in .circuit/secrets, which you can safely commit. One password opens this file, and the password does not go into git.
---

# Secrets

<img class="illustration" src="/illustrations/guide/secrets.webp" alt="A file of encrypted lines behind a padlock. The key of the padlock is on a different card, and a line goes from the padlock to a router." width="1536" height="1024">

A device file does not contain passwords. It contains only the name of a secret:

```ts
// In system
users: { operator: { role: "admin", password: secret("EDGE_01_PASSWORD") } },
```

This command writes the encrypted value to `.circuit/secrets`:

```sh
circuit secrets set EDGE_01_PASSWORD
```

Type the value when Circuit shows the question. The terminal does not show the value that you type. If the secrets file is new, Circuit also needs a new password for the file, with a minimum of 12 characters. If you do not type a password, Circuit creates one and shows it one time.

::: warning CAUTION
Immediately save this password in your password manager. If you lose the password, you must set all the secrets again.
:::

## How Circuit keeps secrets {#how-it-works}

<SecretsDiagram />

- **You can safely commit `.circuit/secrets`.** Each value is encrypted, in a `NAME="encrypted:..."` line, thus your team can share the secrets through git. For the details of the encryption, refer to [SECURITY.md](https://github.com/takodotid/circuit/blob/main/SECURITY.md#how-secrets-are-encrypted).
- **One password opens the secrets file.** The password is not in the file, and not in `circuit.ts`.
- **A value can be a [1Password](/integrations/1password) reference** (`op://...`).
- **Circuit removes secrets from its output.** If a secret has 6 characters or more, Circuit shows `<redacted>` in its position. This also applies to Studio and to the replies of a device. However, an interactive console from `circuit access-console` shows the output of the device without this protection.

::: details Where Circuit gets the password

Circuit uses the first of these sources that contains the password:

| Number | Source                                                                 | Content                                                                                        |
| ------ | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 1      | `CIRCUIT_SECRETS_PASSWORD` in the environment, such as in CI           | The password, or a 1Password reference.                                                        |
| 2      | `CIRCUIT_SECRETS_PASSWORD="op://vault/item/field"` in the secrets file | Only a [1Password](/integrations/1password) reference.                                         |
| 3      | The memory of Circuit                                                  | The password that you typed, if you let Circuit [keep it in memory](#remembering-for-a-while). |
| 4      | A question in the terminal                                             | The password that you type when a command needs a secret.                                      |

These commands can need a secret: `diff`, `apply`, `exec`, `bgp`, `access-console`, `sync`, and `circuit secrets`. Studio also needs a secret when it reads a device. However, Studio uses only the first three sources, because it cannot show the question.

:::

## Edit secrets

`circuit secrets` opens all the decrypted secrets in a text editor in the terminal:

```
# The secrets of Circuit. Each value is encrypted, thus you can commit this file. To change a secret, use circuit secrets.
EDGE_01_PASSWORD=s3cret-value
SNMP_COMMUNITY=op://Network/SNMP/password
```

You can change, add, and delete lines. To save the changes, press **Ctrl+S**. To close the editor, press **Esc**. Circuit encrypts again only the values that you changed, thus git shows only those values as changes. Circuit does not write a decrypted value to disk.

If a value starts or ends with a space, write the value between quotation marks: `NAME=" value "`.

For the other `secrets` commands, refer to [the circuit command](/reference/cli#secrets).

## Passwords in memory {#remembering-for-a-while}

Circuit can keep the password that you typed, and the values that it read from 1Password, in memory. The next commands then do not show the question again. When Circuit reads a password, you can select how long it keeps the password: 10 minutes, 30 minutes, or 24 hours. You can also select that Circuit does not keep it.

Circuit does not write these secrets to a file. It removes them from memory when the time ends, when the computer restarts, or when you run `circuit secrets forget`.

::: warning CAUTION
Do not keep secrets in memory on a computer that runs programs you do not trust. While Circuit keeps the secrets, all programs that run as your user can read them, and 1Password does not show a question. If you lock 1Password, Circuit continues to keep the secrets.
:::

Without a terminal, such as in a script, Circuit does not show a question for the password. It can use the secrets that are in memory.

## Change the password {#changing-the-password}

If a person who knows the password goes to a different team or company, change the password. If the password is possibly not secret, also change it.

1. Run `circuit secrets password`. If Circuit does not have the current password, type the current password. Then type the new password.
2. Commit `.circuit/secrets`.
3. Give the new password to your team. If the previous password is in 1Password, write the new password in the same item.

The previous password can open the secrets file in the previous commits. If that is a risk, also change the passwords on the devices.

### If a device password is not secret

Set a new password, and send it to the device:

```sh
circuit secrets set EDGE_01_PASSWORD
circuit apply edge-01 --secrets
```

If you pushed a commit with a password that is not encrypted, also do this. It does not help to delete the commit, because other persons possibly have a copy of it.

## Lab and staging

Define a lab or a staging environment as a different network. This network has its secrets file and its password:

```ts
// circuit.ts
export const as64500 = circuit({ asn: 64500, sites: { "fra-1": { description: "Frankfurt" } } }); // .circuit/secrets
export const lab = circuit({ sites: { lab: { description: "Lab rack" } }, secrets: { file: ".circuit/lab-secrets" } });
```

`circuit secrets` uses `.circuit/secrets`. To use a different file, add `--file`, such as `circuit secrets set EDGE_01_PASSWORD --file .circuit/lab-secrets`.

## The commit check

If the project is in a git repository, Circuit adds a git hook. The hook applies to all git programs, and stops a commit in these conditions:

| Problem in the commit                         | Correction                                                                                     |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| A secret is not encrypted.                    | Run `circuit secrets encrypt`, and then stage the file again.                                  |
| A secrets file contains its password.         | Delete the line. The file can contain only a reference: `CIRCUIT_SECRETS_PASSWORD="op://..."`. |
| The project does not pass `circuit validate`. | Correct the errors that the hook shows. An experimental 🧪 field causes only a warning.        |

The hook also checks all the other Circuit projects in the repository, such as `customers/aluxis/`. It checks each project with the Circuit version of that project.

If the hook does not find Circuit on the computer, it stops all commits and tells you which program to install.

The hook does not run in these conditions:

- You commit with `git commit --no-verify`.
- You edit a file on the GitHub website.
- You commit in a new clone before you run Circuit there for the first time.
- The repository uses a different hooks folder (`core.hooksPath`), such as the folder of Husky. Circuit does not change this setting.

Circuit also checks the secrets file when a command needs a secret. If a value in the file is not encrypted, Circuit rejects the value.

## Other methods {#other-ways}

- **An environment variable:** Run `EDGE_01_PASSWORD=... circuit apply edge-01`. Circuit uses this value, and not the value in the secrets file. The value can be an `op://` reference.
- **A file:** Write `secretFile("keys/wg-edge-01.key")`. Circuit reads the file in the project, such as a private key. Do not commit this file.

## In Studio

The **Secrets** page in Studio shows the same secrets as `circuit secrets list`. To see the values, do these steps:

1. Open **Secrets**.
2. Type the password of the secrets file.
3. Press **Show values**.
4. When you do not need the values, press **Hide**.

<img class="screenshot light" src="/screenshots/studio-secrets-light.png" alt="The Secrets page of Studio, with the name of each secret, how Circuit keeps it, and the field for the password.">
<img class="screenshot dark" src="/screenshots/studio-secrets-dark.png" alt="The Secrets page of Studio, with the name of each secret, how Circuit keeps it, and the field for the password.">

Your browser decrypts the values, thus the password does not go to the server. If you load the page again, you must type the password again. You cannot change a value in Studio. To change a value, use `circuit secrets`.
