# AntiVirtual Blog

Lightweight Jekyll blog published from `main` at `https://antivartual-cpu.github.io/blog/`.

## Admin (CMS)

Articles, images, fixed pages, categories and translations can be managed in the browser at `https://antivirtual-dev.github.io/blog/admin/`. Setup, security notes and tests are in [cloudflare/README.md](cloudflare/README.md). The site is built and deployed by `.github/workflows/publish-scheduled.yml`.

## Articles

Each article has one editable English source in `_posts/`. Give it a permanent ID and URL:

```yaml
---
layout: post
article_id: example-article
permalink: /posts/example-article/
title: "Example article"
date: 2026-12-15 12:00:00 +0900
lang: en
categories: [software]
description: "A short summary."
translation_version: 1
---
Article text in English.
```

The site works with only that source and serves English when a translation is unavailable. Static translation payloads are generated under `assets/i18n/<language>/` and fetched only for the reader's selected language. They record the relevant English source SHA-256 and translation version. A source edit makes a translation stale; the workflow refuses to silently relabel it as current.

One-time local setup, in a logged-in Codex environment with the required host dependencies:

```sh
python3 -m pip install -r scripts/requirements-translation.txt
bundle install
```

Prepare an article and generate missing translations, validate Markdown structure, links, code, UI keys and categories, build Jekyll, and run tests with:

```sh
python3 scripts/publish_article.py --article cassetteman-story
```

The command invokes the installed Codex CLI with a read-only sandbox for each missing language. Codex performs the translation; automated checks do not establish linguistic quality. The workflow does not call a paid translation API or live translation service. Codex account availability, usage limits and any applicable plan limits still apply. The old Japanese article remains byte-for-byte in `_translations/reference/ja/` and is reused rather than regenerated.

New articles can be committed as English-only and fall back to English while translations are missing. A language enters `_data/locales.yml` after its UI and categories pass completeness checks. Each article falls back independently when its translation is missing or outdated. All 20 initial languages are available. See `_data/locales.yml` for the list.

## Categories

Categories are defined in `_data/categories.yml`. The homepage navigation, category labels and article tags come from this data. Add a category with a stable `id`, an English label, and an optional `children` list. Update all catalogs after changing IDs or English labels. Assign one or more category IDs in article front matter. Empty categories remain visible and return an empty result.

## Localization and URLs

The browser preference list (`navigator.languages`, then `navigator.language`) selects the first available language. Regional tags such as `ja-JP` normalize to `ja`; unsupported languages fall back to English. No language selector or third-party translation widget is used. The same canonical article URL serves localized material when available.

Article URLs use `/posts/<article-id>/`, independent of category and language. Static compatibility pages retain the prior English and Japanese article paths. With JavaScript enabled, the old paths immediately use `location.replace()` while preserving query strings and fragments; without JavaScript, the page offers a direct canonical link and an archived discussion search link. The canonical URL uses giscus `specific` mapping with the former English pathname as its term, so it can reuse the existing English discussion across all displayed languages. The former Japanese discussion remains separate and is linked from the canonical page. This mapping must still be confirmed against the live Discussions repository before deployment.

The single-URL approach has an indexing tradeoff: crawlers that do not execute browser language detection will index the English source. The site does not emit language-specific canonical URLs or `hreflang` alternates, which would misrepresent one URL as several independently indexable documents.

## Hosting and analytics

GitHub Pages is built and deployed by GitHub Actions from `main`. Project Pages keep the `/blog/` base path. The shared layout contains one Cloudflare Web Analytics beacon with the existing token on regular pages. Legacy transfer pages leave analytics to their destination. Cloudflare dashboard settings and real browser beacon delivery must be verified by an account owner; no public visitor counter is present.

Owner-side analytics check: in Cloudflare **Web Analytics → Manage site**, confirm the registered hostname is `antivartual-cpu.github.io` (hostname only; `/blog/` is the GitHub Pages path), and compare its token with the unchanged layout token. In an administrator-controlled clean browser profile, open DevTools Network and Console, load the homepage and an article, and inspect `beacon.min.js` plus requests to `https://cloudflareinsights.com/cdn-cgi/rum`. Check the response headers for CSP and make sure the script and `cloudflareinsights.com` are not disallowed. Then check **Web Analytics** for page views and visitors after a few minutes. This verifies one clean test profile only; visitors' privacy settings and blockers remain respected.

Cloudflare setup documentation: <https://developers.cloudflare.com/web-analytics/get-started/>.

## Fonts

The site self-hosts the official Fusion Pixel Font 12px Monospaced WOFF2 release 2026.11.10. The WOFF2 files are subsets of the upstream glyph maps. CSS lists the same Unicode ranges used to build the subsets. CSS uses a shared Latin face and selects the Japanese, Korean, Simplified Chinese or Traditional Chinese face by document language and Unicode range. Self-hosted Noto Sans subsets provide Arabic, Devanagari and Thai shaping and cover Vietnamese characters missing from Fusion Pixel. Indonesian uses the shared pixel face. The Noto notices are in `assets/fonts/noto/OFL.txt`. Individual missing glyphs use the installed fallback fonts. The upstream release and component notices are included under `assets/fonts/fusion-pixel/`.

[Upstream release](https://github.com/TakWolf/fusion-pixel-font/releases/tag/2026.11.10)

See [publishing instructions](scripts/PUBLISHING.md) and the [validation and deployment log](scripts/UPGRADE-REVIEW.md).
