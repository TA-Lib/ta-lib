# Go Publish Runbook

Tagging the module `ta-lib.github.io/go` for a release. It waits for `c-publish-runbook.md`;
`README.md` in this directory holds the order.

This is a **per-release** procedure. Nothing uploads: the "Release Go module" workflow
(`.github/workflows/release-go.yml`) pushes the tag `ta_codegen/output/go/v<version>`, and Go's
module proxy serves the module from the repository at that tag. The proxy keeps a version's
content forever and the checksum database records it publicly, so the content at a Go tag must
never change.

(GP1) After `c-publish-runbook.md`, run "Release Go module". It pushes the Go tag for
`v<VERSION>` on the commit of the C tag `v<VERSION>`. A `commit` given is tagged instead; it
must descend from that C tag, and the version is `VERSION` at that commit.

(GP2) Verify:

```bash
git fetch --tags origin
git rev-parse "vX.Y.Z^{commit}" "ta_codegen/output/go/vX.Y.Z^{commit}"   # equal, unless GP1 passed commit
```

Then fetch the version through the proxy, from an empty module outside the repository:

```bash
cd <empty dir> && go mod init example.com/check
GOPROXY=https://proxy.golang.org GOFLAGS=-mod=mod go list -m ta-lib.github.io/go@vX.Y.Z
```

It prints `ta-lib.github.io/go vX.Y.Z`. A "not found" right after the tag is proxy lag: retry
in a minute. That fetch is what makes pkg.go.dev index the version: check within a few minutes
that https://pkg.go.dev/ta-lib.github.io/go lists it.

## Withdrawing a version

Never move or delete a Go tag. A bad version is withdrawn by a `retract` directive in
`ta_codegen/output/go/go.mod` of a later version:

```
// <why>
retract vX.Y.Z
```

`go.mod` is generated: add the directive to `GO_MOD` in `ta_codegen/generator/src/backends/go.rs`
and regenerate. It takes effect when that later version is tagged.

## If the history is rewritten

A version fetched untagged stops resolving: its pseudo-version names a commit the rewrite
drops. Re-point each `ta_codegen/output/go/v*` tag to its rewritten commit, after checking the
module's content did not change:

```bash
git diff <old commit>:ta_codegen/output/go <new commit>:ta_codegen/output/go   # must print nothing
git tag -f ta_codegen/output/go/<version> <new commit>
git push --force origin refs/tags/ta_codegen/output/go/<version>
```
