---
description: Keep the password for your secrets in 1Password, or keep the secrets there. Circuit reads op:// references automatically.
---

# 1Password

Circuit reads from 1Password. It does not create or change items there.

A value in a secrets file can be a 1Password reference, `op://vault/item/field`. Circuit reads the reference with `op`, the [1Password CLI](https://developer.1password.com/docs/cli/). You do not need `op run`.

Before you start, install `op` and sign in. If the unlock prompt of 1Password occurs too frequently, Circuit can [keep the values in memory for some time](/guide/secrets#remembering-for-a-while).

There are two methods to use 1Password. You can use one method, or the two methods together:

|                | A. The password in 1Password (recommended)                       | B. The values in 1Password                      |
| -------------- | ---------------------------------------------------------------- | ----------------------------------------------- |
| In git         | `.circuit/secrets`, with all values encrypted                    | `.circuit/secrets`, with `op://` references     |
| In 1Password   | The one password that opens the file                             | Each password                                   |
| When to use it | You want the secrets in git, with one password for the full team | The passwords are in 1Password before you start |

## A. The password in 1Password

1. Put the password into a 1Password field. Circuit cannot do this step for you.
2. Give Circuit the reference of that field:

    ```sh
    circuit secrets password --1password "op://Network/Circuit/password"
    ```

    Circuit checks that the password opens the file. Then it writes the reference in the file:

    ```sh
    # .circuit/secrets
    CIRCUIT_SECRETS_PASSWORD="op://Network/Circuit/password"
    EDGE_01_PASSWORD="encrypted:AQx…"
    ```

3. Commit `.circuit/secrets`.

Write only a reference there. The commit hook stops a commit that contains a password without encryption. `circuit secrets list` shows the source of the password.

**For a teammate.** The teammate signs in to `op`, and needs access to that vault. You do not send the password to the teammate, and Circuit does not show them a prompt for it.

**To change the password.** Refer to [Changing the password](/guide/secrets#changing-the-password).

**To stop the use of 1Password.** Run `circuit secrets password --forget-1password`. After that, Circuit shows its prompt for the password again.

## B. The values in 1Password

A value in the secrets file points to a 1Password field:

```sh
circuit secrets set SNMP_COMMUNITY op://Network/SNMP/password
```

```sh
# .circuit/secrets
SNMP_COMMUNITY="op://Network/SNMP/password"
```

Circuit does not encrypt the reference, because the reference is not a secret. It only shows the location of a secret. `circuit secrets list` shows the location of each value, but not the value.

## In CI

1. Install `op` in the workflow.
2. Make a [1Password service account](https://www.1password.dev/service-accounts/use-with-1password-cli/) that can read the vault.
3. Give the token of the account to the step as `OP_SERVICE_ACCOUNT_TOKEN`.

For the other steps of the workflow, refer to [Run in CI](/guide/ci#read-and-change-devices).
