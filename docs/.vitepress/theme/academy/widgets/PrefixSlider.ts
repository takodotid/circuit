export class Ipv4 {
    static parse(text: string): { value: number } | { error: string } {
        const trimmed = text.trim();
        if (!trimmed) return { error: "Type an address first, such as 192.168.1.37." };

        const parts = trimmed.split(".");
        if (parts.length !== 4) {
            return {
                error: `An address is four numbers with a dot between each, such as 192.168.1.37. This one has ${parts.length} ${parts.length === 1 ? "part" : "parts"}.`,
            };
        }

        let value = 0;
        for (const part of parts) {
            if (!/^\d{1,3}$/.test(part)) {
                return {
                    error:
                        part === ""
                            ? "One of the four parts is empty. Put a number between each pair of dots."
                            : `"${part}" is not a number from 0 to 255. Use only digits and dots.`,
                };
            }

            const number = Number(part);
            if (number > 255) {
                return { error: `${number} is too big. Each part is eight bits, and eight bits go up to 255.` };
            }

            value = value * 256 + number;
        }

        return { value };
    }

    static parts(value: number): number[] {
        return [24, 16, 8, 0].map((shift) => Math.floor(value / 2 ** shift) % 256);
    }

    static format(value: number): string {
        return Ipv4.parts(value).join(".");
    }

    static bits(value: number): number[] {
        return Array.from({ length: 32 }, (_, index) => Math.floor(value / 2 ** (31 - index)) % 2);
    }

    static blockSize(prefix: number): number {
        return 2 ** (32 - prefix);
    }

    static mask(prefix: number): number {
        return 2 ** 32 - Ipv4.blockSize(prefix);
    }

    static network(value: number, prefix: number): number {
        const size = Ipv4.blockSize(prefix);
        return Math.floor(value / size) * size;
    }

    static broadcast(value: number, prefix: number): number {
        return Ipv4.network(value, prefix) + Ipv4.blockSize(prefix) - 1;
    }

    static countText(count: number): string {
        return String(count).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    }

    static readonly PRIVATE_RANGES = [
        { network: 10 * 2 ** 24, prefix: 8, text: "10.0.0.0/8" },
        { network: (172 * 256 + 16) * 2 ** 16, prefix: 12, text: "172.16.0.0/12" },
        { network: (192 * 256 + 168) * 2 ** 16, prefix: 16, text: "192.168.0.0/16" },
    ];

    static privateRange(value: number) {
        return Ipv4.PRIVATE_RANGES.find((range) => Ipv4.network(value, range.prefix) === range.network);
    }
}
