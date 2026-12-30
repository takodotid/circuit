export class Bits {
    static readonly PLACES = [128, 64, 32, 16, 8, 4, 2, 1];

    static of(value: number): number[] {
        return Bits.PLACES.map((place) => (value & place ? 1 : 0));
    }

    static value(bits: number[]): number {
        return bits.reduce((sum, bit, index) => sum + bit * Bits.PLACES[index]!, 0);
    }

    static text(value: number): string {
        return Bits.of(value).join("");
    }

    static sum(value: number): string {
        const parts = Bits.PLACES.filter((place) => value & place);
        return parts.length ? parts.join(" + ") : "nothing";
    }
}
