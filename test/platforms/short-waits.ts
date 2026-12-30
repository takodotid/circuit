/** Gives short waits to a class for the tests, and returns the function that restores its waits. */
export function shortWaits(owner: object, waits: Record<string, number>): () => void {
    const restored = Object.fromEntries(
        Object.keys(waits).map((name) => {
            const wait: unknown = Reflect.get(owner, name);
            if (typeof wait !== "number") throw new Error(`the class has no wait ${name}`);
            return [name, wait];
        })
    );
    Object.assign(owner, waits);

    return () => {
        Object.assign(owner, restored);
    };
}
