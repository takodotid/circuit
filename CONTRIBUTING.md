# Contributing

To report a bug, send a question, or fix the documentation, refer to [Contributing](https://circuit.tako.id/contributing) on the website. To report a vulnerability, refer to [`SECURITY.md`](SECURITY.md). All contributors must obey the [Code of Conduct](CODE_OF_CONDUCT.md).

[`AGENTS.md`](AGENTS.md) has the rules for code, text, checks, and commits. The rules apply to persons and to AI agents.

## Installation

Install [Bun](https://bun.sh). Then run:

```bash
bun install             # also builds the page of Studio and the editor types, and installs Vale and the git hooks
bun install --cwd docs  # installs the dependencies of the website, which the checks also read
bun run docs:dev        # shows the website on your computer
```

`bun run format` formats all files.

## Pull requests

1. Make a branch from `main`. Name it `feat/...`, `fix/...`, `docs/...`, or `chore/...`.
2. Open a pull request. In the description, tell the reviewer the change, its cause, and the tests that they must run.
3. Make sure that CI passes.

A maintainer merges the pull request with `gh pr merge --rebase --delete-branch`. A merge does not make a release.

## Releases

Only maintainers make a release. AI agents use the skill `release`.

1. On a branch, change `version` in `package.json` and `src/cli/version.ts`. Commit the change as `chore(release): vX.Y.Z`.
2. Open a pull request. When its checks pass, merge it.
3. Make a GitHub release from `main` with the tag `vX.Y.Z`. For a backport, use the branch of its line.
4. For a release candidate, use the tag `vX.Y.Z-rc.N`, and mark the release as a pre-release.

`.github/workflows/release.yml` then does these steps:

- It checks the types and runs the tests.
- It builds a binary for each system, and signs the `SHA256SUMS` file of the binaries.
- It attaches the binaries, the signatures, and the installers to the release.
- It publishes the package to npm.
- For a stable release, it publishes the website.

| Release           | Example                | npm dist-tag                                   | On GitHub     | Website and Homebrew tap |
| ----------------- | ---------------------- | ---------------------------------------------- | ------------- | ------------------------ |
| Stable            | `1.2.0`                | `latest`                                       | Latest        | Updated                  |
| Release candidate | `1.2.0-rc.1`           | `rc`                                           | A pre-release | Not changed              |
| Backport          | `1.9.5` after `1.16.0` | `latest-<major>.<minor>`, such as `latest-1.9` | Not Latest    | Not changed              |

A backport is a stable version that is lower than `latest` on npm. The first number of the two versions is the same.

- **Signature.** The workflow signs with the repository secret `RELEASE_SIGNING_KEY`. Without the secret, the workflow stops. To change the key, refer to [Signed releases](SECURITY.md#signed-releases).
- **npm.** The workflow publishes through npm Trusted Publishing, without a token.
- **Homebrew.** Each hour, the workflow of [the Homebrew tap of Tako](https://github.com/takodotid/homebrew-tap) looks for a new stable release. It verifies the signature of `SHA256SUMS`, and then it updates the formula. The workflow of Circuit has no token for the tap.
- **Errors.** If a workflow fails, run it again. Each step skips the work that is complete.
- **Updates.** Circuit recommends a stable release 24 hours after npm publishes it. `circuit update --latest` does not wait. If a release has a problem, move the tag `latest` of npm back to the previous version, such as `npm dist-tag add @takodotid/circuit@1.10.0 latest`. Circuit then does not offer the release, also not with `--latest`. Circuit offers only a version with the same first number. To move from version 1 to version 2, the user must install version 2 manually.
- **Release candidates.** Before you release the stable version, run `circuit diff` with the release candidate on the devices of a real network.
- **Security.** To release a security fix, refer to [How users get a fix](SECURITY.md#how-users-get-a-fix).
