---
description: Passwords and keys live encrypted in .circuit/secrets, safe to commit. One password opens them, and it never goes into git.
---

# Secrets

<img class="illustration" src="/illustrations/guide/secrets.webp" alt="A file of scrambled lines behind a padlock, its key kept apart on a card, and a line from the padlock to a router." width="1536" height="1024">

A device's file never holds a password. It only points to one by its name:

```ts
// In system
users: { operator: { role: "admin", password: secret("EDGE_01_PASSWORD") } },
```

The value goes in `.circuit/secrets`, encrypted:

```sh
circuit secrets set EDGE_01_PASSWORD
```

Circuit asks for the value without showing it. The first time, it also asks you to choose a password of at least 12 characters for the file. If you leave it empty, Circuit makes one and shows it once.

**Save that password in your password manager right away.** If you lose it, you have to set every secret again.

## How it works

<SecretsDiagram />

- **`.circuit/secrets` is safe to commit.** Each value is encrypted, in a `NAME="encrypted:..."` line, so your team shares secrets through git.
- **One password opens the file.** It is never in the file or in `circuit.ts`.
- **Any value can be a [1Password](/integrations/1password) reference** (`op://...`).
- **Output hides secrets.** A secret of 6 characters or more shows as `<redacted>`. That holds in Studio, and where a device quotes it. Only a console you open with `circuit access-console` shows the device's output as it is.

::: details Where Circuit takes the password from

Circuit takes the first of these:

| Order | Where                                                                  | Holds                                                                        |
| ----- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| 1     | `CIRCUIT_SECRETS_PASSWORD` in the environment, such as in CI           | The password, or a 1Password reference.                                      |
| 2     | `CIRCUIT_SECRETS_PASSWORD="op://vault/item/field"` in the secrets file | Only a [1Password](/integrations/1password) reference.                       |
| 3     | Circuit's memory                                                       | The password you typed, if Circuit [remembers](#remembering-for-a-while) it. |
| 4     | You                                                                    | Circuit asks when a command needs a secret.                                  |

The commands that can need a secret are `diff`, `apply`, `exec`, `bgp`, `access-console`, `sync`, and `circuit secrets`.

:::

## Edit secrets

`circuit secrets` alone opens every secret, decrypted, in a text editor in the terminal:

```
# Circuit's secrets, each value encrypted, so this file is safe to commit. Change them with: circuit secrets
EDGE_01_PASSWORD=s3cret-value
SNMP_COMMUNITY=op://Network/SNMP/password
```

Change, add, or delete lines. **Ctrl+S** saves, and **Esc** leaves. Only the values you changed are encrypted again, so git shows just those. Circuit never writes a decrypted value to disk.

If a value starts or ends with a space, put it in quotes: `NAME=" value "`.

The other `secrets` commands are in [the circuit command](/reference/cli#secrets).

## Remembering for a while

Circuit can remember the password you typed and the values it read from 1Password, so the next commands don't ask again. After a command, it asks how long: no, 10 minutes, 30 minutes, or 24 hours.

They stay in memory, never in a file, until the time is up, the computer restarts, or you run `circuit secrets forget`.

::: warning While Circuit remembers
Any program that runs as you on this computer can get those secrets, and 1Password doesn't ask you. Locking 1Password doesn't make Circuit forget them.
:::

Scripts never ask for a password. They use secrets Circuit already remembers.

## Changing the password

Change it when someone who knows it leaves, or when it may have leaked.

1. Run `circuit secrets password`. It asks for the old password, then the new one.
2. Commit `.circuit/secrets`.
3. Give the new password to your team. If it is in 1Password, put the new one in the same item.

The old password still opens the secrets file in older commits. If someone may misuse it, change the passwords on the devices too.

### If a device's password leaked

Set a new one, then send it:

```sh
circuit secrets set EDGE_01_PASSWORD
circuit apply edge-01 --secrets
```

Do this also if a password in plain text reached a pushed commit. Deleting the commit doesn't help.

## Lab and staging

Write a lab or staging setup as its own network, with its own secrets file and password:

```ts
// circuit.ts
export const as64500 = circuit({ asn: 64500, sites: { "fra-1": { description: "Frankfurt" } } }); // .circuit/secrets
export const lab = circuit({ sites: { lab: { description: "Lab rack" } }, secrets: { file: ".circuit/lab-secrets" } });
```

`circuit secrets` works on `.circuit/secrets`. For another file, add `--file`, such as `circuit secrets set EDGE_01_PASSWORD --file .circuit/lab-secrets`.

## The commit check

In a git project, Circuit adds a git hook. It stops a commit, from any git program, in these cases:

| The commit has                          | To fix it                                                                 |
| --------------------------------------- | ------------------------------------------------------------------------- |
| A secret in plain text                  | Run `circuit secrets encrypt`, then stage the file again.                 |
| A secrets file with its own password    | Delete the line. Only `CIRCUIT_SECRETS_PASSWORD="op://..."` can be there. |
| A project that fails `circuit validate` | Fix the errors it lists.                                                  |

It also checks every other Circuit project in the same repository, such as `customers/aluxis/`, each with its own Circuit version.

The hook can't catch everything:

- `git commit --no-verify` skips it.
- Edits on the GitHub website skip it.
- On a fresh clone, it works only after Circuit has run there once.
- If the repository already sends its hooks elsewhere (`core.hooksPath`), such as to husky, Circuit leaves that alone and its hook doesn't run.

Circuit also refuses a value in plain text when it runs.

## Other ways

- **An environment variable:** `EDGE_01_PASSWORD=... circuit apply edge-01`. It wins over the file.
- **A file:** `secretFile("keys/wg-edge-01.key")` reads a file in the project, such as a private key. Keep that file out of git.

## In Studio

Studio's **Secrets** page lists what `circuit secrets list` lists, and shows the values only when you ask.

1. Open **Secrets**.
2. Type the file's password.
3. Press **Show values**, and **Hide** when you're done.

<img class="screenshot light" src="/screenshots/studio-secrets-light.png" alt="Studio's Secrets page: each secret's name and how it is stored, and the field for the password.">
<img class="screenshot dark" src="/screenshots/studio-secrets-dark.png" alt="Studio's Secrets page: each secret's name and how it is stored, and the field for the password.">

Your browser decrypts the values, so the password never goes to the server. After a reload, you type it again. Studio only reads: to change a value, use `circuit secrets`.
