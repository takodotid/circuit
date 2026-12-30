import { SecretsFile } from "../core/secrets-file";
import { Remember } from "./remember";
import { Ui } from "./ui";

export class SecretsPassword {
    private static readonly MINIMUM_CHARACTERS = 12;

    private static readonly TRIES = 3;

    static async unlock(file: SecretsFile | undefined): Promise<void> {
        if (!file || file.unlocked() || file.tryUnlock()) return;
        if (!Ui.interactive)
            Ui.fail(
                `${file.name} is encrypted, and its password is necessary. Set the variable ${SecretsFile.PASSWORD}. Or keep the password in 1Password, and write \`${SecretsFile.PASSWORD}="op://vault/item/field"\` in ${file.name}.`
            );

        for (let tries = SecretsPassword.TRIES; tries > 0; tries--) {
            const typed = await Ui.secret(`Type the password of ${file.name}.`);
            try {
                file.unlock(typed);
                Remember.typedPassword(file, typed);
                return;
            } catch (error) {
                Ui.warn((error as Error).message);
            }
        }
        Ui.fail(`Circuit cannot open ${file.name} without its password.`);
    }

    static async choose(file: SecretsFile, what = `a password for ${file.name}`): Promise<string> {
        if (!Ui.interactive)
            Ui.fail(
                `${file.name} does not have a password. Run this command in a terminal to set one, or set the variable ${SecretsFile.PASSWORD}.`
            );

        const typed = await Ui.secret(`Type ${what}. If you type no password, Circuit generates one.`, { empty: true });
        if (!typed) {
            const generated = SecretsFile.generatePassword();
            Ui.note(
                `${generated}\n\nSave this password in your password manager immediately. Circuit does not keep it, and you cannot read ${file.name} without it.\nIf you save it in 1Password, Circuit can read it there. Run \`circuit secrets password --1password op://vault/item/field\`.`,
                "New password"
            );
            return generated;
        }

        if (typed.length < SecretsPassword.MINIMUM_CHARACTERS)
            Ui.fail(
                `Circuit did not change the password. Use a minimum of ${SecretsPassword.MINIMUM_CHARACTERS} characters, or type no password to let Circuit generate one.`
            );
        if ((await Ui.secret("Type the password again.")) !== typed)
            Ui.fail("Circuit did not change the password, because the two passwords are different.");
        return typed;
    }

    static async ready(file: SecretsFile): Promise<void> {
        if (file.unlocked() || file.tryUnlock()) return;
        if (file.hasEncrypted()) return SecretsPassword.unlock(file);
        file.unlock(await SecretsPassword.choose(file));
    }
}
