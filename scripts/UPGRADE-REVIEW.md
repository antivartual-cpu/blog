# Upgrade checklist and development log

- [x] Verified the prior translation checkpoint and preserved the production backup.
- [x] Kept all twenty languages. Ran generated article switching and fallback checks.
- [x] Fixed shared giscus term for new posts while preserving the existing article's mapping.
- [x] Kept English visible while localized assets load. Reduced analytics duplication across legacy redirects.
- [x] Exercised translation import and a Jekyll build with an isolated sample article. The sample is outside the repository.
- [x] Validated generated canonical links, RSS, sitemap, font coverage and deployment exclusions.
- [ ] Check actual rendering, requests and browser timing on an owner-controlled host.
- [ ] Confirm production analytics, dashboard data and existing giscus discussions.
- [ ] Owner approval and release.

## Analytics verification

The source and production-equivalent HTML contain one beacon per regular page and none on legacy redirect pages. No account settings or token changes were made. In Cloudflare Web Analytics, open Manage site and compare the hostname `antivartual-cpu.github.io` and snippet token to the generated page. The hostname excludes `/blog/`. Compare the production View Source with the built output and check headers for CSP. In an ordinary clean browser profile, open Network and Console, navigate once to the homepage and article as part of normal review, verify the script response, and inspect `cloudflareinsights.com/cdn-cgi/rum` for status or blocking errors. Then verify data in the dashboard separately. Localization replaces DOM content without changing the URL or starting a second beacon. Record failures without sending synthetic beacons or changing privacy settings.

Open GitHub Discussions and search for both prior article paths. In the migrated article, compare the giscus thread and existing comments against the English discussion, and check the archived Japanese discussion link. Repeat with a different browser language and confirm the same discussion thread.

## Browser and performance checks

Run the local preview command in PUBLISHING.md. On a host with Playwright and its browser runtimes available, run:

```sh
NODE_PATH=/path/to/browser-tools/node_modules node scripts/browser-audit.cjs http://127.0.0.1:4000/blog/ /tmp/antivirtual-browser-audit
```

The runner saves browser screenshots and JSON timings and reports failed requests and unavailable engines. Cross-origin resources may report zero transfer size. The layout shift sum is diagnostic and does not implement session-window CLS scoring. Test JavaScript disabled, missing locale or font responses, slow network, comments, search and overflow manually. Use DevTools on the actual page to check individual glyph fonts and mixed-direction layout.

For a matched baseline, archive `1d86b2b7177227dd62d409d023e4c6e9326e8378` to a temporary source directory and build it with `BUNDLE_GEMFILE` pointing to the working copy Gemfile. Serve that build with its original `/blog/` prefix from a separate port. Compare its English and Japanese article paths against the working build under the same browser, viewport and throttling profile. Use a fresh context for cold-cache runs and a navigation in the same context for warm-cache runs. Export HAR and performance traces and repeat each condition at least three times. Keep profiles, caches and screenshots outside the repo.

## Release and recovery

After owner approval, verify `git branch --show-current` returns `main` and `git ls-remote origin refs/heads/main` still matches the expected production revision. Run `bash scripts/validate.sh`, review the full working tree including new files, then stage only reviewed paths with `git add -- <paths>`. Run `git diff --cached --check` and `git diff --cached`, commit with `git commit -m "Upgrade AntiVirtual Blog with static localization"` and push with `git push origin main`. Check the GitHub Pages deployment and retest the production URLs, asset requests, translations and analytics. Keep the production backup unchanged.

To roll back a published upgrade, revert the reviewed upgrade commit with `git revert <upgrade-commit>` and push the revert after approval. Verify Pages publishes the revert and confirm the original URLs. To restore a local archive, extract into a separate empty directory and compare before replacing any files.

## Consolidated host diagnostics

The owner has confirmed that Cloudflare’s hostname and snippet match the repository. Keep the existing site and token. Run this command on the host with network access:

```sh
cd /home/_404error/blog && bash scripts/host-diagnostics.sh --install-browser-tools
```

The optional flag installs Playwright into the temporary report directory and provisions its browser runtimes for the current user. It does not install system packages. Omit the flag when Playwright is already on `NODE_PATH`. The command runs static checks, inspects production HTML and headers, checks the public beacon script response, observes real browser RUM requests during one normal page visit per available browser, then builds and previews the original and current versions and writes screenshots and timing reports outside the repository. It continues through failed diagnostic stages and prints the report directory.

Tracking protection is a possible explanation only when the browser evidence supports it. In the production browser report, compare request failures and console warnings across the available engines. An analytics request absent from one engine is not sufficient evidence by itself. To check a normal Firefox profile, inspect the shield and Network panel without changing protection. A successful RUM HTTP response still requires separate dashboard verification. The runner leaves privacy and browser security settings enabled and does not send synthetic RUM payloads.

## Host results nDeD2095

The owner ran the diagnostic suite successfully in Chromium and Firefox. Current: 44 article screenshots and 10 regression cases passed. Baseline: eight screenshots. Production home returned HTTP 200 and contained one matching beacon. Chromium and Firefox loaded the beacon with HTTP 200 and received HTTP 204 for RUM. The direct non-browser beacon fetch returned 403. Dashboard aggregation has not been verified. The canonical route returned 404 on the old deployment, and both old article paths were available.

The local benchmark reports include attempts to reach the third-party RUM endpoint. Both pre-upgrade and upgraded previews recorded failures there. These are not production RUM failures. Compare font requests, first-party transfers and timings separately on the next host run. Existing CLS data was a layout-shift sum within the capture window. New runs calculate the largest session window for that capture.

The Playwright WebKit Linux binary fell back to the Ubuntu 24.04 build. The host Arch packages expose different library versions. Dependency inspection showed missing SONAMEs for ICU 74, libxml2.so.2 and libjxl.so.0.8 among others. Do not symlink incompatible libraries or use Ubuntu package commands on Arch. Use Playwright WebKit on a supported Linux distribution or Safari on macOS for the last browser check.

The second pass added CJK content-only WOFF2 faces and retained the full script subsets for other glyphs. The transfer reduction is based on asset sizes until a new browser run confirms the actual requests. The owner can reuse the existing Playwright install:

```sh
cd /home/_404error/blog && AV_LOCAL_ONLY=1 NODE_PATH=/tmp/antivirtual-diagnostics.nDeD2095/tools/node_modules bash scripts/host-diagnostics.sh
```

## Host results 7JA9hQF9

All 20 locales passed in Chromium and Firefox at 390px and 1440px. Both engines passed navigation/search and child-category filtering, legacy query/fragment forwarding, English without JavaScript, failed article translation fallback, and rendering with font requests blocked. No uncaught page error was recorded. The old preview and both upgraded previews recorded localhost RUM failures. The prior production trace independently verified browser beacon HTTP 200 and RUM HTTP 204 in both engines. Cloudflare code and identifiers were left unchanged.

Japanese cold median fell from 650,009 to 112,252.5 bytes. The optimized Japanese cold font transfer was 41,036 bytes including the shared Latin face. No full CJK fallback font was recorded for Japanese, Korean or either Chinese variant. English cold transfer rose from 62,123 to 78,754.5 bytes, largely explained by the generated range declarations in the shared stylesheet. Keep the proven font selection and account for the added English cost in release review. Latest Japanese cold CLS was 0.1267, so visible layout movement remains. Performance figures are medians across two viewports and two browser engines from local test servers.

The final browser-runner change asserts that every CJK article requests its content subset and leaves the full face unfetched. It also reports first-party transfers separately. This test-only change does not alter the verified site. The prepared publishing command regenerated CSS and four WOFF2 files byte-for-byte and reported no missing locales. All static validation passed after these changes.

Release gate: owner approval, Safari/WebKit confirmation if required for release, and the existing giscus discussion check. Keep the current immutable backup and record the remote production revision before publishing. When applying the release commands above, stop if the remote revision differs from the locally reviewed base. After Pages completes, check the new canonical article and both legacy URLs, then check RUM and dashboard aggregation separately. To roll back, revert only the release commit and verify that the previous English and Japanese paths return after Pages finishes.

## Final display polish and release gate

The accepted browser baseline recorded diagnostic cold CLS of 0.148 for English and 0.127 for Japanese. It did not record shift-source attribution. The final pass starts the catalog and article requests together and applies the translated interface and article in one turn. For non-English selections a script-only 300 ms reveal deadline limits the initial English flash. If translations are slow or the deferred script fails, the deadline exposes the English markup. A late translation can still produce movement. The shared Latin font preloads, and published images with intrinsic sizes can reserve space. The existing article has no cover image, and comments already load near the viewport, so neither can be assigned responsibility for the recorded CLS from the available data. Current CJK binaries and translation assets match the accepted release bytes. The browser runner now records shift sources where supported.

Before approving the final commit, repeat local diagnostics with the already installed tooling and review the first paint and CLS by viewport. Safari/WebKit has no accessible execution environment here. The repository Discussions page is public, but the host returned an error for the discussion list. No live comparison of old and canonical giscus thread IDs was possible.

```sh
cd /home/_404error/blog
AV_LOCAL_ONLY=1 NODE_PATH=/tmp/antivirtual-diagnostics.nDeD2095/tools/node_modules bash scripts/host-diagnostics.sh
```

### Approved deployment commands

Inspect the staged result before committing. These commands assume the branch is still branch-published from `main` and the production ref is unchanged. Run only after the owner approves deployment.

```sh
cd /home/_404error/blog
test "$(git branch --show-current)" = main &&
  test "$(git ls-remote --exit-code origin refs/heads/main | cut -f1)" = 1d86b2b7177227dd62d409d023e4c6e9326e8378 &&
  bash scripts/validate.sh
git status --short
git add -- .gitignore Gemfile Gemfile.lock README.md _config.yml 404.html about.md index.html _data _layouts _posts _translations assets redirects scripts tests
git diff --cached --check
git diff --cached --stat
git diff --cached
```

After reviewing the staged files, continue only if the preflight above succeeded.

```sh
git commit -m "Upgrade AntiVirtual Blog with static localization and optimized fonts"
git rev-parse HEAD
git push origin main
```

Record the commit SHA, verify the Pages deployment workflow finished, and verify the homepage, canonical article, both old routes, localized asset requests and the existing comment discussion. Check the Cloudflare dashboard separately from browser RUM delivery.

For a Git rollback, replace the example variable with the recorded release SHA. Verify that the release is the current production ref before reverting. Deploying a revert also requires owner authorization.

```sh
cd /home/_404error/blog
release_sha='<recorded release SHA>'
git pull --ff-only origin main
test "$(git rev-parse HEAD)" = "$release_sha" &&
  git revert --no-edit "$release_sha" &&
  git push origin main
```

Then verify the Pages build and the former English and Japanese URLs. Restore uncommitted files from the release checkpoint into a separate directory if needed.
