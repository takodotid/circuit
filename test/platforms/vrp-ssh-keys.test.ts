import { expect, test } from "bun:test";
import type { SshPublicKey } from "../../src/config/system";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Fixtures } from "../fixtures";

const platform = Platforms.get("vrp");
const options = { secrets: false, rollback: 10 };
const switchDevice = Fixtures.device("platforms--example-core-switch");

const blob = `AAAAB3NzaC1yc2EAAAADAQABAAACAQ${"Dexamplekeyforatest0123456789".repeat(24)}w==`;
const rsa: SshPublicKey = `ssh-rsa ${blob} alice@laptop`;

const withKeys = (ssh_keys: SshPublicKey[]): Device => {
    const users = switchDevice.system?.users ?? {};
    const [name] = Object.keys(users);
    if (!name) throw new Error("the example switch has no user");
    return { ...switchDevice, system: { ...switchDevice.system, users: { ...users, [name]: { ...users[name]!, ssh_keys } } } };
};

test("VRP writes the key as the switch prints it, and its user can log in with the key or the password", () => {
    const rendered = platform.render(withKeys([rsa]));
    const name = Object.keys(switchDevice.system?.users ?? {})[0];
    const text = `ssh-rsa ${blob}`;

    expect(rendered).toContain(`rsa peer-public-key ${name} encoding-type openssh\n public-key-code begin\n  ${text.slice(0, 80)}\n`);
    expect(rendered).toContain(
        `  ${text.slice(Math.floor((text.length - 1) / 80) * 80)} rsa-key\n public-key-code end\n peer-public-key end`
    );
    expect(rendered).not.toContain("alice@laptop");
    expect(rendered).toContain(`ssh user ${name} authentication-type all\nssh user ${name} assign rsa-key ${name}\n`);
});

test("VRP sends a new key first, in lines of a permitted length, and removes a key from its user before it removes the key", () => {
    const without = platform.render(withKeys([]));
    const keyed = platform.render(withKeys([rsa]));
    const name = Object.keys(switchDevice.system?.users ?? {})[0];

    const adding = platform.plan(keyed, without, options);
    const [first] = adding.steps;
    expect(first?.title).toBe(`SSH key ${name}`);
    expect(first?.send[0]).toBe(`rsa peer-public-key ${name} encoding-type openssh`);
    expect(first?.send.slice(2, -2).join("")).toBe(`ssh-rsa ${blob}`);
    expect(Math.max(...(first?.send ?? []).map((line) => line.length))).toBeLessThanOrEqual(200);
    expect(adding.steps.flatMap((step) => step.send)).toContain(`ssh user ${name} assign rsa-key ${name}`);

    const removing = platform.plan(without, keyed, options);
    const sent = removing.steps.flatMap((step) => step.send);
    expect(sent.indexOf(`undo ssh user ${name} assign rsa-key`)).toBeLessThan(sent.indexOf(`undo rsa peer-public-key ${name}`));

    expect(platform.plan(keyed, keyed, options).steps).toEqual([]);
});

test("VRP rejects, by name, a key that the platform cannot accept", () => {
    const name = Object.keys(switchDevice.system?.users ?? {})[0];
    const ed25519: SshPublicKey = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGFuIGV4YW1wbGUga2V5LCBuZXZlciBhIHJlYWwgb25l alice@laptop";

    expect(platform.unsupported(withKeys([ed25519]))).toContain(
        `system.users.${name}.ssh_keys[0]: The switch accepts only RSA keys. Write an RSA key.`
    );
    expect(platform.unsupported(withKeys([rsa, rsa]))).toContain(
        `system.users.${name}.ssh_keys: A user on the switch has only one key. Remove the others.`
    );
    expect(platform.unsupported(withKeys([rsa])).filter((line) => line.includes("ssh_keys"))).toEqual([]);
});

test("VRP rejects a key for a user with a name of more than 30 characters", () => {
    const long = "operator-of-the-exchange-in-the-second-site";
    const [user] = Object.values(switchDevice.system?.users ?? {});
    const device: Device = { ...switchDevice, system: { ...switchDevice.system, users: { [long]: { ...user!, ssh_keys: [rsa] } } } };

    expect(platform.unsupported(device)).toContain(
        `system.users.${long}.ssh_keys: The key has the name of the user, and the maximum is 30 characters. Write a shorter name for the user.`
    );
});

test("a changed SSH key is a problem, and the plan has no steps, because the switch shows a question before it replaces a key", () => {
    const other: SshPublicKey = `ssh-rsa ${blob.replace("example", "changed")} alice@laptop`;
    const name = Object.keys(switchDevice.system?.users ?? {})[0];

    expect(platform.plan(platform.render(withKeys([other])), platform.render(withKeys([rsa])), options)).toEqual({
        steps: [],
        problems: [
            `The SSH key ${name} changes, and the switch shows a question before it replaces a key. Remove the key and apply. Then add the new key and apply again.`,
        ],
    });
});
