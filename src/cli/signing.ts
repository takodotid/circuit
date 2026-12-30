import { createPublicKey, verify } from "node:crypto";

export class Signing {
    private static readonly KEY_OF_2026_11_03 =
        "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAEVi8tuMkrBMhyI241mBUtTQO7ndoVRjG7LBMQbnOyEw=\n-----END PUBLIC KEY-----\n";

    static readonly KEYS: readonly string[] = [Signing.KEY_OF_2026_11_03];

    static verify(data: Buffer, signature: string, keys: readonly string[] = Signing.KEYS): boolean {
        const bytes = Buffer.from(signature.trim(), "base64");
        return keys.some((key) => {
            try {
                return verify(null, data, createPublicKey(key), bytes);
            } catch {
                return false;
            }
        });
    }
}
