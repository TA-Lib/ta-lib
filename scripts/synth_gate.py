#!/usr/bin/env python3
"""Synthetic cross-language gate — the standing "does new generator surface
actually work in every backend" check.

Copies every ta_codegen/generator/input_synth/synth<n>/ (committed template functions
that are NEVER shipped) into ta_codegen/input/ inside a throwaway git
worktree, regenerates all backends there, and runs the usual gates scoped to
the SYNTH family:

  1. scripts/regtest.py --codegen --function=SYNTH
       builds the C library + ta_regtest + all four language servers in the
       worktree, then runs the codegen sweep: every server against the
       in-process library, and stream_verify / OpenAndFill batch-vs-stream,
       bit-exact, in all four servers.
  2. ta_regtest --xlang-hash --function=SYNTH
       batch output parity: Rust/Java/C# against the in-process C golden,
       bitwise, across the fuzz shapes/seeds/sizes/params.
  3. input_synth/synth_values.py
       hand-derived golden VALUES for every fixture, against all four servers.
       Legs 1 and 2 only compare implementations against each other, so a
       fixture that computes the wrong thing in all four backends passes both;
       this is the only leg that knows what the numbers should be.
  4. scripts/build.py libraries
       the publishable Java jars, C# library, npm package and Go module over
       the injected tree -- nothing else asks whether a synthetic construct
       packages.

Leg 0 is the generator's own `cargo test` on the injected tree — the static
sweeps that read emitted text for structural properties, the class no value leg
below can see.

Anti-vacuity: the script asserts from the gate output that EXACTLY the
expected number of SYNTH functions were exercised by each leg in each
language. A refactor that silently stops enumerating them fails the gate
rather than passing an empty run.

Local runs snapshot your dirty tree (git stash create), CI runs test HEAD.
With no flag every leg runs. `--part=generator` runs Leg 0 alone, over a plain
generate; `--part=languages` runs Legs 1-4. The nightly runs one job per part,
so a leg added here belongs to one of the parts or no job runs it.

On failure the worktree is kept for inspection (path printed); remove it with
`git worktree remove --force <path>`.
"""

import argparse
import fcntl
import os
import re
import shutil
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from utilities.common import check_prerequisites, LIBRARY_PREREQS

LANGS = 7  # C, Rust, Java, C#, TypeScript, TS-WASM, Go — one --codegen tally line each


# Held for the life of the process: an flock lives on the descriptor, so this
# global is what keeps the descriptor -- and the lock -- alive.
_GATE_LOCK_FD = None


def acquire_gate_lock(root, wt):
    """Refuse to start when another run already owns this gate worktree.

    The cleanup below force-removes whatever sits at `wt`. That is safe against
    OUR OWN leftovers and unsafe against a live run, and the path alone cannot
    tell those apart: it is derived from the caller's worktree, so two sessions
    sharing one checkout derive the same path. Deleting a running gate's tree
    out from under it is not a clean failure -- the JVM reports "Could not
    determine current working directory", or the build is simply killed.

    This lock CANNOT go stale. It lives on an open file descriptor, so the
    kernel releases it when this process exits -- crash and SIGKILL included.
    The file lives in the caller's own git directory, one per checkout, so it
    never piles up beside the worktrees and goes when the checkout does. And
    Python opens descriptors non-inheritable (PEP 446), so the build's own
    children cannot keep it open after we are gone -- which matters, because
    `dotnet` leaves a VBCSCompiler daemon running long after the build returns.

    Non-blocking on purpose: a second run says so and stops, rather than
    silently waiting on a gate that takes tens of minutes.
    """
    global _GATE_LOCK_FD
    path = os.path.join(
        subprocess.run(["git", "rev-parse", "--absolute-git-dir"], cwd=root,
                       capture_output=True, text=True, check=True).stdout.strip(),
        "synth-gate.lock")
    fd = os.open(path, os.O_CREAT | os.O_RDWR, 0o644)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        os.close(fd)
        sys.exit(
            f"synth_gate: another run already owns {wt}\n"
            f"       Two sessions sharing one checkout is the usual cause -- the\n"
            f"       cleanup step would delete the live run's worktree.\n"
            f"       Wait for it to finish, or run from your own worktree.\n"
            f"       See who holds it with:  fuser -v {path}"
        )
    _GATE_LOCK_FD = fd
    return fd


def synth_worktree_path(root):
    """Where this run's throwaway worktree goes: a sibling named after the caller.

    Derived, not fixed. A fixed sibling meant every worktree in the tree shared one
    directory, and the "clear any stale worktree" step below force-removes whatever
    is there — so a second run would delete the first one's tree mid-build and both
    would die with `could not write output ... No such file or directory`, cwd shown
    as `(deleted)`. Observed with two sessions running this gate at once.

    The main checkout keeps its historic path (ta-lib -> ta-lib-synth-gate), so CI
    and habit are unaffected; ta-lib-172 gets ta-lib-172-synth-gate.
    """
    return os.path.join(os.path.dirname(root),
                        os.path.basename(root) + "-synth-gate")


def find_repo_root():
    d = os.path.dirname(os.path.abspath(__file__))
    while d != os.path.dirname(d):
        if os.path.isdir(os.path.join(d, "ta_codegen", "input")):
            return d
        d = os.path.dirname(d)
    sys.exit("synth_gate: cannot locate repo root (ta_codegen/input marker)")


def run(cmd, cwd, capture=False, env=None):
    """Run a command, streaming output; optionally also return it."""
    print(f"+ {' '.join(cmd)}  (cwd={cwd})", flush=True)
    if not capture:
        return subprocess.run(cmd, cwd=cwd, env=env).returncode, ""
    proc = subprocess.Popen(cmd, cwd=cwd, stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, text=True, env=env)
    lines = []
    for line in proc.stdout:
        sys.stdout.write(line)
        lines.append(line)
    proc.wait()
    sys.stdout.flush()
    return proc.returncode, "".join(lines)


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--part", choices=("all", "generator", "languages"),
                    default="all",
                    help="generator: Leg 0 only; languages: Legs 1-4 (default: all)")
    args = ap.parse_args()
    run_generator = args.part in ("all", "generator")
    run_languages = args.part in ("all", "languages")

    root = find_repo_root()
    synth_src = os.path.join(root, "ta_codegen", "generator", "input_synth")

    fixtures = sorted(
        d for d in os.listdir(synth_src)
        if re.fullmatch(r"synth\d+", d)
        and os.path.isdir(os.path.join(synth_src, d))
    )
    if not fixtures:
        sys.exit("synth_gate: no synth<n>/ directories in ta_codegen/generator/input_synth/")
    for f in fixtures:
        for ext in ("yaml", "c", "md"):
            p = os.path.join(synth_src, f, f"{f}.{ext}")
            if not os.path.isfile(p):
                sys.exit(f"synth_gate: fixture {f} is missing {f}.{ext}")
    nfix = len(fixtures)
    print(f"synth_gate: {nfix} synthetic function(s): {', '.join(fixtures)}")

    # Up front, because the leg that needs these runs last: the worktree build
    # checks only what the SERVERS need.
    if run_languages:
        check_prerequisites([t for tools in LIBRARY_PREREQS.values() for t in tools])

    # Snapshot the CURRENT tree: dirty local changes are included (stash
    # create); a clean tree (CI) resolves to HEAD.
    sha = subprocess.run(["git", "stash", "create"], cwd=root,
                         capture_output=True, text=True).stdout.strip()
    if not sha:
        sha = "HEAD"
    print(f"synth_gate: testing tree {sha}")

    wt = synth_worktree_path(root)
    # The lock is what makes the removal below safe: the path is derived from
    # `root`, so it identifies our own leftovers only while one run at a time
    # owns that `root`.
    acquire_gate_lock(root, wt)
    # Clear the leftovers of a PREVIOUS RUN OF THIS SAME CALLER.
    if os.path.exists(wt):
        subprocess.run(["git", "worktree", "remove", "--force", wt], cwd=root)
        shutil.rmtree(wt, ignore_errors=True)
        subprocess.run(["git", "worktree", "prune"], cwd=root)

    rc = subprocess.run(["git", "worktree", "add", "--detach", wt, sha],
                        cwd=root).returncode
    if rc != 0:
        sys.exit(f"synth_gate: git worktree add failed (exit {rc})")

    ok = False
    try:
        for f in fixtures:
            shutil.copytree(os.path.join(synth_src, f),
                            os.path.join(wt, "ta_codegen", "input", f))
        print(f"synth_gate: injected {nfix} fixture(s) into worktree input/")
        # The fixtures are in no release: the ledger must list them before generate runs.
        rc, _ = run([sys.executable, os.path.join(wt, "scripts", "function_releases.py"),
                     "--sync"], cwd=wt, capture=True)
        if rc != 0:
            sys.exit(f"synth_gate: FAIL — ledger sync exited {rc}")

        # Build everything in the worktree via the usual pipeline, UNFILTERED:
        # a --function-scoped generate skips the full-registry surfaces
        # (Core.java, metadata registry), which would leave the synthetic
        # functions unregistered in some backends. regtest.py here is the
        # builder only (--no-regtest); the scoped gates run below. Leg 0 alone
        # needs only the generate, which is unfiltered as well.
        if run_languages:
            rc, _ = run([sys.executable, os.path.join(wt, "scripts", "regtest.py"),
                         "--no-regtest", "--no-perftest", "--no-direct-bench"],
                        cwd=wt, capture=True)
            if rc != 0:
                sys.exit(f"synth_gate: FAIL — worktree build exited {rc}")
        else:
            rc, _ = run([sys.executable, os.path.join(wt, "scripts", "build.py"),
                         "generate"], cwd=wt, capture=True)
            if rc != 0:
                sys.exit(f"synth_gate: FAIL — worktree generate exited {rc}")

        if run_generator:
            # Leg 0: the generator's OWN test suite, against the injected tree.
            # It reads only what generate writes, never a build product.
            #
            # These are the STATIC sweeps: they read emitted text for structural
            # properties, which is the class of defect no value gate below can see
            # (a peek that copies the handle and then writes the copy still answers
            # correctly).
            #
            # TA_SWEEP_FUNCS narrows the corpus sweeps to the fixtures: the PR gate
            # already sweeps the shipped corpus with the same tests.
            rc, out0 = run(["cargo", "test", "--no-fail-fast",
                            "--manifest-path",
                            os.path.join(wt, "ta_codegen", "generator", "Cargo.toml")],
                           cwd=wt, capture=True,
                           env={**os.environ, "TA_SWEEP_FUNCS": "synth"})
            if rc != 0:
                sys.exit(f"synth_gate: FAIL — the generator's test suite exited {rc} "
                         f"on the injected tree")

            # Anti-vacuity for this leg, in the same spirit as the per-leg sweep
            # counts below: a suite that compiled and ran nothing would exit 0. The
            # floor is on tests EXECUTED, not on fixtures, because the sweeps that
            # care about fixtures carry their own conditional assertions (the
            # bounded-accumulator copy is asserted non-empty only when fixtures are
            # present, so it is those sweeps that prove the corpus was seen).
            ran = sum(int(m) for m in re.findall(r"^test result: ok\. (\d+) passed",
                                                 out0, re.M))
            if ran < 500:
                sys.exit(f"synth_gate: VACUOUS — the generator suite ran {ran} test(s), "
                         f"expected at least 500; it did not sweep the injected tree")
            print(f"synth_gate: generator suite OK ({ran} tests on the injected tree)")

        if not run_languages:
            ok = True
            print(f"\nsynth_gate: PASS — the generator suite over {nfix} synthetic "
                  "function(s); Legs 1-4 are --part=languages")
            return

        # regtest.py builds the C library BEFORE generating (the generated C is
        # normally committed, so that order is fine for real functions). The
        # injected SYNTH sources only exist in src/ta_func AFTER the generate
        # step, so rebuild the library + ta_regtest to register them in the
        # in-process golden (TA_ForEachFunc enumerates from ta_abstract).
        rc, _ = run([sys.executable, os.path.join(wt, "scripts", "build.py")],
                    cwd=wt, capture=True)
        if rc != 0:
            sys.exit(f"synth_gate: FAIL — post-generate C rebuild exited {rc}")

        # Leg 1: codegen sweep + stream_verify/OpenAndFill, scoped to SYNTH.
        rc, out1 = run(["./ta_regtest", "--codegen", "--function=SYNTH"],
                       cwd=os.path.join(wt, "bin"), capture=True)
        if rc != 0:
            sys.exit(f"synth_gate: FAIL — --codegen exited {rc}")

        # The same leg for the TypeScript servers, against C built without fma.
        rc, _ = run([sys.executable, os.path.join(wt, "scripts", "build.py"),
                     "ta_regtest_unfused"], cwd=wt, capture=True)
        if rc != 0:
            sys.exit(f"synth_gate: FAIL — ta_regtest_unfused build exited {rc}")
        rc, out_ts = run(["./ta_regtest_unfused", "--codegen", "--function=SYNTH"],
                         cwd=os.path.join(wt, "bin"), capture=True)
        if rc != 0:
            sys.exit(f"synth_gate: FAIL — ta_regtest_unfused --codegen exited {rc}")
        out1 += out_ts

        # Leg 2: batch bitwise parity vs the in-process C golden.
        rc, out2 = run(["./ta_regtest", "--xlang-hash", "--function=SYNTH"],
                       cwd=os.path.join(wt, "bin"), capture=True)
        if rc != 0:
            sys.exit(f"synth_gate: FAIL — --xlang-hash exited {rc}")
        rc, _ = run(["./ta_regtest_unfused", "--xlang-hash", "--function=SYNTH"],
                    cwd=os.path.join(wt, "bin"), capture=True)
        if rc != 0:
            sys.exit(f"synth_gate: FAIL — ta_regtest_unfused --xlang-hash exited {rc}")

        # Leg 3: hand-derived golden VALUES, all four servers. Legs 1 and 2 are
        # both comparative — stream against batch, and three languages against
        # C — so a fixture that is wrong the same way everywhere passes both.
        # This is the only leg with an opinion about what the numbers should be.
        # Run the ORIGINAL tree's copy, not the worktree's: the worktree comes
        # from `git stash create`, which snapshots tracked files only, so an
        # as-yet-uncommitted synth_values.py would simply not be there (the
        # fixtures dodge this by being copytree'd in explicitly). Reading it
        # from `synth_src` also means a local edit to the oracle is what runs,
        # which is what you want while writing a new fixture's row.
        rc, _ = run([sys.executable,
                     os.path.join(synth_src, "synth_values.py"),
                     os.path.join(wt, "bin")],
                    cwd=wt, capture=True)
        if rc != 0:
            sys.exit(f"synth_gate: FAIL — synth_values exited {rc}")

        # Anti-vacuity: prove the SYNTH functions were actually exercised.
        #
        # Read off the per-language tally, one line per server:
        #   `  Java: 14 passed, 0 failed, 0 skipped`
        # Their sum is what the --function filter admitted, so a filter that
        # admitted fewer than every fixture fails here.
        #
        # This replaces a parse of "Stream verify: N functions, M legs", which
        # `d8af8b5d9` removed when ta_regtest stopped printing its coverage and
        # started asserting it internally. The old parse could no longer match,
        # so this leg would have failed VACUOUS on every run from that commit
        # on -- the first nightly after it had not run yet when this was found.
        # The internal assertion is why a per-language tally is enough now:
        # ta_regtest fails itself if a leg goes uncovered.
        tally = re.findall(
            r"^  (C|Rust|Java|C#|TypeScript|TS-WASM|Go): (\d+) passed, (\d+) failed, (\d+) skipped",
            out1, re.M)
        if len(tally) != LANGS:
            sys.exit(f"synth_gate: VACUOUS — {len(tally)} per-language tally "
                     f"line(s) in the --codegen output, expected {LANGS}")
        for lang, passed, failed, skipped in tally:
            seen = int(passed) + int(failed) + int(skipped)
            if seen != nfix:
                sys.exit(f"synth_gate: VACUOUS — {lang} saw {seen} SYNTH "
                         f"function(s), expected {nfix}")

        # ta_regtest floors its range-minimum legs only for a function with a tap
        # that may be 0 bars deep; the shipped functions may hold none, so the
        # fixtures have to. TS-WASM runs no stream leg of its own.
        range_min = re.findall(r"^  range-minimum vectors: (\d+) function\(s\), (\d+) leg",
                               out1, re.M)
        if len(range_min) != LANGS - 1 or any(int(n) == 0 for r in range_min for n in r):
            sys.exit(f"synth_gate: VACUOUS — range-minimum (functions, legs) per "
                     f"language {range_min}, expected {LANGS - 1} nonzero pairs")

        # Hash leg: the PASS line prints the number of functions actually
        # swept past the --function filter (funcsSwept in test_codegen.c).
        m = re.search(r"PASS — (\d+) function\(s\) swept", out2)
        if not m:
            sys.exit("synth_gate: VACUOUS — no counted PASS line in "
                     "--xlang-hash output")
        if int(m.group(1)) != nfix:
            sys.exit(f"synth_gate: VACUOUS — parity gate swept {m.group(1)} "
                     f"function(s), expected {nfix}")

        # Leg 4: the only leg that packages. Its floor: the jar check derives
        # what it expects from THIS tree's input/, so an injected fixture that
        # never reaches the packaged Core fails it. The Go library refuses an
        # example with no recorded output, which a fixture has until blessed.
        rc, _ = run(["cargo", "run", "--release", "--manifest-path",
                     os.path.join(wt, "ta_codegen", "generator", "Cargo.toml"),
                     "--", "bless-go-examples"], cwd=wt, capture=True)
        if rc != 0:
            sys.exit(f"synth_gate: FAIL — bless-go-examples exited {rc}")
        rc, _ = run([sys.executable, os.path.join(wt, "scripts", "build.py"), "libraries"],
                    cwd=wt, capture=True)
        if rc != 0:
            sys.exit(f"synth_gate: FAIL — the publishable libraries exited {rc}")

        ok = True
        print(f"\nsynth_gate: PASS — {nfix} synthetic function(s), "
              f"{LANGS} languages, stream + batch bitwise legs all exercised")
    finally:
        if ok:
            subprocess.run(["git", "worktree", "remove", "--force", wt], cwd=root)
            subprocess.run(["git", "worktree", "prune"], cwd=root)
        else:
            print(f"\nsynth_gate: worktree kept for inspection: {wt}\n"
                  f"  remove with: git worktree remove --force {wt}")


if __name__ == "__main__":
    main()
