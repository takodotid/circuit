import type { Device, User } from "../../model";

type CommandLevel = { level: number; view: "global" | "shell" | "system"; command: string };

export class VrpUsers {
    static readonly LEVEL = { admin: 3, operator: 2, "read-only": 1 } as const satisfies Record<User["role"], number>;

    private static readonly MAX_KEY_NAME_LENGTH = 30;

    /** The levels that decision 313 gives to these commands. */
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

    static commandLevels(device: Device): string[] {
        const roles = Object.values(device.system?.users ?? {}).map((user) => user?.role);
        if (device.system?.aaa) roles.push(device.system.aaa.remote_role);
        if (!roles.some((role) => role === "read-only" || role === "operator")) return [];

        return VrpUsers.COMMANDS.map(({ level, view, command }) => `command-privilege level ${level} view ${view} ${command}`);
    }

    static unsupported(device: Device): string[] {
        const found: string[] = [];

        for (const [name, user] of Object.entries(device.system?.users ?? {})) {
            const keys = user?.ssh_keys ?? [];
            if (keys.length > 1) found.push(`system.users.${name}.ssh_keys: A user on the switch has only one key. Remove the others.`);
            keys.forEach((key, index) => {
                if (!key.startsWith("ssh-rsa "))
                    found.push(`system.users.${name}.ssh_keys[${index}]: The switch accepts only RSA keys. Write an RSA key.`);
            });
            if (keys.length && name.length > VrpUsers.MAX_KEY_NAME_LENGTH)
                found.push(
                    `system.users.${name}.ssh_keys: The key has the name of the user, and the maximum is ${VrpUsers.MAX_KEY_NAME_LENGTH} characters. Write a shorter name for the user.`
                );
        }

        return found;
    }

    static head(line: string): string | undefined {
        const set = VrpUsers.LINE.exec(line);
        return set ? `command-privilege ${set[1]}` : undefined;
    }

    static undo(line: string): string | undefined {
        const set = VrpUsers.LINE.exec(line);
        return set ? `undo command-privilege ${set[1]}` : undefined;
    }
}
