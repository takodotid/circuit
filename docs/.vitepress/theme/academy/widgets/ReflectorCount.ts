export class IbgpSessions {
    static fullMesh(routers: number): number {
        return (routers * (routers - 1)) / 2;
    }

    static withReflectors(routers: number, reflectors: number): number {
        const clients = routers - reflectors;
        return clients * reflectors + IbgpSessions.fullMesh(reflectors);
    }

    static pairs(routers: number, reflectors: number): [number, number][] {
        const pairs: [number, number][] = [];

        for (let a = 1; a <= routers; a++) {
            for (let b = a + 1; b <= routers; b++) {
                const bothClients = a > reflectors && b > reflectors;
                if (reflectors > 0 && bothClients) continue;
                pairs.push([a, b]);
            }
        }

        return pairs;
    }
}
