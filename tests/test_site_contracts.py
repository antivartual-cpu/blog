import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
import re

import yaml

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from build_translation import digest_source, read_markdown  # noqa: E402
from publish_article import (  # noqa: E402
    LANGUAGES, article_current, catalog_current, catalog_source,
    translation_prompt, validate_markdown, url_is_equivalent,
)


CASSETTEMAN = ROOT / "_posts/2026-12-07-cassetteman-story.md"


class SiteContracts(unittest.TestCase):
    def test_build_excludes_development_only_files(self):
        config = yaml.safe_load((ROOT / "_config.yml").read_text(encoding="utf-8"))
        self.assertTrue({"tests", "scripts", "_translations"}.issubset(set(config["exclude"])))

    def test_only_one_editable_english_post_exists(self):
        posts = sorted((ROOT / "_posts").glob("*.md"))
        self.assertTrue(all(read_markdown(post)[0]["lang"] == "en" for post in posts))
        metadata, _, _ = read_markdown(CASSETTEMAN)
        self.assertEqual(metadata["lang"], "en")
        self.assertEqual(metadata["article_id"], "cassetteman-story")
        self.assertEqual(metadata["permalink"], "/posts/cassetteman-story/")

    def test_existing_japanese_article_is_preserved_byte_for_byte(self):
        old = subprocess.run(
            ["git", "show", "HEAD:_posts/2026-12-07-cassetteman-story-ja.md"],
            cwd=ROOT, check=True, capture_output=True,
        ).stdout
        saved = (ROOT / "_translations/reference/ja/cassetteman-story.md").read_bytes()
        self.assertEqual(saved, old)

    def test_english_article_body_is_preserved_from_the_previous_source(self):
        old = subprocess.run(
            ["git", "show", "HEAD:_posts/2026-12-07-cassetteman-story-en.md"],
            cwd=ROOT, check=True, capture_output=True, text=True,
        ).stdout
        new = CASSETTEMAN.read_text(encoding="utf-8")
        old_body = old.split("---", 2)[2].lstrip("\n")
        new_body = new.split("---", 2)[2].lstrip("\n")
        self.assertEqual(new_body, old_body)

    def test_category_configuration_is_unique_and_article_assignments_exist(self):
        categories = yaml.safe_load((ROOT / "_data/categories.yml").read_text(encoding="utf-8"))
        ids = []
        def collect(items):
            for item in items or []:
                ids.append(item["id"])
                collect(item.get("children"))
        collect(categories)
        self.assertEqual(len(ids), len(set(ids)))
        self.assertEqual(set(item["id"] for item in categories), {
            "software", "linux-os", "ai", "music-dtm", "3d-video", "hardware", "experiment", "column"
        })
        source, _, _ = read_markdown(CASSETTEMAN)
        self.assertTrue(set(source["categories"]).issubset(set(ids)))

    def test_translation_is_static_language_specific_and_current(self):
        source = CASSETTEMAN
        payload_path = ROOT / "assets/i18n/ja/posts/cassetteman-story.json"
        payload = json.loads(payload_path.read_text(encoding="utf-8"))
        self.assertEqual(payload["articleId"], "cassetteman-story")
        self.assertEqual(payload["language"], "ja")
        self.assertEqual(payload["sourceSha256"], digest_source(source))
        self.assertGreater(len(payload["bodyHtml"]), 1000)
        self.assertIn("<h2", payload["bodyHtml"])

    def test_legacy_paths_and_shared_canonical_discussion_contract(self):
        pages = list((ROOT / "redirects").glob("*.md"))
        routes = {read_markdown(path)[0]["permalink"] for path in pages}
        self.assertEqual(routes, {
            "/articles/2026/12/07/cassetteman-story-en/",
            "/articles/2026/12/07/cassetteman-story-ja/",
        })
        for path in pages:
            meta, _, _ = read_markdown(path)
            self.assertEqual(meta["legacy_target"], "/posts/cassetteman-story/")
            self.assertTrue(meta["sitemap"] is False)
        locale = (ROOT / "assets/js/locale.js").read_text(encoding="utf-8")
        default = (ROOT / "_layouts/default.html").read_text(encoding="utf-8")
        self.assertIn("mapping: 'specific'", locale)
        self.assertIn("term: slot.dataset.term", locale)
        article, _, _ = read_markdown(ROOT / "_posts/2026-12-07-cassetteman-story.md")
        self.assertEqual(article["discussion_term"], "/blog/articles/2026/12/07/cassetteman-story-en/")
        self.assertIn("discussions_q=%2Fblog%2Farticles%2F2026%2F12%2F07%2Fcassetteman-story-ja%2F", article["archived_discussion_url"])
        self.assertIn('data-repo-id="R_kgDOWKLHCg"', (ROOT / "_layouts/post.html").read_text(encoding="utf-8"))
        self.assertIn("legacy_target", default)

    def test_analytics_token_and_shared_beacon_are_preserved_once(self):
        layout = (ROOT / "_layouts/default.html").read_text(encoding="utf-8")
        self.assertEqual(layout.count("static.cloudflareinsights.com/beacon.min.js"), 1)
        self.assertEqual(layout.count("27b387c0a7184cbc88bfe57f9e775b60"), 1)
        self.assertIn("data-cf-beacon", layout)

    def test_localization_advertises_complete_interface_catalogs(self):
        locales = yaml.safe_load((ROOT / "_data/locales.yml").read_text(encoding="utf-8"))
        ui, categories, catalog_hash = catalog_source()
        complete = ["en"] + [
            language for language in LANGUAGES
            if catalog_current(language, catalog_hash, ui, categories)
        ]
        self.assertEqual(locales["available"], complete)
        self.assertEqual(set(locales["planned"]), set(LANGUAGES) - set(complete))

    def test_existing_article_has_current_translations_for_all_nineteen_locales(self):
        for language in LANGUAGES:
            with self.subTest(language=language):
                self.assertTrue(article_current("cassetteman-story", language, digest_source(CASSETTEMAN)))

    def test_codex_workflow_targets_all_nineteen_non_english_locales(self):
        self.assertEqual(set(LANGUAGES), {
            "ja", "ko", "zh-Hans", "zh-Hant", "de", "fr", "es", "it", "pt", "ru", "uk", "pl", "nl", "tr", "ar", "hi", "th", "vi", "id"
        })
        self.assertEqual(LANGUAGES["ar"][1], "rtl")

    def test_current_japanese_translation_and_catalog_pass_completeness_checks(self):
        _, _, catalog_hash = catalog_source()
        source = CASSETTEMAN
        source_hash = digest_source(source)
        self.assertTrue(catalog_current("ja", catalog_hash, *catalog_source()[:2]))
        self.assertTrue(article_current("cassetteman-story", "ja", source_hash))
        translated = read_markdown(ROOT / "_translations/reference/ja/cassetteman-story.md")[1]
        validate_markdown(read_markdown(source)[1], translated, "ja", allow_legacy_variance=True)

    def test_relevant_source_hash_ignores_category_and_date_changes(self):
        original = "---\ntitle: Example\ndescription: Summary\ndate: 2026-12-15\ncategories: [software]\ntranslation_version: 1\n---\nText.\n"
        changed = "---\ntitle: Example\ndescription: Summary\ndate: 2027-01-01\ncategories: [ai, column]\ntranslation_version: 1\n---\nText.\n"
        with tempfile.TemporaryDirectory() as directory:
            a = Path(directory) / "a.md"
            b = Path(directory) / "b.md"
            a.write_text(original, encoding="utf-8")
            b.write_text(changed, encoding="utf-8")
            self.assertEqual(digest_source(a), digest_source(b))
            b.write_text(changed.replace("Text.", "Changed."), encoding="utf-8")
            self.assertNotEqual(digest_source(a), digest_source(b))

    def test_links_keep_destinations_except_explicit_storefront_locale(self):
        self.assertTrue(url_is_equivalent(
            "https://apps.apple.com/us/app/cassetteman/id6826338879",
            "https://apps.apple.com/jp/app/cassetteman/id6826338879",
        ))
        self.assertFalse(url_is_equivalent(
            "https://apps.apple.com/us/app/cassetteman/id6826338879",
            "https://apps.apple.com/jp/app/other-app/id6826338879",
        ))

    def test_catalog_covers_every_static_interface_and_category_label(self):
        english = json.loads((ROOT / "assets/i18n/en/catalog.json").read_text(encoding="utf-8"))
        html = "\n".join(path.read_text(encoding="utf-8") for path in [
            ROOT / "index.html", ROOT / "about.md", ROOT / "404.html",
            *sorted((ROOT / "_layouts").glob("*.html")),
        ])
        markup_keys = set(re.findall(r'data-i18n(?:-placeholder)?="([^"]+)"', html))
        self.assertTrue(markup_keys.issubset(english["ui"].keys()))
        _, categories, _ = catalog_source()
        self.assertEqual(set(english["categories"]), set(categories))

    def test_codex_prompt_can_update_catalog_without_regenerating_article(self):
        ui, categories, _ = catalog_source()
        prompt = translation_prompt(
            "de", ui, categories,
            {"title": "Example", "description": "Summary", "image_alt": ""},
            "A source paragraph.", need_article=False, need_catalog=True,
        )
        self.assertIn('"ui"', prompt)
        self.assertNotIn('"bodyMarkdown"', prompt)
        self.assertIn('"language":"de"', prompt)


if __name__ == "__main__":
    unittest.main()
