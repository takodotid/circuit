export type Flight = {
    lane: "tcp" | "udp";
    kind: "piece" | "reply" | "hello";
    text: string;
    back: boolean;
    start: number;
    end: number;
    lost: boolean;
};

export type Race = {
    flights: Flight[];
    tcpArrived: number[];
    tcpGivenToProgram: number[];
    tcpDone: number;
    tcpResent: number;
    udpArrivals: { index: number; at: number }[];
    udpDone: number;
    lostPieces: number[];
    end: number;
};

export class Races {
    static readonly WORD = "NETWORKING";

    private static readonly MS_BETWEEN_PIECES = 10;
    private static readonly MS_BEFORE_RESEND = 110;

    private static readonly SEEDS_BEFORE_A_LOST_AND_A_LATE_PIECE = 5;

    /** Makes the same sequence of numbers each time for the same seed. */
    private static repeatableDraws(seed: number) {
        let state = seed >>> 0;
        return () => {
            state = (state + 0x6d2b79f5) >>> 0;
            let value = state;
            value = Math.imul(value ^ (value >>> 15), value | 1);
            value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
            return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
        };
    }

    static run(pattern: number, lossRate: number): Race {
        const { WORD, MS_BETWEEN_PIECES, MS_BEFORE_RESEND } = Races;

        const seed = pattern + Races.SEEDS_BEFORE_A_LOST_AND_A_LATE_PIECE;
        const lossDraw = Races.repeatableDraws(seed * 101);
        const tcpDraw = Races.repeatableDraws(seed * 211 + 7);
        const udpDraw = Races.repeatableDraws(seed * 307 + 13);
        const trip = (draw: () => number) => 34 + Math.round(draw() * 14);

        const lostOnFirstTry = WORD.split("").map(() => lossDraw() < lossRate);
        const flights: Flight[] = [];

        const udpArrivals: { index: number; at: number }[] = [];
        WORD.split("").forEach((letter, index) => {
            const start = index * MS_BETWEEN_PIECES;
            const time = trip(udpDraw);

            if (lostOnFirstTry[index]) {
                flights.push({ lane: "udp", kind: "piece", text: letter, back: false, start, end: start + time / 2, lost: true });
                return;
            }

            flights.push({ lane: "udp", kind: "piece", text: letter, back: false, start, end: start + time, lost: false });
            udpArrivals.push({ index, at: start + time });
        });
        udpArrivals.sort((a, b) => a.at - b.at);
        const udpDone = Math.max(...flights.filter((flight) => flight.lane === "udp").map((flight) => flight.end));

        const hello = trip(tcpDraw);
        const helloBack = trip(tcpDraw);
        const ready = hello + helloBack;
        flights.push({ lane: "tcp", kind: "hello", text: "hello?", back: false, start: 0, end: hello, lost: false });
        flights.push({ lane: "tcp", kind: "hello", text: "hello!", back: true, start: hello, end: ready, lost: false });
        flights.push({ lane: "tcp", kind: "hello", text: "OK", back: false, start: ready, end: ready + trip(tcpDraw), lost: false });

        const tcpArrived: number[] = [];
        let tcpResent = 0;

        WORD.split("").forEach((letter, index) => {
            let start = ready + MS_BETWEEN_PIECES * (index + 1);

            for (let attempt = 0; ; attempt++) {
                const time = trip(tcpDraw);
                const lost = attempt === 0 ? lostOnFirstTry[index]! : attempt < 5 && tcpDraw() < lossRate;

                if (lost) {
                    flights.push({ lane: "tcp", kind: "piece", text: letter, back: false, start, end: start + time / 2, lost: true });
                    start += MS_BEFORE_RESEND;
                    tcpResent += 1;
                    continue;
                }

                const arrived = start + time;
                flights.push({ lane: "tcp", kind: "piece", text: letter, back: false, start, end: arrived, lost: false });
                flights.push({
                    lane: "tcp",
                    kind: "reply",
                    text: "",
                    back: true,
                    start: arrived,
                    end: arrived + trip(tcpDraw),
                    lost: false,
                });
                tcpArrived.push(arrived);
                break;
            }
        });

        const tcpGivenToProgram: number[] = [];
        tcpArrived.forEach((arrived, index) => tcpGivenToProgram.push(Math.max(arrived, tcpGivenToProgram[index - 1] ?? 0)));
        const tcpDone = tcpGivenToProgram[tcpGivenToProgram.length - 1]!;

        const end = Math.max(...flights.map((flight) => flight.end)) + 20;
        const lostPieces = lostOnFirstTry.flatMap((lost, index) => (lost ? [index] : []));

        return { flights, tcpArrived, tcpGivenToProgram, tcpDone, tcpResent, udpArrivals, udpDone, lostPieces, end };
    }
}
