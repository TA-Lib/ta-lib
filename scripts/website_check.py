#!/usr/bin/env python3
"""Browse a built website in headless Chrome and report what does not work.

    scripts/website_check.py [DIST] [--base=BASE_DIST] [--jobs=N] [--smooth] [--out=DIR]

DIST defaults to website/src/.vuepress/dist (`pnpm docs:build` in website/).
Checks every distinct cross-page link to an anchor (click from the source page
scrolled to the link, and a direct load of the URL), back after a click, sidebar
navigation, search and JS errors, and saves light, dark and mobile screenshots
in the output directory for a look by eye.

With --base, both dists are checked at once and the exit status is non-zero
only if DIST fails a target that BASE passes, or throws JS errors BASE does not:
a change is judged against the live site, not against perfection. Without it,
any failure is non-zero.

--smooth adds clicks with smooth scrolling. Those land late on a loaded machine,
so they are reported but never fail the run; re-run a failing target alone with
--only="/path#anchor ..." before believing it.

Chrome from TA_BROWSER, else the first Chrome or Chromium on PATH; Node >= 22.
"""

import argparse
import collections
import json
import os
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHARD = os.path.join(ROOT, "scripts", "website_check.mjs")
GATING = ("anchor:reduce", "hard", "back", "sidebar")


def find_browser():
    named = os.environ.get("TA_BROWSER")
    if named:
        return named if os.path.isfile(named) and os.access(named, os.X_OK) else None
    for name in ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "chrome"):
        found = shutil.which(name)
        if found:
            return found
    return None


def node_major():
    try:
        out = subprocess.run(["node", "--version"], capture_output=True, text=True).stdout
        return int(out.strip().lstrip("v").split(".")[0])
    except (OSError, ValueError):
        return 0


def launch(dist, out, arm, jobs, modes, only):
    procs = []
    for i in range(jobs):
        d = os.path.join(out, "%s-%d" % (arm, i))
        os.makedirs(d, exist_ok=True)
        parts = "anchors,hard,back" + (",sidebar,search,shots" if i == 0 else "")
        cmd = ["node", SHARD, dist, d, "--shard=%d/%d" % (i, jobs), "--parts=" + parts, "--modes=" + modes]
        if only:
            cmd.append("--only=" + only)
        log = open(os.path.join(d, "log.txt"), "w")
        procs.append((subprocess.Popen(cmd, stdout=log, stderr=subprocess.STDOUT), d, log))
    return procs


def collect(procs):
    agg, errors, search, broken = collections.defaultdict(list), [], None, []
    for p, d, log in procs:
        p.wait()
        log.close()
        f = os.path.join(d, "results.json")
        if p.returncode or not os.path.isfile(f):
            broken.append(d)
            continue
        with open(f) as fh:
            r = json.load(fh)
        for mode, v in r["anchors"].items():
            agg["anchor:" + mode] += v
        agg["hard"] += r["hardLoad"]
        agg["back"] += r["back"]
        agg["sidebar"] += r["sidebar"]
        errors += r["errors"]
        search = r["search"] or search
    return agg, errors, search, broken


def key(x):
    return x.get("href", "") + "|" + x.get("src", x.get("from", ""))


def failed(x):
    return x["status"] not in ("ok", "link-not-rendered")


def report(name, agg, errors, search, broken):
    print("== %s" % name)
    for k, v in agg.items():
        print("  %-22s ok %d/%d" % (k, sum(x["status"] == "ok" for x in v),
                                    sum(x["status"] != "link-not-rendered" for x in v)))
    n = (search or {}).get("results", 0)
    print("  %-22s %s" % ("search", "%d results" % n if n else "FAILED %s" % search))
    print("  %-22s %d" % ("JS errors", len(errors)))
    for e in errors[:8]:
        print("    %s | %s" % (e["ctx"][:70], e["text"][:150]))
    for d in broken:
        print("  shard crashed: see %s/log.txt" % d)
    return not n


def show(x):
    keep = ("status", "src", "from", "href", "path", "hash", "before", "scrollY", "top", "navH", "after", "err")
    return {q: x[q] for q in keep if q in x}


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("dist", nargs="?", default=os.path.join(ROOT, "website", "src", ".vuepress", "dist"))
    ap.add_argument("--base")
    ap.add_argument("--jobs", type=int, default=7, help="browsers per dist (default 7)")
    ap.add_argument("--smooth", action="store_true")
    ap.add_argument("--only", help="space-separated hrefs to check, as /path#anchor")
    ap.add_argument("--out")
    a = ap.parse_args()

    browser = find_browser()
    if not browser:
        sys.exit("No Chrome or Chromium found: install one or point TA_BROWSER at it")
    if node_major() < 22:
        sys.exit("Node >= 22 is required (scripts/node_toolchain.py 22 supplies one)")
    arms = [("new", a.dist)] + ([("base", a.base)] if a.base else [])
    for _, d in arms:
        if not os.path.isfile(os.path.join(d, "index.html")):
            sys.exit("%s has no index.html: build it with pnpm docs:build in website/" % d)
    out = a.out or tempfile.mkdtemp(prefix="talib-website-check-")
    os.environ["TA_BROWSER"] = browser
    modes = "reduce,no-preference" if a.smooth else "reduce"

    running = {arm: launch(os.path.abspath(d), out, arm, a.jobs, modes, a.only) for arm, d in arms}
    res = {arm: collect(p) for arm, p in running.items()}

    bad = False
    for arm, d in arms:
        agg, errors, search, broken = res[arm]
        no_search = report("%s (%s)" % (arm, d), agg, errors, search, broken)
        bad |= bool(broken) or (arm == "new" and no_search)

    agg, errors = res["new"][0], res["new"][1]
    if a.base:
        bagg, berrors = res["base"][0], res["base"][1]
        for k in agg:
            was = {key(x): x for x in bagg.get(k, [])}
            worse = [x for x in agg[k] if failed(x) and key(x) in was and not failed(was[key(x)])]
            better = [x for x in agg[k] if not failed(x) and key(x) in was and failed(was[key(x)])]
            print("%s: worse on %d, better on %d" % (k, len(worse), len(better)))
            for x in worse[:6]:
                print("   new  %s\n   base %s" % (show(x), show(was[key(x)])))
            bad |= bool(worse) and k in GATING
        bad |= len(errors) > len(berrors)
    else:
        for k in GATING:
            for x in [x for x in agg.get(k, []) if failed(x)][:6]:
                print("%s FAIL %s" % (k, show(x)))
            bad |= any(failed(x) for x in agg.get(k, []))
        bad |= bool(errors)

    print("results and screenshots: %s" % out)
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
