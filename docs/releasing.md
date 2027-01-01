# Releasing

A release is a `vX.Y.Z` tag on `main`. Pushing the tag runs
[`.github/workflows/release.yml`](../.github/workflows/release.yml), which publishes everything.

## Steps

1. Start from a green `main`. Open a PR with one commit, `chore(release): X.Y.Z`, that:
   - sets `version` in `package.json` to `X.Y.Z`;
   - renames `## [Unreleased]` in `CHANGELOG.md` to `## [X.Y.Z] - YYYY-MM-DD`, adds a new empty
     `## [Unreleased]` above it, and updates the compare links at the bottom.
2. Merge the PR once `ci` is green.
3. Tag the merge commit and push the tag:

   ```bash
   git switch main && git pull --ff-only
   git tag -a vX.Y.Z -m "vX.Y.Z"
   git push origin vX.Y.Z
   ```

## What the workflow does

1. `verify` (Linux): checks that the tag matches `package.json` and isn't a prerelease, that
   `CHANGELOG.md` has a section for it, then runs `check`, `test`, `test:e2e`, and builds and
   runs the Linux binary.
2. `release` (macOS), in the `release` environment:
   1. builds every binary with `bun run build:all`, copies `NOTICE` next to them, runs the
      darwin-arm64 one and writes `checksums.txt` for the binaries and `NOTICE`;
   2. attests the binaries' build provenance;
   3. publishes the npm package with trusted publishing (GitHub OIDC, Node 24), unless that
      version is already on npm;
   4. creates the GitHub Release as a draft with the binaries, `NOTICE`, `checksums.txt` and the
      `CHANGELOG.md` section as notes, then publishes it;
   5. writes `Formula/tg.rb` in [`neoromantic/homebrew-tap`](https://github.com/neoromantic/homebrew-tap)
      after `brew audit --strict --online` passes; it installs the binary as `tg` and `NOTICE`
      in the formula's prefix. The formula comes from
      [`.github/scripts/formula.sh`](../.github/scripts/formula.sh); don't edit it in the tap.

Every step can be re-run: a version already on npm is skipped, a published release is left
alone, and the tap keeps a formula that is already current or newer.

## Check the release

```bash
gh release view vX.Y.Z --json isDraft,assets --jq '{isDraft, assets: [.assets[].name]}'
npm view @goodit/telegram-sync-cli@X.Y.Z version dist.attestations.provenance
brew install neoromantic/tap/tg && tg --version
```

Before tagging, check the release live only if the connection to Telegram changed: an mtcute
update, sign-in, sending, live updates or the daemon. The maintainer does it on their own account
with the binary built from the release commit, and it takes a few minutes:

1. Stop the running daemon, start the new one with `tg daemon start` and wait until
   `tg daemon status` shows the account connected.
2. Send a message to Saved Messages (`tg send --to me`), read it back with
   `tg messages list --chat me --fresh`, then delete it.
3. Stop the new daemon and start the installed one again.

Write only to Saved Messages and delete what you sent. The live smoke suite
(`bun run test:integration`, see [testing.md](testing.md)) is optional: it needs a separate login.

## One-time setup

Done once per repo, listed here so it can be checked or redone:

- npm trusted publisher for `@goodit/telegram-sync-cli`: GitHub repo
  `neoromantic/telegram-sync-cli`, workflow `release.yml`, environment `release`.
- GitHub environment `release`, limited to `v*` tags, with the secret `HOMEBREW_TAP_KEY`: the
  private half of a write deploy key on `neoromantic/homebrew-tap`.
