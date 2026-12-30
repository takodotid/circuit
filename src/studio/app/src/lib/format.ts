export class Format {
    static isObject(value: unknown): value is Record<string, unknown> {
        return typeof value === "object" && value !== null && !Array.isArray(value);
    }

    static isSecret(value: unknown): value is { secret: string } | { secret_file: string } {
        return (
            Format.isObject(value) &&
            Object.keys(value).length === 1 &&
            (typeof value.secret === "string" || typeof value.secret_file === "string")
        );
    }

    static compact(value: unknown): string {
        if (value === undefined || value === null) return "";
        if (Format.isSecret(value)) return "secret" in value ? `secret("${value.secret}")` : `secretFile("${value.secret_file}")`;
        if (Array.isArray(value)) return value.map(Format.compact).join(value.every((item) => !Format.isObject(item)) ? ", " : " / ");

        if (Format.isObject(value) && !Object.keys(value).length) return "on";
        if (Format.isObject(value)) {
            return Object.entries(value)
                .map(([key, inner]) => {
                    if (inner === true) return key;
                    const text = Format.compact(inner);
                    return text ? `${key} ${text}` : "";
                })
                .filter(Boolean)
                .join(", ");
        }

        if (typeof value === "string" || typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
            return String(value);
        }
        return JSON.stringify(value) ?? "";
    }

    static count(count: number, one: string, many = `${one}s`): string {
        return `${count} ${count === 1 ? one : many}`;
    }
}
