// Users on VRP: each role's level, and the SSH keys a user takes. Command levels for the whole switch make levels 1 and 2 match decision 300 (decision 313).

import type { Device, User } from "../../model";

/** One command's level for the whole switch: `command-privilege level <level> view <view> <command>`. */
type CommandLevel = { level: number; view: "global" | "shell" | "system"; command: string };

export class VrpUsers {
    /** The level of a role's users, and of the users a login server accepts. */
    static readonly LEVEL = { admin: 3, operator: 2, "read-only": 1 } as const satisfies Record<User["role"], number>;

    /** The longest name a key takes. A user's key is named after the user. */
    private static readonly KEY_NAME = 30;

    /**
     * The levels Circuit gives the commands whose own level doesn't match decision 300 (TRAPS.md), in the order the switch prints them. The switch keeps the configuration, saved or not, its commits, and the logs above level 1, and Huawei's reference keeps `reboot` above level 2. It opens Telnet, SSH, and a user's own password to level 1, and the system view's SSH client to level 2.
     */
    private static readonly COMMANDS: readonly CommandLevel[] = [
        { level: 1, view: "global", command: "display configuration commit list" },
        { level: 1, view: "global", command: "display current-configuration" },
        { level: 1, view: "global", command: "display logbuffer" },
        { level: 1, view: "global", command: "display saved-configuration" },
        { level: 1, view: "global", command: "display trapbuffer" },
        { level: 3, view: "shell", command: "local-user change-password" },
        { level: 2, view: "shell", command: "reboot" },
        { level: 3, view: "shell", command: "stelnet" },
        { level: 3, view: "system", command: "stelnet" },
        { level: 3, view: "shell", command: "telnet" },
    ];

    private static readonly LINE = /^command-privilege level \d+ (view \S+ .+)$/;

    /** The command levels, once a user or `aaa.remote_role` is `read-only` or `operator`. With admins alone, every command keeps the switch's own level. */
    static commandLevels(device: Device): string[] {
        const roles = Object.values(device.system?.users ?? {}).map((user) => user?.role);
        if (device.system?.aaa) roles.push(device.system.aaa.remote_role);
        if (!roles.some((role) => role === "read-only" || role === "operator")) return [];

        return VrpUsers.COMMANDS.map(({ level, view, command }) => `command-privilege level ${level} view ${view} ${command}`);
    }

    /** One key per user, as `ssh user ... assign` takes one. RSA only: V200R005 has no ed25519, and ECDSA is not tested. */
    static unsupported(device: Device): string[] {
        const found: string[] = [];

        for (const [name, user] of Object.entries(device.system?.users ?? {})) {
            const keys = user?.ssh_keys ?? [];
            if (keys.length > 1) found.push(`system.users.${name}.ssh_keys, more than one: a user takes one key`);
            keys.forEach((key, index) => {
                if (!key.startsWith("ssh-rsa "))
                    found.push(`system.users.${name}.ssh_keys[${index}], not RSA: the platform takes RSA keys only`);
            });
            if (keys.length && name.length > VrpUsers.KEY_NAME)
                found.push(`system.users.${name}.ssh_keys, a key named after a user over ${VrpUsers.KEY_NAME} characters`);
        }

        return found;
    }

    /** A command's level is known by its view and command, so a new level is sent over the old one, which it replaces. */
    static head(line: string): string | undefined {
        const set = VrpUsers.LINE.exec(line);
        return set ? `command-privilege ${set[1]}` : undefined;
    }

    /** Undone without its level, which gives the command back the switch's own. */
    static undo(line: string): string | undefined {
        const set = VrpUsers.LINE.exec(line);
        return set ? `undo command-privilege ${set[1]}` : undefined;
    }
}
