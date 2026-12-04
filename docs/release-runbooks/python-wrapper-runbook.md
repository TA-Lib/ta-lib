# Python Wrapper Runbook

What this repository's maintainers do in `TA-Lib/ta-lib-python` around a C release.

The wrapper has its own version and its own maintainer, who owns `master`, the changelog,
the version, the tag and the PyPI release. None of that is here. Every pull request below
goes into the wrapper's `dev`, never `master`.

(WP1) Before the C release, each time the C public surface moves (a function, a
`TA_MAType`, an unstable-period id, a flag): `scripts/python-dev.py check`, then `sync` when
it reports drift, and a pull request "Support ... of TA-Lib C X.Y.Z". Until it merges, the
dev nightly's "Python wrapper" job is red, and `scripts/merge.py` refuses.

(WP2) After CP10 of `c-publish-runbook.md`: pin the wrapper to the published release. The
checksum does not exist before the publish.

- `setup.py`: `TALIB_C_VERSION`, and `TALIB_C_SHA256` from `sha256sum` of the downloaded
  release asset `ta-lib-X.Y.Z-src.tar.gz`.
- `tools/build_talib_linux.sh`, `tools/build_talib_macos.sh`, `tools/build_talib_windows.cmd`:
  the default `TALIB_C_VER`.

Test it as a release builds, in a fresh virtualenv with `TA_LIB_SOURCE`, `TA_INCLUDE_PATH`
and `TA_LIBRARY_PATH` unset:

```bash
pip install -v .          # downloads the pinned tarball, verifies it, links it statically
```

Then, from a directory outside the source tree: `talib.__ta_version__` names X.Y.Z, `ldd` on
the installed `_ta_lib*.so` lists no `libta-lib`, and `python -m pytest <wrapper>/tests` passes.
Run the tests where they are: a copy of `tests/` fails, because one test reads the stubs beside
it. Open the pull request "Pin TA-Lib C X.Y.Z".

Merge WP2 before the wrapper's `dev` takes any change for the next C version: the maintainer
releases what `dev` holds.

(WP3) Tell the wrapper's maintainer that `dev` is ready. He branches `dev-vX.Y.Z` from it,
merges that to `master`, writes the changelog, tags and publishes.
