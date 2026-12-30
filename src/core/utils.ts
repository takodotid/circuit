import { readFileSync } from "node:fs";
import { join } from "node:path";

export class Utils {
    private static readonly MINUTES_PER_HOUR = 60;

    static root = process.cwd();

    static projectFile(path: string): string {
        return readFileSync(join(Utils.root, path), "utf8");
    }

    static otherTable(table: string | undefined): string | undefined {
        return table === "main" ? undefined : table;
    }

    static timeZoneOffset(zone: string): number {
        const name = new Intl.DateTimeFormat("en-US", {
            timeZone: zone,
            timeZoneName: "longOffset",
        })
            .formatToParts(new Date())
            .find((entry) => entry.type === "timeZoneName")!.value;
        const found = /GMT([+-])(\d{2}):(\d{2})/.exec(name);
        if (!found) return 0;

        const [, sign, hours, minutes] = found;
        const sizeInMinutes = Number(hours) * Utils.MINUTES_PER_HOUR + Number(minutes);
        return sign === "-" ? -sizeInMinutes : sizeInMinutes;
    }
}
