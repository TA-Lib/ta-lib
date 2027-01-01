# TypeScript Publish Runbook

Releasing the `ta-lib` package to npm.

**`c-publish-runbook.md` must be completed first.** `README.md` in this directory holds the
order.

This is a **per-release** procedure. The package version is locked to the repo `VERSION`.

---

## What ships

One package publishes: `ta_codegen/output/ts/library/`, with the entry points `ta-lib`,
`ta-lib/js`, `ta-lib/abstract`, `ta-lib/js/abstract`, `ta-lib/abstract/stream` and
`ta-lib/js/abstract/stream`, and one per function under each of `ta-lib/batch/`,
`ta-lib/stream/`, `ta-lib/js/batch/` and `ta-lib/js/stream/`. The tarball
holds `package.json`, `README.md`, `LICENSE` and the compiled `dist/`; sources and tests stay
out. The tooling root, `ta_codegen/output/ts/package.json`, is private and never publishes.

`generate` writes `library/package.json`, its version included, and copies the root `LICENSE`
beside it. `library/README.md` is hand-written and ships frozen inside each version.

## Version policy

**One number, every backend.** C, the Java artifact, the Rust crate, the C# package, the
TypeScript package and the Go module all carry the repo `VERSION`. Never edit the version in
`library/package.json` by hand.

**Never above the Core.** No backend publishes a version the C library has not released.

**Bump `MINOR` whenever the API breaks.** Below 1.0 npm treats the minor as the breaking
position: `^0.8.4` accepts every later 0.8.x and nothing else, so a break shipped in a patch
reaches every consumer's next install.

**A published version is immutable.** npm never accepts a second publish of a name and
version, not even after `npm unpublish`. `npm deprecate` leaves it installable with a warning.
Anything wrong in a published tarball is fixed only by a new version, so every step below that
can still be undone comes before the one that cannot.

**Never deprecate our newest version while it is `latest`.** With the earlier package's three
deprecated as well, npm would then send a bare `npm install ta-lib` to its 0.11.0. A fix waits
for the next Core release (never above the Core); once `npm view ta-lib dist-tags.latest` names
it, deprecate the broken version. Even with ours `latest`, npm skips it for a Node below this
package's `engines` floor, and a bare `npm install ta-lib` there gets the earlier package's
0.11.0, which has no floor; its deprecation message points to `ta-lib@latest`.

## Credentials

The "Release npm package" workflow (`.github/workflows/release-npm.yml`) publishes, by
trusted publishing: npm trades the run's GitHub OIDC token for a one-time credential, and the
version carries provenance, a signed statement that this repository's workflow built it. No
npm token exists, and the package's Publishing access on npmjs.com stays at "Require
two-factor authentication and disallow tokens", which trusted publishing is not subject to.

One-time setup, before the first run:

- On GitHub, the repository's Settings, Environments: create `npm`, with deployment branches
  limited to `main`. npm trusts any run of a file named `release-npm.yml` in that environment,
  so this rule is what keeps a copy of the workflow on another branch from publishing; a run
  that names an environment that does not exist creates it with no rule.
- On npmjs.com, as an owner of the package (`npm owner ls ta-lib`): the package's Settings,
  Trusted Publisher, GitHub Actions, with organization `TA-Lib`, repository `ta-lib`, workflow
  filename `release-npm.yml` and environment `npm`. Do this on the day of the release, right
  before TP2: a new setting expires unless a publish succeeds within 2 days, and an expired one
  can only be deleted and created again. npm does not check the setting when it is saved; the
  rehearsal (TP2) does. The filename and the environment must match the workflow, so renaming
  either breaks publishing until the setting follows.

Never publish from your own machine instead: that version has no provenance, and a published
version can never gain it.

## Publishing

(TP1) Pre-flight.

The nightly's `typescript` job runs the package gate on every Node major CI supports. Confirm
both main nightlies are green on the commit being tagged
(`scripts/nightly_status.py --branch main --sha <commit>`), then run these anyway.

From a clean worktree detached at the release tag `v<version>`:

```bash
env -u TA_CODEGEN_ROOT python3 scripts/build.py generate   # output/ts must be regenerated, not stale
git status --porcelain                                     # must be empty
python3 scripts/build.py libraries --language=ts
```

Then the cross-language gates. Build the servers first: `bin/` holds whatever the last build
left there, and the gates then compare some other commit's TypeScript with this one's C.

```bash
python3 scripts/build.py servers --language=c,ts
(cd bin && ./ta_regtest_unfused --codegen)
(cd bin && ./ta_regtest_unfused --xlang-hash)
(cd bin && ./ta_regtest --xlang-hash --language=c,ts,tswasm)
```

Then the package gate, which the workflow runs again on the tarball it publishes:

```bash
python3 scripts/ts_package_check.py
```

It ends at `=== PACKAGE GATE PASSED ===`.

(TP2) Rehearse: run the "Release npm package" workflow on `main` with publish unticked. It
takes the C release commit, or the main commit you give it, which must descend from that
commit. It stops with nothing to do when npm already lists the version (see [Versions 0.9.0,
0.10.0 and 0.11.0](#versions-090-0100-and-0110)); otherwise it regenerates and refuses a
changed tree, builds the package, runs the package gate and stops at `npm publish --dry-run`,
failing if npm refuses the run as the package's trusted publisher. The check job prints the
commit it publishes: TP5 and TP6 use that commit, and TP1 is run there when it is not the
release tag. Check the name, the version and the file list the Publish step prints. **This is
the last reversible step.**

(TP3) Publish: run it again, with publish ticked. It publishes the tarball the package gate
passed in that run, then checks that npm serves it as `latest`, with provenance.

(TP4) Verify from a clean package cache, which is a different thing from verifying the file
you published:

```bash
npm view ta-lib dist-tags.latest           # must print VERSION
cd <empty dir> && npm init -y
npm_config_cache=<another empty dir> npm install ta-lib@<version>
node --input-type=module -e "import { sma } from 'ta-lib'; console.log(sma([1, 2, 3], { timePeriod: 2 }))"
node -e "console.log(require('ta-lib').smaLookback({ timePeriod: 30 }))"
npm audit signatures
```

The two `node` lines print `{ begIdx: 1, values: Float64Array(2) [ 1.5, 2.5 ] }` and `29`, and
`npm audit signatures` counts one package with a verified attestation. A `latest` other than
`VERSION` sends a bare `npm install ta-lib` to another version: fix it with
`npm dist-tag add ta-lib@<version> latest`. A `404` right after the
publish is registry lag: retry in a minute.

(TP5) Record the public API, in the worktree at the published commit:

```bash
python3 scripts/ts_package_check.py --write-api-snapshot
```

It **rewrites** `ta_codegen/output/ts/PublicAPI.Shipped.txt` from the published tarball of the
worktree's `VERSION`, fetched from the registry and verified against the registry's sha512,
with a first line pinning `ta-lib@<version>` and that sha512, and without the
`// breaks accepted since the last publish` section. It fails when that version is not on the
registry. Without this, a declaration added since the previous publish can later be dropped
with no gate failing, and the gate's type check keeps comparing with the previous publish.

Bring the change to dev as a patch, not a copy, so whatever dev changed in the file since the
release survives: in the worktree, `git add -N` the file and
`git diff -- ta_codegen/output/ts/PublicAPI.Shipped.txt`, then `git apply --3way` on dev, and
commit there. Run on dev instead, it writes the same published API while dev's `VERSION` is
the published one, and fails once dev's is above it; either way it overwrites what dev changed
in the file.

(TP6) Tag the published commit:

```bash
git tag ts-v<version> <sha> && git push origin ts-v<version>
```

## Versions 0.9.0, 0.10.0 and 0.11.0

`ta-lib` 0.9.0, 0.10.0 and 0.11.0 on npm belong to an earlier package by another author that
used the same name. npm never accepts a version it has already seen, and every backend ships the
one `VERSION`, so no release carries those three: `scripts/sync.py` and `check_versions` refuse
them, and the 0.9 line starts at 0.9.1. They are deprecated; leave them on the registry: the
package has public dependents, so npm refuses to unpublish them.
