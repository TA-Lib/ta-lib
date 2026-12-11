#!/usr/bin/env python3
"""Package gate for the TypeScript library: pack it, check what ships, then consume it.

  1. Pack. `scripts/build.py wasm` (cargo rebuilds bin/ta_lib.wasm only when
     its crate changed), `npm ci` in the tooling root when its lock stamp is
     stale, two `tsc` emits into an emptied library/dist (the JavaScript with
     removeComments, so only the one /*! licence notice stays; the declarations
     apart, with their TSDoc), scripts/ts_wasm_bytes.mjs for the engine's bytes
     module, then `npm pack`. Without --allow-dirty
     the library directory (test/ and dist/ aside) must match HEAD: a stray .ts
     under src/ compiles into dist/ and ships.

  2. Contents. The tarball holds exactly package.json, README.md, LICENSE and
     one .js plus one .d.ts per src/ module, a hand-written src/ .d.ts standing
     for a module the build writes; no packed .js holds a comment but the
     licence notice opening enums.js, which imports nothing, and none a class
     static block;
     every part of a function's .d.ts keeps its TSDoc and no routed one repeats it; LICENSE and README are
     byte-identical to their sources; the version is VERSION; every code
     `exports` subpath, and each condition nested in one, lists "types" first
     and "default" last, and each non-root one has a typesVersions entry naming
     its types; a file subpath
     ("./package.json") ships; every target ships, a pattern one for every
     function, and a null target excludes only under a pattern; "main" is the
     "." default and "react-native" the "." react-native one; every packed .js
     that hands the engine its bytes matches a sideEffects glob. For every
     function, each of its entries reaches by import, as Metro bundles, only
     its own half of the function (batch or stream), the halves of the
     functions that half calls, the shared runtime, and the engine only where
     its package entry has it: never a barrel, a whole function module, or the
     other half.
     No name tagged @internal in src/ appears in a packed .d.ts, as a member of
     its class's declaration, or among any subpath's runtime exports. Every
     declaration line, keyed by its name and not by the file it sits in, every
     name a subpath's types export, and every exports subpath, condition and
     target that ta_codegen/output/ts/PublicAPI.Shipped.txt records must still
     be packed.

  3. Consumer. scripts/ts_consumer_check/ installs the tarball into a throwaway
     project, type-checks a TypeScript caller against the packed declarations
     (skipLibCheck off, and the two checks `tsc --init` adds to `strict`),
     and loads every subpath by import and by require(), a pattern one for
     three functions, which fails on a top-level await anywhere in the graph.
     Both must export the same names and compute the same SMA, and a function
     entry its package entry's names less every other function's and its
     function's other half's. Then engine.mjs: in strict mode a
     call through the default entry must run in WASM, with the bits of
     ta-lib/js. Last, esbuild bundles four consumers for Node: through the
     default entry, and through ta-lib/abstract alone, a routed call with no
     ready() must run in WASM with no fall-through; the metafiles of the
     ta-lib/js and ta-lib/js/abstract bundles must name no engine module, not
     runtime/wasm.js and not the bytes. Then, for each engine-less condition
     (workerd, edge-light, react-native), a bundle of ta-lib and one of
     ta-lib/abstract, still for Node: each must load its plain entry and none of
     those modules, give the bits of ta-lib/js, and have ready() resolve to
     {engine: 'js', reason: 'unavailable'}. Last, with tree shaking off, as
     Metro bundles, five function entries (ta-lib/batch/sma for Node and under
     react-native among them) must each load the entry file their conditions
     pick, the engine only for Node, and run.

Run:  python3 scripts/ts_package_check.py [--allow-dirty] [--output DIR]
      python3 scripts/ts_package_check.py --write-api-snapshot

`--write-api-snapshot` records the packed declarations and exports map as the shipped API; the
publish runbook runs it once per publish.
"""

import argparse
import hashlib
import json
import os
import posixpath
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TS_REL = "ta_codegen/output/ts"
TS_ROOT = os.path.join(ROOT, TS_REL)
LIB_REL = TS_REL + "/library"
LIB_DIR = os.path.join(ROOT, LIB_REL)
# npm and the tools it installs are .cmd shims on Windows; subprocess does not
# resolve a bare name to one.
NPM = "npm.cmd" if os.name == "nt" else "npm"
TSC = os.path.join(TS_ROOT, "node_modules", ".bin", "tsc.cmd" if os.name == "nt" else "tsc")
ESBUILD = os.path.join(TS_ROOT, "node_modules", ".bin", "esbuild.cmd" if os.name == "nt" else "esbuild")
SRC_DIR = os.path.join(LIB_DIR, "src")
CONSUMER_DIR = os.path.join(ROOT, "scripts", "ts_consumer_check")
SNAPSHOT = os.path.join(TS_ROOT, "PublicAPI.Shipped.txt")
PATTERN_SAMPLES = ("sma", "acos", "htDcperiod")

PACKED_FROM = {
    "package/LICENSE": "LICENSE",
    "package/README.md": LIB_REL + "/README.md",
}

TOP_DECL = re.compile(
    r"^export\s+(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?"
    r"(?:function\*?|const|let|var|class|interface|type)\s+([A-Za-z_$][\w$]*)")
MEMBER_DECL = re.compile(
    r"^\s+(?:(?:public|protected|static|readonly|override|abstract|declare|get|set|async)\s+)*"
    r"([A-Za-z_$][\w$]*)\s*[?!]?\s*[:=(<;]")
CLASS_START = re.compile(r"^(?:export\s+)?(?:declare\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)")


def run(cmd, cwd=ROOT, capture=False):
    print("=== %s" % " ".join(cmd), flush=True)
    return subprocess.run(cmd, cwd=cwd, check=False, text=True,
                          stdout=subprocess.PIPE if capture else None,
                          stderr=subprocess.PIPE if capture else None)


def git(*args):
    return subprocess.run(["git", *args], cwd=ROOT, check=True,
                          capture_output=True, text=True).stdout


def version():
    with open(os.path.join(ROOT, "VERSION")) as f:
        return f.read().strip()


def function_stems():
    """The module stem of every function: what a pattern subpath's "*" stands for."""
    return [m.removeprefix("func/") for m in src_modules() if m.startswith("func/") and m.count("/") == 1]


def src_modules(suffix=".ts"):
    """Every src/ module, as its path relative to src/ without the suffix: the
    .ts sources, or with ".d.ts" the declarations of modules the build writes."""
    found = []
    for dirpath, _dirs, files in os.walk(SRC_DIR):
        for name in files:
            if name.endswith(suffix) and (suffix != ".ts" or not name.endswith(".d.ts")):
                rel = os.path.relpath(os.path.join(dirpath, name), SRC_DIR)
                found.append(rel[:-len(suffix)].replace(os.sep, "/"))
    return sorted(found)


def ensure_tooling():
    """`npm ci` unless node_modules/.ta-lock.sha256 holds the lockfile's SHA-256,
    the stamp `ta_codegen build` keeps."""
    with open(os.path.join(TS_ROOT, "package-lock.json"), "rb") as f:
        want = hashlib.sha256(f.read()).hexdigest()
    stamp = os.path.join(TS_ROOT, "node_modules", ".ta-lock.sha256")
    try:
        with open(stamp) as f:
            if f.read().strip() == want:
                return True
    except OSError:
        pass
    if run([NPM, "ci", "--no-audit", "--no-fund"], cwd=TS_ROOT).returncode:
        return False
    with open(stamp, "w") as f:
        f.write(want)
    return True


def pack(out_dir, allow_dirty):
    if not allow_dirty:
        stray = [line for line in git("status", "--porcelain", "--ignored",
                                      "--untracked-files=all", "--", LIB_REL).splitlines()
                 if not line[3:].startswith((LIB_REL + "/test/", LIB_REL + "/dist/"))]
        if stray:
            return ["the library directory differs from HEAD, and what differs would pack "
                    "(pass --allow-dirty to pack it anyway): %s" % ", ".join(stray[:10])]
    if run([sys.executable, os.path.join(ROOT, "scripts", "build.py"), "wasm"]).returncode:
        return ["scripts/build.py wasm failed, and the package ships bin/ta_lib.wasm; see its output above"]
    if not ensure_tooling():
        return ["npm ci failed in %s; see its output above" % TS_REL]
    shutil.rmtree(os.path.join(LIB_DIR, "dist"), ignore_errors=True)
    # As build-libraries emits it: the JavaScript without comments but the /*! licence,
    # the declarations apart so they keep their TSDoc.
    if run([TSC, "-p", LIB_DIR, "--removeComments", "--declaration", "false"]).returncode:
        return ["tsc failed on the library's JavaScript; see its output above"]
    if run([TSC, "-p", LIB_DIR, "--emitDeclarationOnly"]).returncode:
        return ["tsc failed on the library's declarations; see its output above"]
    if run(["node", os.path.join(ROOT, "scripts", "ts_dts_links.mjs"), LIB_DIR]).returncode:
        return ["the declarations' {@link}s do not all resolve; see its output above"]
    if run(["node", os.path.join(ROOT, "scripts", "ts_wasm_bytes.mjs"), LIB_DIR]).returncode:
        return ["the WASM engine's bytes module was not written; see its output above"]
    if run([NPM, "pack", "--pack-destination", out_dir], cwd=LIB_DIR).returncode:
        return ["npm pack failed; see its output above"]
    return []


def tarball_entries(path):
    with tarfile.open(path, "r:gz") as tar:
        return {m.name: tar.extractfile(m).read() for m in tar.getmembers() if m.isfile()}


STAR_EXPORT = re.compile(r"^export\s+\*\s+from\s+'(\.[^']*)\.ts';")


def internal_names():
    """({top-level name: module}, [(module, class, member)], failures) for every
    declaration whose doc comment carries @internal, except one whose name an
    `export * from` in its module supplies untagged: stripping it leaves that
    declaration, so the name is public."""
    tops, members, failures = {}, [], []
    stars, declared, tagged = {}, {}, []
    for module in src_modules():
        path = os.path.join(SRC_DIR, module + ".ts")
        with open(path, encoding="utf-8") as f:
            lines = f.read().splitlines()
        stars[module] = [os.path.normpath(os.path.join(os.path.dirname(module), m.group(1))).replace(os.sep, "/")
                         for m in map(STAR_EXPORT.match, lines) if m]
        declared[module] = {m.group(1) for m in map(TOP_DECL.match, lines) if m}
        cls = None
        i = 0
        while i < len(lines):
            line = lines[i]
            m = CLASS_START.match(line)
            if m:
                cls = m.group(1)
            elif line.startswith("}"):
                cls = None
            if line.lstrip().startswith("/**"):
                start = i
                while "*/" not in lines[i]:
                    i += 1
                block = "\n".join(lines[start:i + 1])
                if re.search(r"(?:^|[\s*])@internal\b", block):
                    j = i + 1
                    while j < len(lines) and not lines[j].strip():
                        j += 1
                    decl = lines[i].split("*/", 1)[1].strip() or (lines[j] if j < len(lines) else "")
                    top = TOP_DECL.match(decl)
                    reexport = re.match(r"^export\s+(?:type\s+)?\{([^}]*)\}", decl)
                    member = MEMBER_DECL.match(decl) if decl[:1].isspace() else None
                    if top:
                        tagged.append((top.group(1), module))
                    elif reexport:
                        for part in reexport.group(1).split(","):
                            if part.strip():
                                tops[part.split(" as ")[-1].strip()] = module
                    elif member and cls:
                        members.append((module, cls, member.group(1)))
                    elif not decl.startswith(("function ", "const ", "let ", "class ")):
                        failures.append("%s/src/%s.ts:%d: cannot read the declaration "
                                        "@internal tags: %r" % (LIB_REL, module, j + 1, decl))
            i += 1
    internal = set(tagged) | {(n, m) for n, m in tops.items()}
    for name, module in tagged:
        if not any(name in declared.get(t, ()) and (name, t) not in internal for t in stars[module]):
            tops[name] = module
    return tops, members, failures


def class_body(dts, cls):
    m = re.search(r"^(?:export\s+)?declare\s+(?:abstract\s+)?class\s+%s\b.*?^}" % re.escape(cls),
                  dts, re.S | re.M)
    return m.group(0) if m else ""


TOP_DECLARATION = re.compile(r"^(?:export\s+)?(?:declare\s+)?(?:abstract\s+)?"
                             r"(function|class|interface|type|const|let|var|enum|namespace)\s+([\w$]+)")


def dts_text(entries, name):
    return re.sub(r"/\*.*?\*/", "", entries[name].decode("utf-8"), flags=re.S)


def declarations(entries):
    """{"decl <kind> <name>": the lines of its declarations in every packed .d.ts},
    comments and blank lines dropped. The module a declaration sits in is not
    API, so the key holds no path; what each subpath exports is exported_names()."""
    out = {}
    for name in sorted(n for n in entries if n.endswith(".d.ts")):
        key = None
        for line in dts_text(entries, name).splitlines():
            if not line.strip() or line.lstrip().startswith("//"):
                continue
            if not line[0].isspace() and not line.startswith(("}", ")", "]")):
                m = TOP_DECLARATION.match(line)
                key = "decl %s %s" % m.groups() if m else None
            if key:
                out.setdefault(key, []).append(line.rstrip())
    return out


def dts_names(entries, path, seen=frozenset()):
    """The names packed .d.ts `path` exports, its re-exports followed."""
    if path in seen or "package/" + path not in entries:
        return set()
    text = dts_text(entries, "package/" + path)
    names = {m.group(2) for m in re.finditer(r"^(export\s+(?:declare\s+)?(?:abstract\s+)?"
                                              r"(?:function|class|interface|type|const|let|var|enum|namespace)\s+)([\w$]+)",
                                              text, re.M)}
    for listed in re.findall(r"^export\s+(?:type\s+)?\{([^}]*)\}", text, re.M):
        names |= {n.split(" as ")[-1].strip() for n in listed.split(",") if n.strip()}
    for target in re.findall(r"^export\s+\*\s+from\s+'([^']+)'", text, re.M):
        resolved = posixpath.normpath(posixpath.join(posixpath.dirname(path), target))
        declared = re.sub(r"\.[jt]s$", ".d.ts", resolved)
        if "package/" + declared not in entries:
            raise SystemExit("%s re-exports %s, which is not packed" % (path, target))
        names |= dts_names(entries, declared, seen | {path})
    return names


def exported_names(entries):
    """{"names <subpath>": the names its "types" exports}; a pattern subpath's
    lines are each function's own names after one line of those every
    function's entry shares."""
    out = {}
    for subpath, target in json.loads(entries["package/package.json"]).get("exports", {}).items():
        types = target.get("types") if isinstance(target, dict) else None
        if not types:
            continue
        path = types.removeprefix("./")
        if "*" not in path:
            out["names %s" % subpath] = sorted(dts_names(entries, path))
            continue
        per_stem = {stem: dts_names(entries, path.replace("*", stem)) for stem in function_stems_in(entries, path)}
        common = set.intersection(*per_stem.values()) if per_stem else set()
        out["names %s" % subpath] = ["* " + " ".join(sorted(common))] + [
            "%s %s" % (stem, " ".join(sorted(names - common))) for stem, names in sorted(per_stem.items())]
    return out


def function_stems_in(entries, pattern):
    """The stems a packed pattern path matches."""
    head, tail = ("package/" + pattern).split("*", 1)
    return [e[len(head):-len(tail)] for e in entries
            if e.startswith(head) and e.endswith(tail) and "/" not in e[len(head):-len(tail)]]


def side_effects_pattern(glob):
    """A sideEffects glob as webpack reads it: `*` stays within one path
    segment, `**` crosses them, and a glob with no `/` matches at any depth."""
    if "/" not in glob:
        glob = "**/" + glob
    out = ""
    for part in re.split(r"(\*\*/?|\*)", glob):
        out += {"**/": "(?:.*/)?", "**": ".*", "*": "[^/]*"}.get(part, re.escape(part))
    return out


EXPORTS_SECTION = "package/package.json exports"


def exports_lines(entries):
    """Each exports subpath, condition chain and target, one per line, so a
    renamed subpath or a dropped condition fails the snapshot like a removed
    declaration does."""
    lines = []
    todo = list(json.loads(entries["package/package.json"]).get("exports", {}).items())
    while todo:
        where, target = todo.pop(0)
        if isinstance(target, dict):
            todo[:0] = [("%s %s" % (where, c), t) for c, t in target.items()]
        else:
            lines.append("%s -> %s" % (where, json.dumps(target) if target is None else target))
    return lines


def shipped_api(entries):
    return {**declarations(entries), **exported_names(entries), EXPORTS_SECTION: exports_lines(entries)}


def write_snapshot(entries):
    with open(SNAPSHOT, "w", encoding="utf-8", newline="\n") as f:
        for name, lines in shipped_api(entries).items():
            f.write("// %s\n" % name)
            for line in lines:
                f.write(line + "\n")
    print("Wrote %s" % os.path.relpath(SNAPSHOT, ROOT))


def snapshot_failures(entries):
    if not os.path.exists(SNAPSHOT):
        return ["API snapshot: %s is missing; restore it from git"
                % os.path.relpath(SNAPSHOT, ROOT)]
    shipped, section = {}, None
    with open(SNAPSHOT, encoding="utf-8") as f:
        for line in f.read().splitlines():
            if line.startswith("// "):
                section = line[3:]
                shipped[section] = []
            elif section is not None:
                shipped[section].append(line)
    current = shipped_api(entries)
    failures = []
    for name, lines in shipped.items():
        if name not in current:
            failures.append("%s shipped in the last publish and is no longer packed" % name)
            continue
        remaining = list(current[name])
        missing = []
        for line in lines:
            if line in remaining:
                remaining.remove(line)
            else:
                missing.append(line.strip())
        if missing:
            failures.append("%s no longer declares what shipped: %s"
                            % (name, "; ".join(missing[:10])))
    if failures:
        failures.append("Restore what shipped, or, if the break is intended, delete its lines from %s"
                        ", with VERSION a MINOR above the last publish" % os.path.relpath(SNAPSHOT, ROOT))
    return failures


def check_package(out_dir, ver, diff_snapshot):
    produced = [n for n in os.listdir(out_dir) if n.endswith(".tgz")]
    if len(produced) != 1:
        return ["expected exactly one .tgz in %s, found %s" % (out_dir, produced or "nothing")], None
    entries = tarball_entries(os.path.join(out_dir, produced[0]))

    failures = []
    expected = {"package/package.json", *PACKED_FROM}
    for module in src_modules() + src_modules(".d.ts"):
        expected |= {"package/dist/%s.js" % module, "package/dist/%s.d.ts" % module}
    missing = sorted(expected - set(entries))
    extra = sorted(set(entries) - expected)
    if missing:
        failures.append("the tarball is missing %s" % ", ".join(missing[:20]))
    if extra:
        failures.append("the tarball carries unexpected %s" % ", ".join(extra[:20]))
    if failures:
        return failures, None

    for entry, source in PACKED_FROM.items():
        with open(os.path.join(ROOT, source), "rb") as f:
            if entries[entry] != f.read():
                failures.append("the packed %s differs from %s" % (entry[len("package/"):], source))

    manifest = json.loads(entries["package/package.json"])
    if manifest.get("version") != ver:
        failures.append("the packed version is %r, VERSION is %r" % (manifest.get("version"), ver))
    exports = manifest.get("exports")
    if not isinstance(exports, dict) or "." not in exports:
        return failures + ["the packed package.json has no exports \".\" entry"], None
    for subpath, conditions in exports.items():
        if conditions is None:
            # An exclusion: only under a pattern that would otherwise publish a directory.
            if "*" not in subpath:
                failures.append("exports %r is null outside a pattern" % subpath)
            continue
        if isinstance(conditions, str):
            # The one file subpath: consume() loads it as JSON.
            if subpath != "./package.json" or conditions != "./package.json":
                failures.append("exports %r is the file %s; only \"./package.json\" may be a file subpath"
                                % (subpath, conditions))
            elif "package/package.json" not in entries:
                failures.append("exports %r points at %s, which is not packed" % (subpath, conditions))
            continue
        branches = [(subpath, conditions)]
        while branches:
            where, branch = branches.pop(0)
            keys = list(branch) if isinstance(branch, dict) else []
            if not keys or keys[0] != "types" or keys[-1] != "default":
                failures.append("exports %r lists %s; \"types\" must come first and \"default\" last"
                                % (where, keys))
            for condition, target in (branch.items() if isinstance(branch, dict) else []):
                if isinstance(target, dict):
                    branches.append(("%s.%s" % (where, condition), target))
                else:
                    stems = function_stems() if "*" in target else [""]
                    unpacked = [stem for stem in stems
                                if "package/" + target.removeprefix("./").replace("*", stem) not in entries]
                    if unpacked:
                        failures.append("exports %r points at %s, which is not packed%s"
                                        % (where, target, " for " + ", ".join(unpacked[:5]) if "*" in target else ""))
    # For a resolver that ignores "exports".
    if not isinstance(exports["."], dict) or manifest.get("main") != exports["."].get("default"):
        failures.append("the packed package.json \"main\" (%r) is not the \".\" default entry"
                        % manifest.get("main"))
    # Metro with package exports off reads this field, and otherwise "main".
    native = exports["."].get("react-native") if isinstance(exports["."], dict) else None
    if not isinstance(native, dict) or manifest.get("react-native") != native.get("default"):
        failures.append("the packed package.json \"react-native\" (%r) is not the \".\" react-native entry"
                        % manifest.get("react-native"))
    types = manifest.get("types")
    if not types or "package/" + types.removeprefix("./") not in entries:
        failures.append("the packed package.json \"types\" (%r) is not packed" % types)
    # moduleResolution node10 (TS 5.x's default under module commonjs) ignores "exports":
    # a subpath without this mapping still runs, but its import fails to type-check.
    mapped = (manifest.get("typesVersions") or {}).get("*") or {}
    for subpath, conditions in exports.items():
        if subpath == "." or not isinstance(conditions, dict):
            continue
        want = [conditions.get("types")]
        if mapped.get(subpath.removeprefix("./")) != want:
            failures.append("exports %r has no typesVersions \"*\" entry naming %s"
                            % (subpath, " then ".join(map(str, want))))

    # A bundler drops a module marked free of side effects whose exports are
    # all re-exported, and with it the engine's bytes.
    effects = [g.removeprefix("./") for g in manifest.get("sideEffects") or []]
    providers = [e for e, data in entries.items() if e.endswith(".js")
                 and re.search(rb"^\s*provideWasmBytes\(", data, re.M)]
    if not providers:
        failures.append("no packed .js calls provideWasmBytes(, so the sideEffects check checked nothing")
    unnamed = [e.removeprefix("package/") for e in providers
               if not any(re.fullmatch(side_effects_pattern(g), e.removeprefix("package/")) for g in effects)]
    if unnamed:
        failures.append("%d packed modules hand the engine its bytes and no sideEffects glob names them: %s"
                        % (len(unnamed), ", ".join(unnamed[:3])))

    failures += dist_comment_failures(entries)
    failures += static_block_failures(entries)
    failures += function_entry_failures(entries)

    tops, members, parse_failures = internal_names()
    failures += parse_failures
    if not tops:
        failures.append("no exported declaration in %s/src carries @internal, so the leak "
                        "check below checked nothing; its parser no longer matches" % LIB_REL)
    dts = {n: dts_text(entries, n) for n in entries if n.endswith(".d.ts")}
    for name, module in sorted(tops.items()):
        leaks = sorted(n for n, text in dts.items() if re.search(r"(?<![\w$])%s(?![\w$])"
                                                                % re.escape(name), text))
        if leaks:
            failures.append("@internal %s (src/%s.ts) appears in %s"
                            % (name, module, ", ".join(leaks[:5])))
    for module, cls, member in members:
        body = class_body(dts.get("package/dist/%s.d.ts" % module, ""), cls)
        if re.search(r"^\s+(?:(?:readonly|static|protected|public|abstract|override|get|set)\s+)*"
                     r"%s\s*[?!]?\s*[:(<]" % re.escape(member), body, re.M):
            failures.append("@internal %s.%s (src/%s.ts) is declared in dist/%s.d.ts"
                            % (cls, member, module, module))
    print("--- @internal declarations checked: %d exported, %d members" % (len(tops), len(members)))

    if diff_snapshot:
        failures += snapshot_failures(entries)
    return failures, (manifest, entries, tops)


# Every entry loads it, and it imports nothing, so Metro keeps its notice.
LICENCE_NOTICE = "package/dist/enums.js"


def dist_comment_failures(entries):
    """The two emits' proof over the packed dist: no .js holds a comment but the one
    licence notice, which opens enums.js; every part of a function's .d.ts
    keeps its TSDoc."""
    js = sorted(e for e in entries if e.startswith("package/dist/") and e.endswith(".js"))
    dts = sorted(e for e in entries if re.match(r"package/dist/func/[a-z]+/[^/]+\.d\.ts$", e))
    routed = [e for e in entries if e.startswith("package/dist/engine/func/") and e.endswith(".d.ts")]
    bad = [e for e in js
           if entries[e].count(b"/*") != (e == LICENCE_NOTICE)
           or (e == LICENCE_NOTICE and (not entries[e].startswith(b"/*! TA-Lib | Copyright")
                                        or b"import " in entries[e]))
           or any(line.lstrip().startswith(b"//") for line in entries[e].splitlines())]
    bad += [e for e in dts if b"/**" not in entries[e]]
    bad += [e for e in routed if b"/**" in entries[e]]
    failures = []
    if LICENCE_NOTICE not in entries:
        failures.append("%s, which carries the licence notice, is not packed" % LICENCE_NOTICE[len("package/"):])
    if bad:
        failures.append("JavaScript with a comment beyond the licence notice, a function's .d.ts without TSDoc, "
                        "or a routed .d.ts repeating it: %s"
                        % ", ".join(e[len("package/"):] for e in bad[:10]))
    if len(routed) < 200 or len(dts) < 600:
        failures.append("only %d routed .d.ts in dist/engine/func/ and %d in dist/func/*/" % (len(routed), len(dts)))
    print("--- comments checked: %d .js hold none but the licence notice, %d function .d.ts keep their TSDoc, "
          "%d routed .d.ts hold none"
          % (len(js) - sum(e in bad for e in js), len(dts) - sum(e in bad for e in dts),
             len(routed) - sum(e in bad for e in routed)))
    return failures


STATIC_BLOCK = re.compile(rb"^\s*static\s*\{", re.M)


def static_block_failures(entries):
    bad = sorted(e for e in entries if e.startswith("package/dist/") and e.endswith(".js")
                 and STATIC_BLOCK.search(entries[e]))
    if bad:
        return ["a class static block, which Metro's stock Babel preset rejects, in %s"
                % ", ".join(e[len("package/"):] for e in bad[:10])]
    return []


def install(tarball, project):
    """npm's exit code for installing `tarball` into the project directory `project`."""
    return run([NPM, "install", "--no-audit", "--no-fund", "--ignore-scripts",
                os.path.abspath(tarball)], cwd=project).returncode


def consume(out_dir, manifest, tops):
    tarball = os.path.join(out_dir, [n for n in os.listdir(out_dir) if n.endswith(".tgz")][0])
    name = manifest["name"]
    # The loaders import the code subpaths; "./package.json" loads as a consumer loads
    # JSON: require(), and import with the json attribute.
    # A pattern subpath loads for a routed function, an unrouted one and a
    # camelCase stem; each must export its package entry's names, less every
    # other function's.
    code, narrowed = [], {}
    for s, c in manifest["exports"].items():
        if not isinstance(c, dict):
            continue
        for stem in PATTERN_SAMPLES if "*" in s else [None]:
            code.append(s.replace("*", stem) if stem else s)
            if stem:
                narrowed[code[-1]] = (stem, s)
    files = [s for s, c in manifest["exports"].items() if isinstance(c, str)]
    specs = [name if s == "." else name + s.removeprefix(".") for s in code]
    work = tempfile.mkdtemp(prefix="talib-ts-consumer-")
    try:
        for entry in os.listdir(CONSUMER_DIR):
            shutil.copy(os.path.join(CONSUMER_DIR, entry), work)
        if install(tarball, work):
            return ["the consumer could not install %s" % os.path.basename(tarball)]
        if run([TSC, "-p", work]).returncode:
            return ["a TypeScript consumer does not type-check against the packed declarations"]
        results = {}
        for loader in ("import.mjs", "require.cjs"):
            r = run(["node", loader, *specs], cwd=work, capture=True)
            if r.returncode:
                return ["%s failed to load %s:\n%s" % (loader, ", ".join(specs), r.stderr.strip())]
            try:
                results[loader] = json.loads(r.stdout.strip().splitlines()[-1])
            except (ValueError, IndexError):
                return ["%s printed no result: %r" % (loader, r.stdout)]
        if results["import.mjs"] != results["require.cjs"]:
            return ["import and require() disagree: %r vs %r"
                    % (results["import.mjs"], results["require.cjs"])]
        r = run(["node", "engine.mjs"], cwd=work, capture=True)
        if r.returncode:
            return ["engine.mjs: a strict-mode call through the default entry did not run in WASM "
                    "with the bits of ta-lib/js:\n%s%s" % (r.stdout, r.stderr.strip())]
        print("--- %s" % r.stdout.strip().splitlines()[-1])
        failures = bundles(work)
        if failures:
            return failures
        got = results["import.mjs"]
        for s in files:
            spec = name + s.removeprefix(".")
            want = manifest["version"]
            probes = (("require()", ["node", "-e", "console.log(require(%r).version)" % spec]),
                      ("import", ["node", "--input-type=module", "-e",
                                  "const m = await import(%r, { with: { type: 'json' } }); console.log(m.default.version)" % spec]))
            for label, cmd in probes:
                r = run(cmd, cwd=work, capture=True)
                if r.returncode or r.stdout.strip() != want:
                    failures.append("%s by %s gave %r, not the packed version %r" % (spec, label, r.stdout.strip(), want))
        if got["sma"] != [2, 8, 2, 3, 4, 5, 6, 7, 8, 9]:
            failures.append("the consumer's SMA(3) over 1..10 is %r" % got["sma"])
        for spec, keys in got["exports"].items():
            leaked = sorted(set(keys) & set(tops))
            if leaked:
                failures.append("%s exports @internal %s at run time" % (spec, ", ".join(leaked[:10])))
            if not keys:
                failures.append("%s exports nothing" % spec)
        for subpath, (stem, pattern) in narrowed.items():
            keys = set(got["exports"][name + subpath.removeprefix(".")])
            if pattern not in TIERS:
                failures.append("exports %r is a pattern this gate has no package entry for" % pattern)
                continue
            want = barrel_names(*TIERS[pattern], stem)
            if keys != want:
                failures.append("%s%s exports %s, its package entry's shared names and %s's half would be %s: "
                                "missing %s, extra %s" % (name, subpath.removeprefix("."), len(keys), stem, len(want),
                                                          sorted(want - keys)[:5], sorted(keys - want)[:5]))
        print("--- consumer loaded %s by import and require(); %s as JSON" % (", ".join(specs), ", ".join(name + s.removeprefix(".") for s in files) or "no file subpath"))
        return failures
    finally:
        shutil.rmtree(work, ignore_errors=True)


def bundles(work):
    if not os.path.exists(ESBUILD):
        return ["no esbuild at %s after npm ci in %s" % (ESBUILD, TS_REL)]
    for consumer, out in (("bundle_node.mjs", "node.mjs"), ("bundle_abstract.mjs", "abstract.mjs")):
        if run([ESBUILD, consumer, "--bundle", "--format=esm", "--platform=node",
                "--outfile=bundled/%s" % out, "--log-level=warning"], cwd=work).returncode:
            return ["esbuild could not bundle %s for Node; see its output above" % consumer]
        r = run(["node", os.path.join("bundled", out)], cwd=work, capture=True)
        if r.returncode:
            return ["%s, bundled for Node: a routed call did not run in WASM:\n%s%s"
                    % (consumer, r.stdout, r.stderr.strip())]
        print("--- %s" % r.stdout.strip().splitlines()[-1])
    for consumer, spec, forbidden in (
            ("bundle_js.mjs", "ta-lib/js", ("/runtime/wasmBytes.js", "/runtime/wasm.js")),
            ("bundle_js_abstract.mjs", "ta-lib/js/abstract", ("/runtime/wasmBytes.js", "/runtime/wasm.js"))):
        meta = os.path.join("bundled", consumer.replace(".mjs", ".meta.json"))
        if run([ESBUILD, consumer, "--bundle", "--format=esm", "--platform=node",
                "--outfile=bundled/%s" % consumer, "--metafile=%s" % meta, "--log-level=warning"],
               cwd=work).returncode:
            return ["esbuild could not bundle %s for Node; see its output above" % consumer]
        with open(os.path.join(work, meta)) as f:
            inputs = json.load(f)["inputs"]
        if not any("/dist/abstract/" in i or "/dist/func/" in i for i in inputs):
            return ["the metafile of %s names no module of the package, so the check below "
                    "checked nothing: %s" % (consumer, sorted(inputs)[:5])]
        engine = sorted(i for i in inputs if "/dist/engine/" in i or i.endswith(forbidden))
        if engine:
            return ["a Node bundle of %s loads %s" % (spec, ", ".join(engine[:3]))]
        print("--- %s: a Node bundle of %s loads none of the engine's modules (%s)"
              % (consumer, spec, ", ".join(["dist/engine/"] + [f.lstrip("/") for f in forbidden])))
    return plain_bundles(work) + function_bundles(work)


# Per pattern subpath: the source barrel of the package entry it narrows, as
# loaded under Node, and the parts of a function module it keeps.
TIERS = {
    "./js/batch/*": ("index.ts", {"shared", "batch"}),
    "./js/stream/*": ("index.ts", {"shared", "stream"}),
    "./batch/*": ("engine/index.ts", {"shared", "batch"}),
    "./stream/*": ("index.ts", {"shared", "stream"}),
}


def barrel_names(barrel, parts, stem):
    """The run-time names `barrel` exports, less those of every function but `stem`
    and those of its parts not in `parts`; a routed module holds shared and batch."""
    with open(os.path.join(SRC_DIR, barrel)) as f:
        text = f.read()
    names = set()
    for listed, module in re.findall(r"^export \{ ([^}]*) \} from '([^']*)';$", text, re.M):
        own = re.search(r"/func/(?:(shared|batch|stream)/)?([\w$]+)\.ts$", module)
        if not own or (own.group(2) == stem and (own.group(1) or "batch") in parts):
            names |= {n.strip() for n in listed.split(",")}
    return names


IMPORT = re.compile(rb"""(?:\bfrom\s*|\bimport\s*\(?\s*)['"](\.{1,2}/[^'"]+)['"]""")
ENGINE = re.compile(r"engine/|runtime/wasm\.js$|runtime/wasmBytes\.js$")
BARREL = re.compile(r"^(?:index\.js|engine/(?:index|plain|node)\.js|abstract/.*|func/[^/]+\.js)$")


def dist_closure(entries, start):
    """Every packed dist module `start` reaches by a static or dynamic relative
    import: what a bundler that keeps whole modules, as Metro does, bundles."""
    seen, todo = set(), [start]
    while todo:
        module = todo.pop()
        if module in seen:
            continue
        seen.add(module)
        for rel in IMPORT.findall(entries.get("package/dist/" + module, b"")):
            todo.append(posixpath.normpath(posixpath.join(posixpath.dirname(module), rel.decode())))
    return seen


def function_entry_failures(entries):
    """Each function entry's import closure, for every function: its own half of
    its own function, the halves of the functions that half calls, the shared
    runtime, and the engine only where its package entry has it; never a barrel,
    a whole function module, or the other half of its own function."""
    failures, checked = [], 0
    for stem in function_stems():
        routed = "package/dist/engine/func/%s.js" % stem in entries
        for entry, tier, engine in (("js/batch", "batch", None), ("js/stream", "stream", None),
                                    ("batch/plain", "batch", False), ("batch/index", "batch", True),
                                    ("batch/node", "batch", True)):
            start = "%s/%s.js" % (entry, stem)
            if "package/dist/" + start not in entries:
                continue
            closure = dist_closure(entries, start)
            other = "stream" if tier == "batch" else "batch"
            required = {start, "func/shared/%s.js" % stem, "func/%s/%s.js" % (tier, stem)}
            if engine and routed:
                required |= {"engine/func/%s.js" % stem, "runtime/wasm.js"}
            if entry == "batch/node":
                required |= {"runtime/wasmBytes.js"}
            if engine is False:
                required |= {"runtime/plain.js"}
            stray = sorted(m for m in closure if (
                BARREL.search(m) or (not engine and ENGINE.search(m))
                or (m == "runtime/plain.js" and engine is not False)
                or m == "func/%s/%s.js" % (other, stem)
                or (tier == "batch" and m.startswith("func/stream/"))
                or "package/dist/" + m not in entries))
            missing = sorted(required - closure)
            if entry == "batch/node" and not re.search(rb"^\s*provideWasmBytes\(", entries["package/dist/" + start], re.M):
                missing.append("its provideWasmBytes() call")
            if stray or missing:
                failures.append("%s reaches %s" % (start, "; ".join(filter(None, (
                    stray and "beyond its half: " + ", ".join(stray[:5]), missing and "without " + ", ".join(missing))))))
            checked += 1
    if checked < 1000:
        failures.append("only %d function entries had their imports checked" % checked)
    print("--- imports checked: %d function entries reach only their half, the runtime and the engine where due"
          % checked)
    return failures


def function_bundles(work):
    """The function entries through the package's own resolution: with tree
    shaking off, as Metro bundles, each loads its entry file, the engine only
    where its package entry has it, and runs."""
    failures = []
    for n, (spec, flags, entry, name, engine) in enumerate((
            ("ta-lib/js/batch/sma", [], "js/batch/sma", "sma", False),
            ("ta-lib/js/stream/macd", [], "js/stream/macd", "macdOpenAndFill", False),
            ("ta-lib/stream/sma", [], "js/stream/sma", "smaOpenAndFill", False),
            ("ta-lib/batch/sma", [], "batch/node/sma", "sma", True),
            ("ta-lib/batch/sma", ["--conditions=react-native"], "batch/plain/sma", "sma", False))):
        where = " ".join([spec] + flags)
        label = "fn-%d" % n
        with open(os.path.join(work, label + ".mjs"), "w") as f:
            f.write("import { %s as f } from %r;\n"
                    "const r = f(Float64Array.from({ length: 60 }, (_, i) => 1 + i), {});\n"
                    "console.log(r.begIdx);\n" % (name, spec))
        out, meta = "bundled/%s.mjs" % label, "bundled/%s.meta.json" % label
        if run([ESBUILD, label + ".mjs", "--bundle", "--tree-shaking=false", "--format=esm", "--platform=node",
                *flags, "--outfile=" + out, "--metafile=" + meta, "--log-level=warning"], cwd=work).returncode:
            failures.append("esbuild could not bundle %s; see its output above" % where)
            continue
        with open(os.path.join(work, meta)) as f:
            loaded = {i.split("/ta-lib/dist/", 1)[1] for i in json.load(f)["inputs"] if "/ta-lib/dist/" in i}
        wrong = [m for m in ("runtime/wasm.js", "runtime/wasmBytes.js") if (m in loaded) != engine]
        if entry + ".js" not in loaded or wrong:
            failures.append("a bundle of %s loads %s" % (where, "; ".join(filter(None, (
                entry + ".js" not in loaded and "not " + entry + ".js",
                wrong and ("without " if engine else "") + ", ".join(wrong))))))
            continue
        r = run(["node", out], cwd=work, capture=True)
        if r.returncode or not r.stdout.strip().isdigit():
            failures.append("a bundle of %s, run, gave %r%s" % (where, r.stdout.strip(), r.stderr.strip()))
        else:
            print("--- %s, tree shaking off: %s, %s the engine, %d package modules"
                  % (where, entry, "with" if engine else "without", len(loaded)))
    return failures


def plain_bundles(work):
    """--platform=node also sets the node condition, so a plain entry is loaded
    only if its condition precedes node in the subpath."""
    failures = []
    for condition in ("workerd", "edge-light", "react-native"):
        for consumer, spec, plain in (("bundle_plain.mjs", "ta-lib", "/dist/engine/plain.js"),
                                      ("bundle_plain_abstract.mjs", "ta-lib/abstract", "/dist/abstract/plain.js")):
            where = "%s under --conditions=%s" % (spec, condition)
            out = "bundled/%s-%s" % (condition, consumer)
            meta = out.replace(".mjs", ".meta.json")
            if run([ESBUILD, consumer, "--bundle", "--format=esm", "--platform=node",
                    "--conditions=" + condition, "--outfile=" + out, "--metafile=" + meta,
                    "--log-level=warning"], cwd=work).returncode:
                failures.append("esbuild could not bundle %s; see its output above" % where)
                continue
            with open(os.path.join(work, meta)) as f:
                inputs = json.load(f)["inputs"]
            if not any(i.endswith(plain) for i in inputs):
                failures.append("a bundle of %s does not load %s" % (where, plain.lstrip("/")))
            engine = sorted(i for i in inputs if ("/dist/engine/" in i and not i.endswith("/dist/engine/plain.js"))
                            or i.endswith(("/runtime/wasm.js", "/runtime/wasmBytes.js")))
            if engine:
                failures.append("a bundle of %s loads %s" % (where, ", ".join(engine[:3])))
            r = run(["node", out], cwd=work, capture=True)
            if r.returncode:
                failures.append("a bundle of %s, run:\n%s%s" % (where, r.stdout, r.stderr.strip()))
            elif not engine:
                print("--- %s: %s" % (where, r.stdout.strip().splitlines()[-1]))
    return failures


def main():
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--allow-dirty", action="store_true",
                        help="pack a library directory with local edits or stray files")
    parser.add_argument("--output", help="pack into this new or empty directory and keep it")
    parser.add_argument("--write-api-snapshot", action="store_true",
                        help="record the packed declarations in %s" % os.path.relpath(SNAPSHOT, ROOT))
    parser.add_argument("--install", nargs=2, metavar=("TARBALL", "PROJECT"),
                        help="only install TARBALL into the project directory PROJECT, as the consumer step does")
    args = parser.parse_args()
    if args.install:
        return install(*args.install)

    for tool in ("node", "npm"):
        if not shutil.which(tool):
            print("\n=== PACKAGE GATE FAILED ===\n  no %s on PATH" % tool)
            return 1
    node_version = subprocess.run(["node", "--version"], capture_output=True, text=True).stdout.strip()
    ver = version()
    print("--- TypeScript package %s, Node %s" % (ver, node_version))

    out_dir = os.path.abspath(args.output) if args.output else tempfile.mkdtemp(prefix="talib-ts-pack-")
    if os.path.isdir(out_dir) and os.listdir(out_dir):
        print("\n=== PACKAGE GATE FAILED ===\n  %s is not empty" % out_dir)
        return 1
    os.makedirs(out_dir, exist_ok=True)
    try:
        failures = pack(out_dir, args.allow_dirty)
        checked = None
        if not failures:
            failures, checked = check_package(out_dir, ver, not args.write_api_snapshot)
        if checked and args.write_api_snapshot:
            write_snapshot(checked[1])
        if checked and not failures:
            failures = consume(out_dir, checked[0], checked[2])
    finally:
        if not args.output:
            shutil.rmtree(out_dir, ignore_errors=True)

    if failures:
        print("\n=== PACKAGE GATE FAILED ===")
        for failure in failures:
            print("  " + failure)
        return 1
    print("\n=== PACKAGE GATE PASSED ===")
    return 0


if __name__ == "__main__":
    sys.exit(main())
