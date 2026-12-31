#!/usr/bin/env python3
"""Package gate for the TypeScript library: pack it, check what ships, then consume it.

  1. Pack. `scripts/build.py wasm` (cargo rebuilds bin/ta_lib.wasm only when
     its crate changed), `npm ci` in the tooling root when its lock stamp is
     stale, two `tsc` emits into an emptied library/dist (the JavaScript with
     removeComments, so only the one /*! licence notice stays; the declarations
     apart, with their TSDoc), scripts/ts_wasm_bytes.mjs for the engine's bytes
     module, scripts/ts_node_bundles.mjs for dist/node/, then `npm pack`. Without --allow-dirty
     the library directory (test/ and dist/ aside) must match HEAD: a stray .ts
     under src/ compiles into dist/ and ships.

  2. Contents. The tarball holds exactly package.json, README.md, LICENSE and
     one .js plus one .d.ts per src/ module, a hand-written src/ .d.ts standing
     for a module the build writes, and dist/node/: the bundles `exports` names
     and the chunks they reach, which import nothing else but enums.js and
     runtime/, the modules every entry must share; no packed .js holds a comment but the
     licence notice opening enums.js, which imports nothing, and none a class
     static block;
     every part of a function's .d.ts keeps its TSDoc and no routed one repeats it; LICENSE and README are
     byte-identical to their sources; the version is VERSION; every code
     `exports` subpath, and each condition nested in one, lists "types" first
     and "default" last, and each non-root one has a typesVersions entry naming
     its types; a file subpath
     ("./package.json") ships; every target ships, a pattern one for every
     function, and a null target excludes only under a pattern; "main" is the
     "." default, "types" the "." types and "react-native" the "."
     react-native one; every packed .js that hands the engine its bytes
     matches a sideEffects glob. For every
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
     be packed. Its first line pins the publish it records: `npm pack` fetches
     that tarball, whose sha512 must match, and only its .d.ts and package.json
     are read; nothing but that pin line may precede the first section. For
     every code subpath, a pattern one for every function, and each file a
     "types" names at any depth of its conditions, each exported value and the
     whole module the packed one exports must type-check where the published
     one's type is expected, an enum's appended members aside. A name listed
     under `// breaks accepted since the last publish` may fail that, and must,
     and VERSION must then be a MINOR
     above the pinned version, as it must when the snapshot's sections differ
     from the publish's. Two breaks planted in copies of the declarations, a
     required option and a narrowed stream-method parameter, must each fail
     it, the first also with every name it breaks, or just one, left out of
     the name lists.

  3. Consumer. scripts/ts_consumer_check/ installs the tarball into a throwaway
     project, type-checks a TypeScript caller against the packed declarations
     (skipLibCheck off, and the two checks `tsc --init` adds to `strict`),
     and loads every subpath by import and by require(), a pattern one for
     three functions, which fails on a top-level await anywhere in the graph.
     Both must export the same names and compute the same SMA, and a function
     entry its package entry's names less every other function's and its
     function's other half's. Then engine.mjs: in strict mode a
     call through the default entry must run in WASM, with the bits of
     ta-lib/js. core.mjs: both Abstract API entries load from dist/node/, and a Core built through any entry, by import or by require(), is accepted
     by every other. Last, esbuild bundles four consumers for Node: through the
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

`--write-api-snapshot` records as the shipped API the declarations and exports map of the
published tarball of VERSION, fetched from the registry and pinned to its sha512, so that
version must be published; the accepted breaks are dropped. The publish runbook runs it right
after each publish.
"""

import argparse
import base64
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
    if run(["node", os.path.join(ROOT, "scripts", "ts_node_bundles.mjs"), LIB_DIR]).returncode:
        return ["the Abstract API entries were not bundled for Node; see its output above"]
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


PIN = re.compile(r"^# published (\S+)@(\S+) (sha512-[A-Za-z0-9+/]+={0,2})$")
ACCEPTED = "breaks accepted since the last publish"


def read_snapshot():
    """(its first line if that is a `# ` line, {section: lines}, the names listed
    under ACCEPTED, which is no section of the API, [(line number, line)] for
    every other line before the first section)."""
    with open(SNAPSHOT, encoding="utf-8") as f:
        lines = f.read().splitlines()
    pin = lines[0] if lines and lines[0].startswith("# ") else None
    shipped, section, stray = {}, None, []
    for number, line in enumerate(lines[1 if pin else 0:], 2 if pin else 1):
        if line.startswith("// "):
            section = line[3:]
            shipped[section] = []
        elif section is not None:
            shipped[section].append(line)
        else:
            stray.append((number, line))
    accepted = [name.strip() for name in shipped.pop(ACCEPTED, []) if name.strip()]
    return pin, shipped, accepted, stray


def npm_error(result):
    lines = [line.removeprefix("npm error").strip() for line in (result.stderr or "").splitlines()]
    return next((line for line in lines if line and not line.startswith("code ")), "exit %d" % result.returncode)


def fetch_published(spec, integrity, work):
    """(the .d.ts files and package.json of `spec` as the registry serves it, None),
    or (None, why) when it cannot be fetched or its sha512 is not `integrity`."""
    fetched = tempfile.mkdtemp(prefix="published-", dir=work)
    r = run([NPM, "pack", spec, "--ignore-scripts", "--pack-destination", fetched], cwd=fetched, capture=True)
    tarballs = [n for n in os.listdir(fetched) if n.endswith(".tgz")]
    if r.returncode or len(tarballs) != 1:
        return None, "could not fetch %s: %s" % (spec, npm_error(r) if r.returncode
                                                  else "npm pack left %s" % (tarballs or "nothing"))
    with open(os.path.join(fetched, tarballs[0]), "rb") as f:
        got = "sha512-" + base64.b64encode(hashlib.sha512(f.read()).digest()).decode()
    if got != integrity:
        return None, "fetched %s with integrity %s, not %s" % (spec, got, integrity)
    return declaration_entries(os.path.join(fetched, tarballs[0])), None


def write_snapshot(entries):
    """Writes SNAPSHOT from the registry's publish of the packed name@version,
    pinned to its sha512, so it fails until that version is published: every
    later run compares the pack with that publish."""
    manifest = json.loads(entries["package/package.json"])
    spec = "%s@%s" % (manifest["name"], manifest["version"])
    r = run([NPM, "view", spec, "dist.integrity"], capture=True)
    integrity = r.stdout.strip()
    if r.returncode or not PIN.match("# published %s %s" % (spec, integrity)):
        return ["--write-api-snapshot records the published %s, and the registry gave no sha512 integrity for it "
                "(%s): run it once the version is published" % (spec, npm_error(r) if r.returncode else repr(integrity))]
    work = tempfile.mkdtemp(prefix="talib-ts-snapshot-")
    try:
        published, why = fetch_published(spec, integrity, work)
        if why:
            return ["--write-api-snapshot " + why]
        with open(SNAPSHOT, "w", encoding="utf-8", newline="\n") as f:
            f.write("# published %s %s\n" % (spec, integrity))
            for name, lines in shipped_api(published).items():
                f.write("// %s\n" % name)
                for line in lines:
                    f.write(line + "\n")
    finally:
        shutil.rmtree(work, ignore_errors=True)
    print("Wrote %s from the published %s" % (os.path.relpath(SNAPSHOT, ROOT), spec))
    return []


def snapshot_failures(entries):
    snapshot = os.path.relpath(SNAPSHOT, ROOT)
    if not os.path.exists(SNAPSHOT):
        return ["API snapshot: %s is missing; restore it from git" % snapshot]
    _pin, shipped, _accepted, stray = read_snapshot()
    current = shipped_api(entries)
    # A function no subpath exports is not API: only the package's own modules reach it.
    importable = {word for name, lines in shipped.items() if name.startswith("names ") for line in lines for word in line.split()}
    failures = []
    for name, lines in shipped.items():
        if name not in current:
            if name.startswith("decl function ") and name.split()[-1] not in importable:
                continue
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
                        ", with VERSION a MINOR above the last publish" % snapshot)
    for number, line in stray:
        failures.append("API snapshot: %s:%d, %r, precedes the first `// ` section, where only the pin on line 1 "
                        "belongs: delete it" % (snapshot, number, line))
    return failures


def major_minor(ver):
    m = re.match(r"(\d+)\.(\d+)\.", ver)
    return (int(m.group(1)), int(m.group(2))) if m else None


def compatibility_failures(entries):
    """The packed declarations type-checked where those of the publish the
    snapshot's pin names did, then the controls."""
    snapshot = os.path.relpath(SNAPSHOT, ROOT)
    pin, sections, accepted, _stray = read_snapshot()
    m = PIN.match(pin or "")
    if not m:
        return ["API snapshot: %s does not open with `# published <name>@<version> <sha512 integrity>`, the publish "
                "it describes; --write-api-snapshot writes it" % snapshot]
    spec, integrity = "%s@%s" % m.group(1, 2), m.group(3)
    failures = []
    unnamable = [name for name in accepted if name == MODULE]
    if unnamable:
        failures.append("%s lists `%s` under `// %s`, which names no export: a break no name shows cannot be "
                        "accepted, restore it" % (snapshot, MODULE, ACCEPTED))
    work = tempfile.mkdtemp(prefix="talib-ts-compat-")
    try:
        shipped, why = fetch_published(spec, integrity, work)
        if why:
            return ["the compatibility check %s; the pin in %s names that publish" % (why, snapshot)]
        published = shipped_api(shipped)
        edited = sorted(name for name in set(sections) | set(published) if sections.get(name) != published.get(name))
        have, pinned = major_minor(version()), major_minor(m.group(2))
        if (edited or accepted) and not (have and pinned and have > pinned):
            failures.append("%s accepts a break, and VERSION %s is not a MINOR above the pinned %s: %s"
                            % (snapshot, version(), m.group(2), " and ".join(filter(None, (
                                edited and "its sections differ from %s's in %s" % (spec, ", ".join(
                                    edited[:3]) + (" and %d more" % (len(edited) - 3) if len(edited) > 3 else "")),
                                accepted and "it lists %s under `// %s`" % (", ".join(accepted), ACCEPTED))))))
        _targets, empty = compat_targets(shipped)
        for subpath in empty:
            failures.append("the compatibility check finds no \"types\" file to check under %s's exports %r"
                            % (spec, subpath))
        broken, checked = compatibility(shipped, entries, os.path.join(work, "check"))
        print("--- compatibility with %s: %d exported values on %d targets" % (spec, *checked))
        reported = [name for name in broken if name not in accepted or name in unnamable]
        for name in reported[:10]:
            labels, message = broken[name]
            where = ", ".join(labels[:5]) + (" and %d more" % (len(labels) - 5) if len(labels) > 5 else "")
            failures.append(("the exports of %s no longer type-check where %s's did: %s" if name == MODULE else
                             name + " (%s) no longer type-checks where %s's did: %s") % (where, spec, message))
        if len(reported) > 10:
            failures.append("... and %d more: %s" % (len(reported) - 10, ", ".join(reported[10:])))
        if set(reported) - {MODULE}:
            failures.append("Restore what shipped, or, if the break is intended, list each name under `// %s` in %s"
                            ", with VERSION a MINOR above the last publish" % (ACCEPTED, snapshot))
        elif reported:
            failures.append("Restore what shipped: a break no exported name shows has no name to list under `// %s`"
                            % ACCEPTED)
        stale = [name for name in accepted if name not in broken and name not in unnamable]
        if stale:
            failures.append("%s, under `// %s` in %s, no longer breaks: delete it"
                            % (", ".join(stale), ACCEPTED, snapshot))
        return failures or control_failures(shipped, entries, work)
    finally:
        shutil.rmtree(work, ignore_errors=True)


def declaration_entries(path):
    with tarfile.open(path, "r:gz") as tar:
        return {m.name: tar.extractfile(m).read() for m in tar.getmembers()
                if m.isfile() and (m.name.endswith(".d.ts") or m.name == "package/package.json")}


PRIVATE_FIELD = re.compile(r"^\s*#private;\s*$")
METHOD_LINE = re.compile(r"^(\s+)((?:(?:static|readonly|abstract|override)\s+)*)(?!get\s|set\s|constructor\b|new\b)"
                         r"([A-Za-z_$][\w$]*)(\??)(<[^>]*>)?\((.*)\):\s*(.+);\s*$")


def methods_as_properties(lines):
    """tsc checks a method's parameters bivariantly, a property's contravariantly,
    so a narrowed parameter only fails as a property. Overloads become one
    property, the intersection of their signatures, and the lines stay as many."""
    overloads, keys, block = {}, [], 0
    for line in lines:
        block += bool(line) and not line[0].isspace()
        m = METHOD_LINE.match(line)
        keys.append(m and (block, m.group(2), m.group(3)))
        if m:
            overloads.setdefault(keys[-1], []).append(m)
    out = []
    for line, key in zip(lines, keys):
        matches = overloads.pop(key, None) if key else []
        if matches is None:
            line = ""
        elif matches:
            indent, modifiers, name, optional, *_signature = matches[0].groups()
            signatures = ["%s(%s) => %s" % (m.group(5) or "", m.group(6), m.group(7)) for m in matches]
            if len(signatures) > 1:
                signatures = ["(%s)" % signature for signature in signatures]
            line = "%s%s%s%s: %s;" % (indent, modifiers, name, optional, " & ".join(signatures))
        out.append(line)
    return out


ENUM_DECL = re.compile(r"^export declare const (\w+): Readonly<\{\n(.*?)^\}>;$", re.M | re.S)
ENUM_MEMBER = re.compile(r"^\s+readonly (\w+): -?\d+;$", re.M)


def enums(entries, path):
    """{name: {member: its line}} for each enum packed .d.ts `path` declares: a
    constant of numbers whose type of the same name is the union of them."""
    text = dts_text(entries, path)
    return {name: {m.group(1): m.group(0) for m in ENUM_MEMBER.finditer(body)}
            for name, body in ENUM_DECL.findall(text)
            if "export type %s = (typeof %s)[keyof typeof %s];" % (name, name, name) in text}


def with_appended_members(shipped, entries):
    """`shipped`, its enums given the members only `entries` has: a new function
    may append one, and tsc would then refuse every signature that takes a Core.
    A shipped member keeps its own line, so one removed or renumbered still fails."""
    out = dict(shipped)
    for path in shipped:
        if not (path.endswith(".d.ts") and path in entries):
            continue
        packed = enums(entries, path)
        for name, members in enums(shipped, path).items():
            added = [line for member, line in packed.get(name, {}).items() if member not in members]
            if added:
                opener = "export declare const %s: Readonly<{\n" % name
                out[path] = out[path].decode("utf-8").replace(
                    opener, opener + "\n".join(added) + "\n", 1).encode("utf-8")
    return out


def write_compat_package(entries, dest, name):
    """A #private line makes two copies of a class unrelated: drop it."""
    for entry, data in entries.items():
        rel = entry.removeprefix("package/")
        if not (rel.endswith(".d.ts") or rel == "package.json"):
            continue
        if rel == entry or {"", ".", ".."} & set(rel.split("/")):
            raise SystemExit("refusing the tarball member %r" % entry)
        if rel == "package.json":
            data = json.dumps({**json.loads(data), "name": name}).encode()
        else:
            lines = [line for line in data.decode("utf-8").split("\n") if not PRIVATE_FIELD.match(line)]
            data = "\n".join(methods_as_properties(lines)).encode("utf-8")
        path = os.path.join(dest, *rel.split("/"))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(data)


VALUE_DECL = re.compile(r"^export\s+(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|enum)"
                        r"\s+([\w$]+)", re.M)
NAMED_REEXPORT = re.compile(r"^export\s+(type\s+)?\{([^}]*)\}\s*from\s+'([^']+)'", re.M)


def value_names(entries, path, cache):
    """The names packed .d.ts `path` exports as values: declared as one, or
    re-exported other than by `export type` from a module that exports one."""
    if path not in cache:
        cache[path] = set()
        if "package/" + path in entries:
            text = dts_text(entries, "package/" + path)

            def source(target):
                resolved = posixpath.normpath(posixpath.join(posixpath.dirname(path), target))
                return value_names(entries, re.sub(r"\.[jt]s$", ".d.ts", resolved), cache)
            names = set(VALUE_DECL.findall(text))
            for type_only, listed, target in NAMED_REEXPORT.findall(text):
                for part in [] if type_only else listed.split(","):
                    own, _as, alias = part.strip().partition(" as ")
                    if own and not own.startswith("type ") and own in source(target):
                        names.add(alias.strip() or own)
            for target in re.findall(r"^export\s+\*\s+from\s+'([^']+)'", text, re.M):
                names |= source(target) - {"default"}
            cache[path] = names
    return cache[path]


# What tsc matches resolving a package specifier from compat.mts, an ES module
# under the consumer's nodenext.
COMPAT_CONDITIONS = {"types", "import", "node", "default"}


def resolved(tree, chain=()):
    """(condition chain, target) that COMPAT_CONDITIONS pick in `tree`, or None."""
    if not isinstance(tree, dict):
        return chain, tree
    for condition, branch in tree.items():
        if condition in COMPAT_CONDITIONS:
            found = resolved(branch, chain + (condition,))
            if found is not None:
                return found
    return None


def types_files(tree, chain=()):
    """(condition chain, file) for every "types" in `tree`, at any depth."""
    out = []
    for condition, branch in tree.items():
        if isinstance(branch, dict):
            out += types_files(branch, chain + (condition,))
        elif condition == "types" and isinstance(branch, str):
            out.append((chain, branch.removeprefix("./")))
    return out


def stems_of(entries, path):
    return function_stems_in(entries, path) if "*" in path else [""]


def compat_targets(entries):
    """([(label, shipped specifier, new specifier, types path)], [code subpaths
    with none]): per code subpath, every function a pattern one has, the
    "types" its resolution picks by package specifier and each other file a
    "types" names by relative path."""
    targets, empty = [], []
    for subpath, tree in json.loads(entries["package/package.json"]).get("exports", {}).items():
        if not isinstance(tree, dict):
            continue
        count = len(targets)
        found = resolved(tree)
        picked = found[1].removeprefix("./") if found and found[0][-1:] == ("types",) and found[1] else None
        if picked:
            for stem in stems_of(entries, picked):
                sub = subpath.replace("*", stem)
                targets.append((sub, "ta-lib-shipped" + sub[1:], "ta-lib" + sub[1:], picked.replace("*", stem)))
        by_file = {}
        for chain, path in types_files(tree):
            if path != picked:
                by_file.setdefault(path, []).append(".".join(chain) or "types")
        for path, chains in by_file.items():
            for stem in stems_of(entries, path):
                file = path.replace("*", stem)
                js = "./node_modules/%s/" + file[:-len(".d.ts")] + ".js"
                targets.append(("%s %s" % (subpath.replace("*", stem), "/".join(chains)),
                                js % "ta-lib-shipped", js % "ta-lib", file))
        if len(targets) == count:
            empty.append(subpath)
    return targets, empty


TSC_ERROR = re.compile(r"^(.*?)\((\d+),\d+\): error TS\d+: (.*)$")
MODULE = "*"


def compatibility(shipped, entries, proj, unlisted=frozenset()):
    """({name: ([targets it broke on], tsc's innermost line)}, (values, targets))
    for `entries` installed as ta-lib where `shipped` was, the names in
    `unlisted` left out of every target's name list. MODULE is a break in a
    target that no name it lists shows; a key that is no export is a target
    that did not resolve, or a file of a package with an error. The whole
    module is checked because a name list can miss an export; by name, to say
    which broke; and less the names that broke, so that one hides no other."""
    write_compat_package(with_appended_members(shipped, entries),
                         os.path.join(proj, "node_modules", "ta-lib-shipped"), "ta-lib-shipped")
    write_compat_package(entries, os.path.join(proj, "node_modules", "ta-lib"), "ta-lib")
    with open(os.path.join(CONSUMER_DIR, "tsconfig.json")) as f:
        options = json.load(f)["compilerOptions"]
    with open(os.path.join(proj, "tsconfig.json"), "w") as f:
        json.dump({"compilerOptions": options, "files": ["compat.mts"]}, f)
    cut = re.compile("|".join(re.escape(p) for p in {proj + os.sep, proj.replace(os.sep, "/") + "/", "node_modules/"}))
    targets, _empty = compat_targets(shipped)
    cache = {}
    names = [sorted(value_names(shipped, path, cache) - set(unlisted)) for _label, _old, _new, path in targets]
    broken = {}

    def check(plan):
        """tsc over `plan`, {target index: names, MODULE among them}: into
        `broken`, and {target index: message} for each module that fails."""
        src, where = [], {}
        for i, checked in plan.items():
            label, old, new, _path = targets[i]
            for side, spec in (("O", old), ("N", new)):
                src.append("import * as %s%d from '%s';" % (side, i, spec))
                where[len(src)] = (spec, label, i)
            for name in checked:
                if isinstance(name, tuple):
                    name, omitted = MODULE, " | ".join(json.dumps(n) for n in name)
                    src.append("const _%d: Omit<typeof O%d, %s> = N%d;" % (i, i, omitted, i))
                elif name == MODULE:
                    src.append("const _%d: typeof O%d = N%d;" % (i, i, i))
                else:
                    src.append("const _%d_%s: typeof O%d.%s = N%d.%s;" % (i, name, i, name, i, name))
                where[len(src)] = (name, label, i)
        with open(os.path.join(proj, "compat.mts"), "w", encoding="utf-8") as f:
            f.write("\n".join(src) + "\n")
        r = run([TSC, "-p", proj, "--pretty", "false"], cwd=proj, capture=True)
        errors = []
        for line in (r.stdout + r.stderr).splitlines():
            m = TSC_ERROR.match(line)
            if m:
                errors.append([m.group(1), int(m.group(2)), m.group(3)])
            elif line.startswith(" ") and errors:
                errors[-1][2] = line.strip()
            elif line.strip():
                errors.append(["", 0, line.strip()])
        modules = {}
        for path, line, message in errors:
            name, label, i = (where[line] if path == "compat.mts" and line in where
                              else (cut.sub("", path) or "tsc", "declarations", None))
            message = cut.sub("", message)
            message = message if len(message) < 400 else message[:250] + " ... " + message[-100:]
            if name == MODULE:
                modules.setdefault(i, message)
                continue
            labels, _first = broken.setdefault(name, ([], message))
            if label not in labels:
                labels.append(label)
        if r.returncode and not errors:
            broken["tsc"] = (["compat.mts"], "exit %d with no error it reports" % r.returncode)
        return modules

    failed = check({i: [MODULE] for i in range(len(targets))})
    if failed:
        check({i: names[i] for i in failed})
        named = {}
        for name, (labels, _first) in broken.items():
            for label in labels:
                named.setdefault(label, []).append(name)
        # A failing name, an accepted one included, must not hide a break in
        # the rest of its module.
        rest = check({i: [tuple(sorted(named[targets[i][0]]))] for i in failed if targets[i][0] in named})
        rest.update((i, message) for i, message in failed.items() if targets[i][0] not in named)
        for i in sorted(rest):
            broken.setdefault(MODULE, ([], rest[i]))[0].append(targets[i][0])
    return broken, (sum(map(len, names)), len(targets))


def control_failures(shipped, entries, work):
    """Two planted breaks, each in a copy of `entries`, that the check must report
    on the export they were planted in: a required member in the options
    interface a shipped function takes, and a narrowed parameter of a shipped
    class's method, which only comparing methods as properties exposes. The
    first must also break "." as a whole with every name it breaks left out of
    the name lists, and with only one left out, beside the others by name."""
    root = json.loads(shipped["package/package.json"])["exports"]["."]["types"].removeprefix("./")
    exported = value_names(shipped, root, {})
    dts = sorted(e for e in entries if e.endswith(".d.ts"))
    interfaces = {}
    for e in dts:
        for name in re.findall(r"^export interface ([\w$]+) \{$", entries[e].decode("utf-8"), re.M):
            interfaces.setdefault(name, e)
    plants = []
    for e in dts:
        m = next((m for m in re.finditer(r"^export declare function ([\w$]+)\(.*\boptions\??: ([\w$]+)",
                                          entries[e].decode("utf-8"), re.M)
                  if m.group(1) in exported and m.group(2) in interfaces), None)
        if m:
            path, opener = interfaces[m.group(2)], "export interface %s {\n" % m.group(2)
            text = entries[path].decode("utf-8").replace(opener, opener + "    taCompatControl: number;\n", 1)
            plants.append((m.group(1), "%s gains a required member" % m.group(2), path, text))
            break
    for e in dts:
        lines = entries[e].decode("utf-8").split("\n")
        rewritten = methods_as_properties(lines)
        narrowed = None
        for i, line in enumerate(lines):
            cls = CLASS_START.match(line)
            if cls and cls.group(1) in exported and narrowed is None:
                for j in range(i + 1, len(lines)):
                    if lines[j].startswith("}"):
                        break
                    m = METHOD_LINE.match(lines[j])
                    p = m and re.search(r"(\b[\w$]+\??:\s*)number(?=\s*(?:,|$))", m.group(6))
                    if p and rewritten[j] != lines[j]:
                        start = m.start(6) + p.end(1)
                        lines[j] = lines[j][:start] + "0" + lines[j][start + len("number"):]
                        narrowed = (cls.group(1), "%s.%s narrows a parameter to 0" % (cls.group(1), m.group(3)))
                        break
        if narrowed:
            plants.append((*narrowed, e, "\n".join(lines)))
            break
    failures = []
    if len(plants) != 2:
        failures.append("the compatibility check's controls found %s to plant a break in; they no longer match the "
                        "declarations" % (" and ".join(p[1] for p in plants) or "nothing"))
    found = []
    for i, (name, what, path, text) in enumerate(plants):
        broken, _checked = compatibility(shipped, {**entries, path: text.encode("utf-8")},
                                         os.path.join(work, "control-%d" % i))
        if name not in broken:
            failures.append("the compatibility check is blind: with %s (%s), it still passes %s"
                            % (what, path.removeprefix("package/"), name))
        found.append(broken)
    done = ["%s breaks %s" % (p[1], p[0]) for p in plants]
    if plants and plants[0][0] in found[0]:
        name, what, path, text = plants[0]
        planted = {**entries, path: text.encode("utf-8")}
        names = sorted(set(found[0]) - {MODULE})
        others = [n for n in names if n != name]
        broken, _checked = compatibility(shipped, planted, os.path.join(work, "control-unlisted"), names)
        if "." not in broken.get(MODULE, ([], ""))[0]:
            failures.append("the compatibility check is blind to a break no listed name shows: with %s (%s) and %s "
                            "left out of its name lists, it reports no break of \".\" as a whole"
                            % (what, path.removeprefix("package/"), ", ".join(names)))
        if not others:
            failures.append("the compatibility check's controls need %s to break a name beside %s, and it breaks "
                            "only %s; they no longer match the declarations" % (what, name, name))
        else:
            broken, _checked = compatibility(shipped, planted, os.path.join(work, "control-beside"), [name])
            missing = [want for want, seen in (
                ("none of " + ", ".join(others), set(others) & set(broken)),
                ("no break of \".\" as a whole", "." in broken.get(MODULE, ([], ""))[0])) if not seen]
            if missing:
                failures.append("the compatibility check is blind to a break beside a failing name: with %s (%s) "
                                "and only %s left out of its name lists, it reports %s"
                                % (what, path.removeprefix("package/"), name, " and ".join(missing)))
        done.append("%s with %s, then only %s, left out of the name lists" % (what, ", ".join(names), name))
    print("--- compatibility controls: %s" % "; ".join(done))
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
    bundled, split = node_bundles(entries)
    expected |= bundled
    missing = sorted(expected - set(entries))
    extra = sorted(set(entries) - expected)
    if missing:
        failures.append("the tarball is missing %s" % ", ".join(missing[:20]))
    if extra:
        failures.append("the tarball carries unexpected %s" % ", ".join(extra[:20]))
    failures += split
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
    if not isinstance(exports["."], dict) or manifest.get("types") != exports["."].get("types"):
        failures.append("the packed package.json \"types\" (%r) is not the \".\" types entry"
                        % manifest.get("types"))
    # Metro with package exports off reads this field, and otherwise "main".
    native = exports["."].get("react-native") if isinstance(exports["."], dict) else None
    if not isinstance(native, dict) or manifest.get("react-native") != native.get("default"):
        failures.append("the packed package.json \"react-native\" (%r) is not the \".\" react-native entry"
                        % manifest.get("react-native"))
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
                 and re.search(rb"(?:^|[;}])\s*\$?provideWasmBytes\(", data, re.M)]
    if not {"package/dist/engine/node.js", "package/dist/node/abstract.js"} <= set(providers):
        failures.append("no provideWasmBytes( found in dist/engine/node.js or dist/node/abstract.js, "
                        "so the sideEffects check missed them")
    unnamed = [e.removeprefix("package/") for e in providers
               if not any(re.fullmatch(side_effects_pattern(g), e.removeprefix("package/")) for g in effects)]
    if unnamed:
        failures.append("%d packed modules hand the engine its bytes and no sideEffects glob names them: %s"
                        % (len(unnamed), ", ".join(unnamed[:3])))

    failures += dist_comment_failures(entries)
    failures += static_block_failures(entries)
    failures += function_entry_failures(entries)
    failures += stream_registry_failures(entries)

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
    if diff_snapshot and not failures:
        failures += compatibility_failures(entries)
    return failures, (manifest, entries, tops)


NODE_BUNDLES = ("abstract", "js-abstract")
SHARED_MODULE = re.compile(r"enums\.js$|runtime/[^/]+\.js$")


def node_bundles(entries):
    """(the packed files dist/node/ should hold, [failures]). A module bundled
    there that another entry loads by itself exists twice; for enums.js and
    runtime/ that splits Core."""
    reached = set()
    for name in NODE_BUNDLES:
        reached |= dist_closure(entries, "node/%s.js" % name)
    bundled = {m for m in reached if m.startswith("node/")}
    failures = []
    stray = sorted(m for m in reached - bundled if not SHARED_MODULE.match(m))
    if stray:
        failures.append("dist/node/ imports modules that belong inside it: %s" % ", ".join(stray[:5]))
    if not {"enums.js", "runtime/core.js", "runtime/wasm.js"} <= reached:
        failures.append("dist/node/ does not import enums.js, runtime/core.js and runtime/wasm.js, so it holds copies")
    packed = {"package/dist/" + m for m in bundled}
    longest = max(len(line) for e in packed for line in entries[e].splitlines())
    if longest > 5000:
        failures.append("dist/node/ has a line of %d bytes, which Node prints whole for an uncaught error" % longest)
    return packed, failures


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


STATIC_BLOCK = re.compile(rb"(?:^|[;{}])\s*static\s*\{", re.M)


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
        r = run(["node", "core.mjs"], cwd=work, capture=True)
        if r.returncode:
            return ["core.mjs: the entries do not share one Core:\n%s%s" % (r.stdout, r.stderr.strip())]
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


def stream_registry_failures(entries):
    """The by-name streaming entry loads every function's stream, no engine and
    no batch registry, which would load every batch function."""
    reached = dist_closure(entries, "abstract/stream.js")
    streams = {m for m in reached if m.startswith("func/stream/")}
    want = {"func/stream/%s.js" % stem for stem in function_stems()}
    stray = sorted(m for m in reached if ENGINE.search(m) or m.startswith("engine/")
                   or m in ("abstract/dispatch.js", "abstract/routedDispatch.js", "abstract/paramHolder.js",
                            "abstract/funcInfo.js", "abstract/functionDescription.js"))
    failures = []
    if stray:
        failures.append("abstract/stream.js reaches %s" % ", ".join(stray[:5]))
    if streams != want or len(want) < 200:
        failures.append("abstract/stream.js loads %d streams of %d functions" % (len(streams), len(want)))
    print("--- abstract/stream.js loads %d streams, %d batch modules and no batch registry"
          % (len(streams), sum(m.startswith("func/batch/") for m in reached)))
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
                        help="record VERSION's published declarations in %s" % os.path.relpath(SNAPSHOT, ROOT))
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
        if checked and args.write_api_snapshot and not failures:
            failures += write_snapshot(checked[1])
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
