import { OnePassword } from "../core/one-password";
import { SecretsFile } from "../core/secrets-file";
import type { SecretKind } from "../core/secrets-file";
import { Secrets } from "../core/secrets";
import { ProjectError, Project } from "../project";
import { isAbsolute, normalize, relative, resolve, sep } from "node:path";
import { ProjectCommands } from "./project-commands";
import { Setup } from "./setup";
import { SecretsPassword } from "./secrets-password";
import { TextEditor } from "./text-editor";
import { Ui } from "./ui";

export class SecretCommands {
    private static readonly NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

    private constructor(
        readonly root: string,
        private readonly file: SecretsFile,
        private readonly needed: readonly string[]
    ) {}

    static async open(file: string | undefined): Promise<SecretCommands> {
        const root = ProjectCommands.findOrFail();
        Setup.prepare(root);
        Secrets.useRoot(root);

        const name = file === undefined ? SecretsFile.DEFAULT : SecretCommands.inProject(root, file);
        const needed = new Set<string>();
        try {
            const read = await Ui.step("Read the project", () => Project.read(root));
            const files = [...new Set(read.networks.map((network) => Project.secretsFile(network)))].map(SecretCommands.normal);
            const using = read.networks.filter(
                (network) => SecretCommands.normal(Project.secretsFile(network)) === SecretCommands.normal(name)
            );

            if (!using.length && files.length) {
                if (file === undefined) Ui.fail(`This project keeps its secrets in ${files.join(", ")}. Add \`--file ${files[0]}\`.`);
                Ui.warn(`No network uses ${name}. The secrets files of the project are: ${files.join(", ")}`);
            }
            for (const network of using)
                for (const reference of Secrets.referencesIn([network.devices, network.settings.integrations])) needed.add(reference);
        } catch (error) {
            if (!(error instanceof ProjectError)) throw error;
            Ui.warn("The project has errors. Thus Circuit cannot find the secrets that the config uses. Run `circuit validate`.");
        }

        Secrets.useFile(name);
        return new SecretCommands(root, Secrets.file(), [...needed].filter((each) => !each.startsWith("file:")).sort());
    }

    private static normal(path: string): string {
        return normalize(path).split(sep).join("/");
    }

    private static inProject(root: string, file: string): string {
        const path = relative(root, resolve(file));
        if (!path || path.startsWith("..") || isAbsolute(path)) Ui.fail(`${file} is not in the folder of the project, ${root}.`);
        return SecretCommands.normal(path);
    }

    private static checkName(name: string): string {
        if (!SecretCommands.NAME.test(name) || name === SecretsFile.PASSWORD)
            Ui.fail(
                `${name} cannot be the name of a secret. Use only letters, digits, and \`_\`, such as \`EDGE_01_PASSWORD\`. Do not start with a digit.`
            );
        return name;
    }

    private static describe(kind: SecretKind | "missing", value = ""): string {
        if (kind === "encrypted") return Ui.green("encrypted");
        if (kind === "1password") return `${Ui.green("1Password")}  ${Ui.dim(value)}`;
        if (kind === "empty") return Ui.yellow("empty");
        if (kind === "missing") return Ui.red("missing");
        return Ui.red("NOT ENCRYPTED");
    }

    private rows(): { name: string; kind: SecretKind | "missing"; value: string }[] {
        const values = this.file.values();
        const names = [...new Set([...this.file.names(), ...this.needed])].sort();
        return names.map((name) => {
            const value = values[name];
            return value === undefined ? { name, kind: "missing", value: "" } : { name, kind: SecretsFile.kindOf(value), value };
        });
    }

    list(): void {
        const rows = this.rows();

        if (!rows.length)
            console.log(`The project has no secrets. To add one, run \`${SecretsFile.command(this.file.name, "set NAME")}\`.`);
        else
            console.log(
                Ui.table(
                    [{ title: "Name" }, { title: "Storage" }],
                    rows.map((row) => [
                        row.name,
                        process.env[row.name] ? Ui.dim("from the environment") : SecretCommands.describe(row.kind, row.value),
                    ])
                )
            );

        const location = this.file.passwordLocation();
        if (location) console.log(`\n${Ui.dim(`The password comes from ${location}`)}`);
    }

    async get(name: string | undefined): Promise<void> {
        const chosen = name ?? Ui.fail("Give the name of the secret, such as `circuit secrets get EDGE_01_PASSWORD`.");
        if (!(chosen in this.file.values()) || chosen === SecretsFile.PASSWORD) Ui.fail(`${chosen} is not in ${this.file.name}.`);

        if (SecretsFile.isEncrypted(this.file.values()[chosen]!)) await SecretsPassword.unlock(this.file);
        try {
            process.stdout.write(`${this.file.reveal(chosen)}\n`);
        } catch (error) {
            Ui.fail((error as Error).message);
        }
    }

    async set(name: string | undefined, value: string | undefined): Promise<void> {
        const chosen = SecretCommands.checkName(
            name ??
                (Ui.interactive
                    ? await Ui.text("Type the name of the secret.", { placeholder: "EDGE_01_PASSWORD" })
                    : Ui.fail("Give the name of the secret."))
        );
        const given =
            value ??
            (Ui.interactive
                ? await Ui.secret(`Type the value of ${chosen}, or its 1Password reference (op://vault/item/field).`)
                : Ui.fail("Give the value of the secret."));

        try {
            if (!given.startsWith("op://")) await SecretsPassword.ready(this.file);
            this.file.set(chosen, given);
        } catch (error) {
            Ui.fail((error as Error).message);
        }

        Ui.done(given.startsWith("op://") ? `Circuit reads ${chosen} from 1Password.` : `Circuit wrote ${chosen} in ${this.file.name}.`);
    }

    async delete(name: string | undefined, confirmed: boolean): Promise<void> {
        const chosen = name ?? Ui.fail("Give the name of the secret to delete.");
        if (!(chosen in this.file.values()) || chosen === SecretsFile.PASSWORD) Ui.fail(`${chosen} is not in ${this.file.name}.`);

        if (!confirmed) {
            if (!Ui.interactive) Ui.fail("Circuit did not delete the secret. Without a terminal, add `--confirm`.");
            if (!(await Ui.confirm(`Delete ${chosen} from ${this.file.name}?`))) return;
        }

        this.file.remove(chosen);
        Ui.done(`Circuit deleted ${chosen}.`);
    }

    async encrypt(): Promise<void> {
        if (!this.file.plaintext().length) {
            Ui.done("All values in the file are encrypted.");
            return;
        }

        try {
            await SecretsPassword.ready(this.file);
            Ui.done(`Circuit encrypted ${this.file.encryptAll().join(", ")}.`);
        } catch (error) {
            Ui.fail((error as Error).message);
        }
    }

    async password(flags: { onePassword?: string; forgetOnePassword?: boolean; confirm?: boolean }): Promise<void> {
        if (flags.forgetOnePassword) {
            this.file.setPasswordReference(undefined);
            Ui.done(`Circuit does not read the password of ${this.file.name} from 1Password. It shows a prompt for the password.`);
            return;
        }

        if (flags.onePassword !== undefined) {
            const reference = flags.onePassword;
            if (!reference.startsWith("op://")) Ui.fail("Give a 1Password reference, such as `op://vault/item/field`.");

            try {
                const password = OnePassword.read(reference, "The password");
                if (this.file.hasEncrypted()) this.file.unlock(password, reference);
                this.file.setPasswordReference(reference);
            } catch (error) {
                Ui.fail((error as Error).message);
            }
            Ui.done(`Circuit reads the password of ${this.file.name} from ${reference}. Commit ${this.file.name}.`);
            return;
        }

        if (!this.file.hasEncrypted()) {
            await SecretsPassword.ready(this.file);
            Ui.done(`${this.file.name} has a password. To add a secret, run \`${SecretsFile.command(this.file.name, "set NAME")}\`.`);
            return;
        }

        if (!flags.confirm) {
            if (!Ui.interactive) Ui.fail("Circuit did not change the password. Without a terminal, add `--confirm`.");
            Ui.note(
                "After the change, the previous password does not open the file. If the password is not in 1Password, give the new password to your team.\nThis command does not change the password of a device. To change that password, use `circuit secrets set`, and then `circuit apply --secrets`.",
                "Change the password"
            );
            if (!(await Ui.confirm("Change the password?"))) return;
        }

        await SecretsPassword.unlock(this.file);
        const reference = this.file.values()[SecretsFile.PASSWORD];
        const next = Ui.interactive
            ? await SecretsPassword.choose(this.file, "the new password")
            : process.env.CIRCUIT_SECRETS_NEW_PASSWORD;
        if (!next) Ui.fail("Without a terminal, set the new password in the variable `CIRCUIT_SECRETS_NEW_PASSWORD`.");

        try {
            await Ui.step("Encrypt all values again", async () => this.file.changePassword(next));
        } catch (error) {
            Ui.fail((error as Error).message);
        }

        Ui.done(`Circuit changed the password. Commit ${this.file.name}.`);
        if (reference) Ui.warn(`1Password has the previous password at ${reference}. Put the new password there immediately.`);
    }

    async edit(): Promise<void> {
        if (!Ui.interactive)
            Ui.fail(`A terminal is necessary for the editor. Without one, use \`${SecretsFile.command(this.file.name, "set NAME")}\`.`);

        try {
            await SecretsPassword.ready(this.file);
        } catch (error) {
            Ui.fail((error as Error).message);
        }

        const missing = this.needed.filter((name) => !(name in this.file.values()));
        await TextEditor.open({
            title: `Secrets: ${this.file.name}`,
            text: this.file.editable(),
            ...(missing.length ? { note: `The config uses ${missing.join(", ")}. Add a line NAME=value for each.` } : {}),
            save: (edited) => {
                try {
                    return this.file.saveEditable(edited);
                } catch (error) {
                    return (error as Error).message;
                }
            },
        });

        Ui.done(`${this.file.name} has ${this.file.names().length} secret(s). Commit it.`);
    }
}
