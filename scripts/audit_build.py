"""Validate generated routes, analytics placement and deployment exclusions."""
from pathlib import Path
import sys
from html.parser import HTMLParser
from xml.etree import ElementTree

root = Path(sys.argv[1])
excluded = {".git", ".bundle", "vendor", "tests", "scripts", "backups",
            "_translations", "Gemfile", "Gemfile.lock", "__pycache__"}
for path in root.rglob("*"):
    assert path.name not in excluded and not path.name.endswith((".tar.gz", ".gem", ".zip")), path

class Page(HTMLParser):
    def __init__(self, path):
        super().__init__()
        self.canonical = []
        self.beacons = []
        self.feed(path.read_text())
    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "link" and attrs.get("rel") == "canonical":
            self.canonical.append(attrs["href"])
        if tag == "script" and "data-cf-beacon" in attrs:
            self.beacons.append(attrs)

url = "https://antivartual-cpu.github.io/blog/posts/cassetteman-story/"
for path in root.rglob("*.html"):
    page = Page(path)
    legacy = path.relative_to(root).parts[0] == "articles"
    assert len(page.beacons) == (0 if legacy else 1), path
    assert len(page.canonical) == 1, path
    if legacy or path.parent.name == "cassetteman-story":
        assert page.canonical == [url], path
for filename in ("feed.xml", "sitemap.xml"):
    path = root / filename
    ElementTree.parse(path)
    text = path.read_text()
    assert url in text and "/articles/2026/12/07/cassetteman-story-" not in text
print("Generated analytics, canonical URLs, RSS, sitemap and exclusions passed")

import json
import shutil
import subprocess

def glyphs(path):
    ranges = subprocess.check_output(["fc-query", "--format", "%{charset}", path], text=True)
    coverage = set()
    for item in ranges.split():
        start, _, end = item.partition("-")
        coverage.update(range(int(start, 16), int(end or start, 16) + 1))
    return coverage

if shutil.which("fc-query"):
    fonts = root / "assets/fonts"
    latin = glyphs(next((fonts / "fusion-pixel").glob("*-latin.subset.woff2")))
    cjk = {"ja": "ja", "ko": "ko", "zh-Hans": "zh_hans", "zh-Hant": "zh_hant"}
    noto = {"ar": "Arabic", "hi": "Devanagari", "th": "Thai", "vi": "Vietnamese"}
    for catalog_path in sorted(root.glob("assets/i18n/*/catalog.json")):
        catalog = json.loads(catalog_path.read_text())
        language = catalog["language"]
        covered = set(latin)
        if language in cjk:
            covered |= glyphs(next((fonts / "fusion-pixel").glob(f"*-{cjk[language]}.subset.woff2")))
        if language in noto:
            covered |= glyphs(fonts / "noto" / f"{noto[language]}.woff2")
        values = list(catalog["ui"].values()) + list(catalog["categories"].values())
        for post_path in catalog_path.parent.glob("posts/*.json"):
            post = json.loads(post_path.read_text())
            values.extend(post[key] for key in ("title", "description", "imageAlt", "bodyHtml"))
        used = {ord(char) for char in "".join(values) if not char.isspace()}
        missing = used - covered
        if language in cjk:
            small = next((fonts / "fusion-pixel").glob(f"*-{cjk[language]}.content.woff2"))
            assert small.stat().st_size < 50_000 or small.stat().st_size < next(
                (fonts / "fusion-pixel").glob(f"*-{cjk[language]}.subset.woff2")
            ).stat().st_size, small
            assert used - latin <= glyphs(small), f"{language}: regenerate the CJK content subset"
        assert not missing, f"{language}: missing glyphs {sorted(missing)}"
    print("Catalog and translated article glyph coverage passed")
else:
    print("Font coverage skipped: fc-query is unavailable")
