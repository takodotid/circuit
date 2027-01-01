/** For the output of an unknown OS, thus it can also remove text that is not a secret. */
export class Redaction {
    static readonly SHOWN = "<redacted>";

    private static readonly BLOCK = /-----BEGIN ([^-\n]+)-----[\s\S]*?-----END \1-----/g;
    private static readonly SECRET_WORD =
        /(?:[\w-]*(?:password|passwd|passphrase|secret|community|credential|token)[\w-]*|(?:irreversible-)?cipher|(?:[\w-]*[-_])?(?:key|psk|md5|sha\d*|priv)(?:[-_](?:string|data|value|secret))?)(?![\w-])/i;
    private static readonly URL_LOGIN = /(:\/\/[^\s:/@]+:)[^\s@]+(?=@)/g;
    private static readonly HASH =
        /\$\w{1,8}\$[^\s"']+|\b[0-9a-f]{16,}\b|(?<![\w+/])(?=[\w+/]*\d)(?=[\w+/]*[A-Z])(?=[\w+/]*[a-z])[\w+/]{24,}={0,2}/gi;
    private static readonly VALUE = /[^\s"'=:<>,;{}()[\]]+/g;
    private static readonly SYNTAX =
        /^(?:\d|ro|rw|md5|sha\d*|sha\d?-\d+|aes|aes-?\d+|aes-\d+-\w+|des|3des|rsa|dsa|ecdsa|ed25519|ssh-\w+|cipher|encrypted|plain|text|plain-text|type|hex|ascii|view|group|role|level|user|chain|string|generate|modulus|size|length|bits|min|max|read|write|read-only|read-write|public-key|true|false|enabled?|disabled?)$/i;

    static of(text: string, known: readonly string[]): string {
        const plain = text.replace(Redaction.BLOCK, Redaction.SHOWN);
        const without = known.filter(Boolean).reduce((rest, secret) => rest.replaceAll(secret, Redaction.SHOWN), plain);
        return without.split("\n").map(Redaction.line).join("\n");
    }

    private static line(this: void, line: string): string {
        const visible = line.replace(Redaction.URL_LOGIN, `$1${Redaction.SHOWN}`).replace(Redaction.HASH, Redaction.SHOWN);
        const word = Redaction.SECRET_WORD.exec(visible);
        if (!word) return visible;

        const end = word.index + word[0].length;
        return visible.slice(0, end) + Redaction.values(visible.slice(end));
    }

    private static values(text: string): string {
        return text
            .split(Redaction.SHOWN)
            .map((part) => part.replace(Redaction.VALUE, (value) => (Redaction.isSyntax(value) ? value : Redaction.SHOWN)))
            .join(Redaction.SHOWN);
    }

    private static isSyntax(value: string): boolean {
        return Redaction.SYNTAX.test(value) || Redaction.SECRET_WORD.exec(value)?.[0] === value;
    }
}
