export type Percentile = {
    order: number[];
    discarded: number;
    billedIndex: number;
    billed: number;
};

export class Percentile95 {
    static readonly EVENING: readonly number[] = [
        148, 152, 160, 171, 180, 192, 205, 214, 221, 230, 236, 242, 247, 251, 258, 262, 255, 249, 240, 233, 226, 219, 212, 204, 198, 190,
        183, 175, 170, 166, 161, 157, 153, 150, 146, 143, 140, 138, 135, 132,
    ];

    static readonly BURST_START = 30;
    static readonly BURST_RATE = 600;

    static withBurst(
        samples: readonly number[],
        length: number,
        start = Percentile95.BURST_START,
        rate = Percentile95.BURST_RATE
    ): number[] {
        return samples.map((sample, index) => (index >= start && index < start + length ? rate : sample));
    }

    static of(samples: readonly number[]): Percentile {
        if (samples.length === 0) throw new Error("No samples to bill.");

        const order = samples.map((_, index) => index).sort((a, b) => samples[b]! - samples[a]! || a - b);
        const discarded = Math.floor(samples.length * 0.05);
        const billedIndex = order[discarded]!;

        return { order, discarded, billedIndex, billed: samples[billedIndex]! };
    }

    static bill(billed: number, commit: number) {
        return { paidFor: Math.max(billed, commit), burst: Math.max(0, billed - commit), unused: Math.max(0, commit - billed) };
    }
}
