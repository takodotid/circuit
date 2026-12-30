---
name: release
description: Make a Circuit release (stable or a release candidate) from the branch `main`. Use this skill only when the owner tells you to release or publish a version.
---

# Release

Only the owner makes the decision to release a version. A release publishes to npm immediately, and you cannot undo it.

1. Start on `main`. Pull all remote commits, and make sure that there are no local changes. Then run `bun run check`. It must pass.
2. Find the changes after the last tag (`git log $(git describe --tags --abbrev=0)..HEAD --oneline`), and select the version.
3. Tell the owner the version and the cause of your selection. Wait until the owner gives approval for that version.
4. On a branch, change `version` in `package.json` and `src/cli/version.ts`. Commit the change as `chore(release): vX.Y.Z`.
5. Open a pull request. When its checks pass, merge it.
6. Run `gh release create vX.Y.Z --target main --generate-notes`. For `-rc.N`, add `--prerelease`. For a backport to a previous line (`1.9.5` after `1.16.0`), the target is the branch of that line.
7. Monitor the workflow with `gh run list --limit 3` and `gh run watch <id>`.
8. Make sure that the release has `SHA256SUMS.sig`, `SHA256SUMS.sshsig`, and the installers.
9. For a stable release, make sure that the formula in the [Homebrew tap](https://github.com/takodotid/homebrew-tap) has the new version. The workflow of the tap updates the formula each hour.
10. Tell the owner the result, and give them the link to the release.

For a backport, the workflow adds a tag such as `latest-1.9` on npm. It does not change "Latest" on GitHub.

For a security fix, first release all the fixed versions. Then write the draft of a GitHub security advisory for the owner, as `SECURITY.md` shows. Before you publish the draft, get the approval of the owner.

`CONTRIBUTING.md` shows the steps of the workflow for each type of release.
