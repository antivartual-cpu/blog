"""Generate small first-choice CJK faces for current content using HarfBuzz."""
from html import unescape
import json
from pathlib import Path
import re
import shlex
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "assets"
FONT_DIR = ASSETS / "fonts/fusion-pixel"
CSS = ASSETS / "css/site.css"
FACES = {
    "ja": ("Japanese", "ja"),
    "ko": ("Korean", "ko"),
    "zh-Hans": ("Simplified", "zh_hans"),
    "zh-Hant": ("Traditional", "zh_hant"),
}
START = "/* BEGIN generated CJK content subsets */"
END = "/* END generated CJK content subsets */"


def coverage(path):
    found = subprocess.check_output(["fc-query", "--format", "%{charset}", path], text=True)
    result = set()
    for part in found.split():
        first, _, last = part.partition("-")
        result.update(range(int(first, 16), int(last or first, 16) + 1))
    return result


def compact(points):
    ranges = []
    for point in sorted(points):
        if ranges and ranges[-1][1] + 1 == point:
            ranges[-1][1] = point
        else:
            ranges.append([point, point])
    return ranges


def content_points(language):
    path = ASSETS / "i18n" / language
    catalog = json.loads((path / "catalog.json").read_text())
    strings = list(catalog["ui"].values()) + list(catalog["categories"].values())
    for post in (path / "posts").glob("*.json"):
        data = json.loads(post.read_text())
        strings.extend(data[key] for key in ("title", "description", "imageAlt", "bodyHtml"))
    return set(map(ord, unescape("".join(strings))))


def main():
    css = CSS.read_text()
    original = css.split(START, 1)[0].rstrip() if START in css else css.rstrip()
    groups = [START]
    staged = {}
    with tempfile.TemporaryDirectory() as temp:
        work = Path(temp)
        compiler = work / "font_subset"
        flags = shlex.split(subprocess.check_output(["pkg-config", "--cflags", "--libs", "harfbuzz-subset"], text=True))
        subprocess.run(["cc", str(ROOT / "scripts/font_subset.c"), *flags, "-o", str(compiler)], check=True)
        for lang, (family, slug) in FACES.items():
            full = next(FONT_DIR.glob(f"*-{slug}.subset.woff2"))
            web_ranges = re.search(rf'url\("[^"]*{re.escape(full.name)}"\)[^}}]*unicode-range:\s*([^;]+)', original)[1]
            allowed = set()
            for part in web_ranges.split(","):
                first, _, last = part.strip().removeprefix("U+").partition("-")
                allowed.update(range(int(first, 16), int(last or first, 16) + 1))
            points = content_points(lang) & coverage(full) & allowed
            if not points:
                raise ValueError(f"{lang}: empty content subset")
            ranges = compact(points)
            name = full.name.replace(".subset.woff2", ".content.woff2")
            compressed = work / "source.woff2"
            compressed.write_bytes(full.read_bytes())
            subprocess.run(["woff2_decompress", str(compressed)], check=True)
            out = work / name.replace(".woff2", ".ttf")
            subprocess.run([str(compiler), str(work / "source.ttf"), str(out),
                            *(f"{first:X}-{last:X}" for first, last in ranges)], check=True)
            subprocess.run(["woff2_compress", str(out)], check=True)
            subset = out.with_suffix(".woff2")
            if coverage(subset) != points:
                raise ValueError(f"{lang}: subset changed glyph coverage")
            staged[name] = subset.read_bytes()
            unicode_range = ",".join(f"U+{a:X}" if a == b else f"U+{a:X}-{b:X}" for a, b in ranges)
            groups.append(f'''@font-face {{
  font-family: "Fusion Pixel {family}";
  src: url("../fonts/fusion-pixel/{name}") format("woff2");
  font-display: swap;
  unicode-range: {unicode_range};
}}''')
            print(f"{lang}: {len(points)} glyphs, {full.stat().st_size} → {subset.stat().st_size} bytes")
    groups.append(END)
    for name, data in staged.items():
        (FONT_DIR / name).write_bytes(data)
    CSS.write_text(original + "\n\n" + "\n\n".join(groups) + "\n")


if __name__ == "__main__":
    main()
