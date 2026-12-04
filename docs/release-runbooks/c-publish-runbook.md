# C Publish Runbook

Tagging a version, publishing the GitHub release and its packages, and updating
the downstream ports.

The C release goes first. Every language binding then publishes the same version
from its own runbook, and `post-publish-runbook.md` closes the round. `README.md`
in this directory holds the order.

## Cutting the release

Any dev with permission to merge to main branch can do a release.

(CP1) On the dev branch, edit the VERSION file in the root of the repos, and date its CHANGELOG.md entry `## [X.Y.Z] YYYY-MM-DD` with the planned release day. CP7 and CP9 refuse to run before that date, or more than two days after it (UTC).

(CP2) Run "./scripts/sync.py". This ensures your dev branch is up-to-date (among other things).

(CP3) Push to the dev branch. Everything meant for the release, Go's GP4 included, must be on dev before CP4: any later commit to dev, other than what the dev nightly commits back itself, needs both dev nightlies again.

(CP4) Manually trig the "dev nightly tests" and "dev macOS nightly tests" Github actions. Together they regenerate and test for **all** platforms. If you do not trig them, they run anyway once per day.

(CP5) Bring a clean tree to origin/dev (`git fetch`, then `git switch --detach origin/dev`, or `git pull` on dev): the dev nightly commits the new package digests back to dev. From that tree, merge dev into main with "./scripts/merge.py", which refuses unless both dev nightlies passed on dev; a macOS nightly whose jobs got no runner passes on its last green run, at most 3 days old. At this point, the main branch is the release candidate with all the assets under "dist" folder.

(CP6) Manually trig the "main nightly tests" and "main macOS nightly tests" Github actions. They perform a last round of checks prior to allowing the release, and Release (step 1) refuses unless both passed on main's HEAD. If you do not trig them, they run anyway once per day.

(CP7) Manually trig the "Release (step 1)" Github action on main branch. This will tag, generate a draft release and attach all assets from the dist/ directory, each package with the provenance the dev nightly made when it built it (`<package>.intoto.jsonl`). It refuses, before tagging, when a package has none or it does not verify.

(CP8) Optionally edit the draft "Release notes" on the Github website. A good time to add thank you to contributors. You can still edit after the official release.

(CP9) Manually trig "Release (step 2)" Github action. This will make the release official/public.

(CP10) Run the "Sign a published release" Github action from main with `tag` set to `vX.Y.Z` and `dry_run` unchecked. Verify the Github release page shows the new version with all assets attached and downloadable, each package beside its `.sigstore.json`. The website (https://ta-lib.org/install) still shows the previous release until `post-publish-runbook.md` is done.

(CP11) Update the vcpkg port with "./scripts/post-release-vcpkg.py" from Linux or WSL (needs `gh auth login`), one stage at a time:
- `plan` (optional) prints the version, asset URL and SHA512. Read-only.
- `prepare` branches `ta-lib-<ver>` from microsoft/vcpkg master in a local checkout (`--vcpkg-root`, default `temp/post-release-vcpkg/vcpkg`) and bumps the version + SHA512. Nothing is pushed. Now review the port: delete any patch that no longer applies, and fix anything a version bump cannot.
- Run the local gate `prepare` prints. Each run must print "Building talib:<triplet>@<ver>" and "All feature tests passed", and exit 0. `./vcpkg install talib` is not a gate: its post-build lint only warns.
- `submit` runs x-add-version and commits. After a confirmation it syncs your fork's master (create the fork once with `gh repo fork microsoft/vcpkg --clone=false`), pushes to it, opens a draft microsoft/vcpkg PR, and opens a "[monitor] VCPkg release <ver>" issue here.
- Tick the checklist in the PR body, which `submit` leaves unticked, each box once checked against the pushed commit:
  - maintainer guide: read the diff against it. Any port edit beyond the bump needs a line in the PR body saying why.
  - SHA512: `plan` prints the release asset's.
  - "supports" clause: changes only if this release gains or loses a platform.
  - CI baselines: `grep talib scripts/ci.baseline.txt scripts/ci.feature.baseline.txt` in the vcpkg checkout prints nothing.
  - patches: every patch left in `ports/talib` is named in the portfile, and the gate applied it.
  - version database: `submit` stops unless the recorded tree and baseline match its commit. One version per file: `git diff HEAD^ -- versions/` shows the one entry added.
- Mark the PR ready only once every box is ticked, CI is green and the Azure "file lists for <triplet>" artifacts show talib was actually built: a green run proves nothing for a triplet whose list is empty, which is expected only outside the port's "supports" clause. Review can still send it back, and each round costs days. Close the monitor issue once "vcpkg install talib" installs the new version.

(CP12) Monitor homebrew-core. The formula is updated within about an hour:
https://github.com/Homebrew/homebrew-core/blob/HEAD/Formula/t/ta-lib.rb

(CP13) Optionally make the release a frozen reference: copy the newest member of "ta_ref/" to "ta_ref/ta_ref_<X>_<Y>_<Z>.c" with no rows, pin it to the tag's commit and function count, and run "./scripts/build.py ref --versions=<X>_<Y>_<Z>". Add a row per measured divergence at 3x its maximum. Prune an older member (delete its file) only by a maintainer's decision.
