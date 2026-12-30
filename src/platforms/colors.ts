export type Color = `#${string}`;

export class Colors {
    static readonly INK: Color = "#11141b";
    static readonly WHITE: Color = "#ffffff";

    private static readonly HEX = 16;
    private static readonly CHANNEL_MAX = 255;
    private static readonly GLARE = 0.05;
    private static readonly LINEAR_MAX = 0.04045;
    private static readonly LINEAR_DIVISOR = 12.92;
    private static readonly CURVE_OFFSET = 0.055;
    private static readonly CURVE_EXPONENT = 2.4;
    private static readonly RED_SHARE = 0.2126;
    private static readonly GREEN_SHARE = 0.7152;
    private static readonly BLUE_SHARE = 0.0722;

    private static channels(color: Color): number[] {
        return color.match(/[\da-f]{2}/gi)!.map((channel) => Number.parseInt(channel, Colors.HEX));
    }

    static contrast(one: Color, other: Color): number {
        const [light, dark] = [Colors.luminance(one), Colors.luminance(other)].toSorted((a, b) => b - a) as [number, number];
        return (light + Colors.GLARE) / (dark + Colors.GLARE);
    }

    private static luminance(color: Color): number {
        const [red, green, blue] = Colors.channels(color).map((channel) => {
            const share = channel / Colors.CHANNEL_MAX;
            if (share <= Colors.LINEAR_MAX) return share / Colors.LINEAR_DIVISOR;
            return ((share + Colors.CURVE_OFFSET) / (1 + Colors.CURVE_OFFSET)) ** Colors.CURVE_EXPONENT;
        }) as [number, number, number];
        return Colors.RED_SHARE * red + Colors.GREEN_SHARE * green + Colors.BLUE_SHARE * blue;
    }

    static textOn(background: Color): Color {
        const [dark, light] = [Colors.contrast(Colors.INK, background), Colors.contrast(Colors.WHITE, background)];
        return dark > light ? Colors.INK : Colors.WHITE;
    }

    static mix(color: Color, other: Color, share: number): Color {
        const added = Colors.channels(other);
        const mixed = Colors.channels(color).map((channel, index) => Math.round(channel + (added[index]! - channel) * share));
        return `#${mixed.map((channel) => channel.toString(Colors.HEX).padStart(2, "0")).join("")}`;
    }
}
