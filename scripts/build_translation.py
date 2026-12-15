#!/usr/bin/env python3
"""Build one static translation payload from a reviewed Markdown translation.

Translations stay in _translations/reference/<lang>/<article-id>.md. Generated
JSON is a delivery artifact under assets/i18n and is loaded only for the
reader's selected language. This script never translates or calls a service.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
from pathlib import Path

import yaml
from markdown_it import MarkdownIt

ROOT = Path(__file__).resolve().parents[1]
SOURCE_RE = re.compile(r"^---\s*\n(.*?)\n---\s*\n(.*)$", re.S)


def read_markdown(path: Path) -> tuple[dict, str, str]:
    raw = path.read_text(encoding="utf-8")
    match = SOURCE_RE.match(raw)
    if not match:
        raise ValueError(f"Missing YAML front matter: {path}")
    metadata = yaml.safe_load(match.group(1)) or {}
    body = match.group(2)
    return metadata, body, raw


def digest_source(path: Path) -> str:
    metadata, body, _ = read_markdown(path)
    relevant = {
        key: metadata[key]
        for key in ("title", "description", "image_alt", "translation_version")
        if key in metadata
    }
    stable = json.dumps(relevant, ensure_ascii=False, sort_keys=True) + "\n" + body
    return hashlib.sha256(stable.encode("utf-8")).hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("article", help="Stable article ID, e.g. cassetteman-story")
    parser.add_argument("language", help="Reviewed translation language code")
    parser.add_argument("--refresh-reviewed", action="store_true", help="Accept a reviewed translation against the current English source")
    args = parser.parse_args()

    source_path = next(iter((ROOT / "_posts").glob(f"*-{args.article}.md")), None)
    if source_path is None:
        raise SystemExit(f"No English source found for {args.article}")
    source_meta, _, _ = read_markdown(source_path)
    if source_meta.get("article_id") != args.article:
        raise SystemExit("English source article_id does not match the requested ID")
    generated_path = ROOT / "_translations" / "generated" / args.language / f"{args.article}.md"
    reference_path = ROOT / "_translations" / "reference" / args.language / f"{args.article}.md"
    translation_path = generated_path if generated_path.exists() else reference_path
    if not translation_path.exists():
        raise SystemExit(f"Reviewed translation is missing: {translation_path.relative_to(ROOT)}")
    translation_meta, translation_body, _ = read_markdown(translation_path)
    source_hash = digest_source(source_path)
    output = ROOT / "assets" / "i18n" / args.language / "posts" / f"{args.article}.json"
    if output.exists() and not args.refresh_reviewed:
        current = json.loads(output.read_text(encoding="utf-8"))
        if current.get("sourceSha256") != source_hash:
            raise SystemExit("Translation is outdated. Review/update its Markdown, then rerun with --refresh-reviewed.")
        print(f"Up to date: {output.relative_to(ROOT)}")
        return 0

    renderer = MarkdownIt("commonmark", {"html": True, "linkify": False, "typographer": False})
    payload = {
        "articleId": args.article,
        "language": args.language,
        "translationVersion": int(source_meta.get("translation_version", 1)),
        "translationProvider": str(translation_meta.get("translation_provider", "reviewed-reference")),
        "sourceSha256": source_hash,
        "title": str(translation_meta.get("title", "")),
        "description": str(translation_meta.get("description", "")),
        "imageAlt": str(translation_meta.get("image_alt", "")),
        "bodyHtml": renderer.render(translation_body),
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")

    raw = source_path.read_text(encoding="utf-8")
    if re.search(r"(?m)^translation_source_sha256:.*$", raw):
        raw = re.sub(r"(?m)^translation_source_sha256:.*$", f"translation_source_sha256: {source_hash}", raw, count=1)
    else:
        raw = raw.replace("translation_version: 1\n", f"translation_version: 1\ntranslation_source_sha256: {source_hash}\n", 1)
    source_path.write_text(raw, encoding="utf-8")
    print(f"Built {output.relative_to(ROOT)} for source {source_hash[:12]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
