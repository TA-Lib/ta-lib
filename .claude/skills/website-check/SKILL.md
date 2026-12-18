---
name: website-check
description: Browse the built ta-lib.org site in headless Chrome and compare it with dev before landing a website change. Use for any change to website/ dependencies (theme, VuePress, plugins, katex), website/config, website/patches or client code, or when asked to test or verify the website, its navigation or its anchors.
---

# Website check

`scripts/website_check.py` clicks every distinct cross-page anchor link, loads
each anchor URL directly, goes back after a click, follows sidebar links, runs
a search and counts JS errors. It saves light, dark and mobile screenshots for
you to look at. Text and markup changes are not its job: diff the two dists'
HTML for those.

## Compare against dev

Judge a change against dev, never against a perfect score: dev itself misses
a few targets, and a theme upgrade is expected to move some.

1. Build both sites. The change: `pnpm install --frozen-lockfile && pnpm docs:build`
   in `website/`. Dev: the same in a scratch worktree detached at `origin/dev`.
   Copy each `website/src/.vuepress/dist` aside so a rebuild cannot change it mid-check.
   Run builds as `scripts/quiet.py noisy <session> --defer=60 -- ...`.
2. `scripts/website_check.py <new dist> --base=<dev dist> --out=<scratch dir>`,
   also as a noisy job. About two minutes; it runs 7 browsers per dist.
3. A non-zero exit means the change fails a target dev passes, or throws JS
   errors dev does not. Re-run the named targets alone with
   `--only="/path#anchor ..."` and `--jobs=1` before believing it: timing
   failures come from load.
4. Look at the screenshots in the output directory.

## When a target fails

`results.json` in each `<out>/new-<i>/` holds, per target, the scroll position
and where the target's text ended up (`top`, against the navbar height
`navH`). To see why a page moved, log `history.replaceState` and
`window.scrollTo` calls with their stacks from a page script over CDP: the
theme's scroll behavior and `@vuepress/plugin-active-header-links` (it rewrites
the hash while you scroll) are the usual pair.

`website/patches/` holds pnpm patches against the theme. Each pins an exact
theme version, so a theme bump fails to install until the patch is checked:
re-run this check without the patch on the new version and drop it if
upstream fixed the problem.
