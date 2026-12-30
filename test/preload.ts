import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KnownHosts } from "../src/transport/known-hosts";

/** An SSH agent that waits for approval stops the logins of the tests. */
const NO_SSH_AGENT = join(tmpdir(), "circuit-test-no-agent");
process.env.SSH_AUTH_SOCK = NO_SSH_AGENT;

const home = mkdtempSync(join(tmpdir(), "circuit-test-home-"));
process.env.CIRCUIT_HOME = join(home, ".circuit");
KnownHosts.files = () => new KnownHosts(join(home, "known_hosts"));
process.on("exit", () => rmSync(home, { recursive: true, force: true }));
