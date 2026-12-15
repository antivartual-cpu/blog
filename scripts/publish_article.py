#!/usr/bin/env python3
"""Codex-assisted static localization, validation, build, and test workflow."""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import yaml
from markdown_it import MarkdownIt

from build_translation import ROOT, SOURCE_RE, digest_source, read_markdown

LANGUAGES = {
    "ja": ("Japanese", "ltr"), "ko": ("Korean", "ltr"),
    "zh-Hans": ("Simplified Chinese", "ltr"), "zh-Hant": ("Traditional Chinese", "ltr"),
    "de": ("German", "ltr"), "fr": ("French", "ltr"), "es": ("Spanish", "ltr"),
    "it": ("Italian", "ltr"), "pt": ("Portuguese", "ltr"), "ru": ("Russian", "ltr"),
    "uk": ("Ukrainian", "ltr"), "pl": ("Polish", "ltr"), "nl": ("Dutch", "ltr"),
    "tr": ("Turkish", "ltr"), "ar": ("Arabic", "rtl"), "hi": ("Hindi", "ltr"),
    "th": ("Thai", "ltr"), "vi": ("Vietnamese", "ltr"), "id": ("Indonesian", "ltr"),
}


def load_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def catalog_source() -> tuple[dict, dict, str]:
    english = load_json(ROOT / "assets/i18n/en/catalog.json")
    categories_yaml = yaml.safe_load((ROOT / "_data/categories.yml").read_text(encoding="utf-8"))
    category_labels: dict[str, str] = {}

    def collect(items):
        for item in items or []:
            category_labels[item["id"]] = str(item["label"]["en"])
            collect(item.get("children"))

    collect(categories_yaml)
    source = {"ui": english["ui"], "categories": category_labels}
    fingerprint = hashlib.sha256(json.dumps(source, ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()
    return source["ui"], category_labels, fingerprint


def markdown_contract(source: str) -> tuple[list[str], list[str], list[str], list[str]]:
    parser = MarkdownIt("default").enable(["table", "strikethrough"])
    tokens = parser.parse(source)
    blocks: list[str] = []
    inline_format: list[str] = []
    destinations: list[str] = []
    code: list[str] = []
    for token in tokens:
        if token.type == "inline":
            for child in token.children or []:
                if child.type not in {"text", "text_special"}:
                    inline_format.append(child.type)
                if child.type == "link_open":
                    destinations.append(dict(child.attrs or []).get("href", ""))
                elif child.type == "image":
                    destinations.append(dict(child.attrs or []).get("src", ""))
                elif child.type == "code_inline":
                    code.append(child.content)
                elif child.type == "html_inline":
                    code.append(child.content)
        else:
            if token.type in {"fence", "code_block"}:
                code.append(token.content)
                blocks.append(f"{token.type}:{token.info}")
            else:
                blocks.append(token.type)
    html_tags = re.findall(r"</?[A-Za-z][^>]*>", source)
    return blocks, inline_format, destinations, code + html_tags


def url_is_equivalent(source: str, translated: str) -> bool:
    if source == translated:
        return True
    from urllib.parse import urlsplit

    a, b = urlsplit(source), urlsplit(translated)
    ap, bp = a.path.strip("/").split("/"), b.path.strip("/").split("/")
    if (a.scheme, a.netloc, a.query, a.fragment) != (b.scheme, b.netloc, b.query, b.fragment):
        return False
    if len(ap) < 3 or len(ap) != len(bp) or ap[1:] != bp[1:]:
        return False
    return ap[0] in {"us", "gb", "jp", "kr", "cn", "tw", "br", "de", "fr", "es", "it"} and bp[0] in {"us", "gb", "jp", "kr", "cn", "tw", "br", "de", "fr", "es", "it"}


def validate_markdown(source: str, translated: str, language: str, *, allow_legacy_variance: bool = False) -> None:
    if not translated.strip():
        raise ValueError(f"{language}: translated article body is empty")
    expected = markdown_contract(source)
    actual = markdown_contract(translated)
    significant_blocks = {"heading_open", "heading_close", "blockquote_open", "blockquote_close",
                          "bullet_list_open", "bullet_list_close", "ordered_list_open", "ordered_list_close",
                          "list_item_open", "list_item_close", "table_open", "table_close", "thead_open",
                          "thead_close", "tbody_open", "tbody_close", "tr_open", "tr_close", "th_open",
                          "th_close", "td_open", "td_close", "hr"}
    if allow_legacy_variance:
        source_blocks = [x for x in expected[0] if x in significant_blocks or x.startswith(("fence:", "code_block:"))]
        translated_blocks = [x for x in actual[0] if x in significant_blocks or x.startswith(("fence:", "code_block:"))]
    else:
        source_blocks, translated_blocks = expected[0], actual[0]
    if source_blocks != translated_blocks:
        raise ValueError(f"{language}: block Markdown structure changed")
    source_inline, translated_inline = expected[1], actual[1]
    if allow_legacy_variance:
        source_inline = [x for x in source_inline if x not in {"em_open", "em_close"}]
        translated_inline = [x for x in translated_inline if x not in {"em_open", "em_close"}]
    if source_inline != translated_inline:
        raise ValueError(f"{language}: inline formatting structure changed")
    source_urls, translated_urls = expected[2], actual[2]
    if len(source_urls) != len(translated_urls) or any(not url_is_equivalent(a, b) for a, b in zip(source_urls, translated_urls)):
        raise ValueError(f"{language}: links or media URLs changed")
    if expected[3] != actual[3]:
        raise ValueError(f"{language}: code or raw HTML changed")


def validate_result(result: dict, language: str, source_body: str, ui: dict, categories: dict,
                    *, need_article: bool, need_catalog: bool) -> None:
    if result.get("language") != language:
        raise ValueError(f"Codex returned language {result.get('language')!r}, expected {language!r}")
    if need_article:
        article = result.get("article")
        if not isinstance(article, dict):
            raise ValueError(f"{language}: missing article object")
        for key in ("title", "description", "bodyMarkdown"):
            if not isinstance(article.get(key), str) or not article[key].strip():
                raise ValueError(f"{language}: article.{key} is missing or empty")
        if "imageAlt" not in article or not isinstance(article["imageAlt"], str):
            raise ValueError(f"{language}: article.imageAlt must be present, including when empty")
        validate_markdown(source_body, article["bodyMarkdown"], language)
    if need_catalog:
        actual_ui = result.get("ui")
        if not isinstance(actual_ui, dict) or set(actual_ui) != set(ui) or any(not isinstance(v, str) or not v.strip() for v in actual_ui.values()):
            raise ValueError(f"{language}: UI keys are incomplete or contain empty values")
        actual_categories = result.get("categories")
        if not isinstance(actual_categories, dict) or set(actual_categories) != set(categories) or any(not isinstance(v, str) or not v.strip() for v in actual_categories.values()):
            raise ValueError(f"{language}: category IDs are incomplete or contain empty values")


def parse_model_json(message: str) -> dict:
    message = message.strip()
    if message.startswith("```"):
        message = re.sub(r"^```(?:json)?\s*|\s*```$", "", message, flags=re.I)
    decoder = json.JSONDecoder()
    for index, char in enumerate(message):
        if char == "{":
            try:
                value, _ = decoder.raw_decode(message[index:])
            except json.JSONDecodeError:
                continue
            if isinstance(value, dict):
                return value
    raise ValueError("Codex output did not contain a JSON object")


def translation_prompt(language: str, ui: dict, categories: dict, article: dict, body: str,
                       *, need_article: bool, need_catalog: bool) -> str:
    lang_name, _ = LANGUAGES[language]
    source = {}
    if need_catalog:
        source.update({"ui": ui, "categories": categories})
    if need_article:
        source["article"] = {
            "title": article["title"], "description": article.get("description", ""),
            "imageAlt": article.get("image_alt", ""), "bodyMarkdown": body,
        }
    shape = []
    if need_catalog:
        shape.append('"ui":{...all input UI keys...},"categories":{...all input category IDs...}')
    if need_article:
        shape.append('"article":{"title":"...","description":"...","imageAlt":"...","bodyMarkdown":"..."}')
    requested_tasks = []
    if need_catalog:
        requested_tasks.append("Translate every human-readable UI string and category label naturally.")
    if need_article:
        requested_tasks.append("Translate the article title, description, image alt text, and every article sentence naturally.")
    return f"""Translate the English publishing data into {lang_name} ({language}).

Return exactly one JSON object with this shape and no surrounding commentary:
{{"language":"{language}",{','.join(shape)}}}

Rules:
- {' '.join(requested_tasks)}
- Preserve proper names, product names, software identifiers, technical terminology, URLs, Markdown destinations, inline code, fenced code, commands, paths, and parameters exactly.
- Preserve paragraph, heading, list, quote, emphasis, table, image, and link structure exactly. Translate only human-readable text and image alt text.
- Do not add or remove claims, links, media, code, or sections.
- Use appropriate {lang_name} regional conventions. For Arabic, return natural right-to-left Arabic text.
- Keep JSON valid and escape all embedded newlines and quotation marks.

English source data follows:
{source}
"""


def call_codex(prompt: str) -> dict:
    executable = shutil.which("codex")
    if not executable:
        raise RuntimeError("Codex CLI was not found on PATH. Run this workflow in the logged-in Codex host environment.")
    with tempfile.TemporaryDirectory(prefix="antivirtual-translation-") as tmp:
        output = Path(tmp) / "codex-output.json"
        try:
            run = subprocess.run(
                [executable, "exec", "--sandbox", "read-only", "--ephemeral", "-o", str(output)],
                input=prompt, text=True, capture_output=True, cwd=ROOT, timeout=1800,
            )
        except subprocess.TimeoutExpired as exc:
            raise RuntimeError("Codex translation timed out; no translation files were changed") from exc
        if run.returncode != 0:
            message = (run.stderr or run.stdout).strip()[-1200:]
            raise RuntimeError(f"Codex translation failed ({run.returncode}): {message}")
        if not output.exists():
            raise RuntimeError("Codex completed without an output message")
        return parse_model_json(output.read_text(encoding="utf-8"))


def catalog_current(language: str, source_hash: str, ui: dict, categories: dict) -> bool:
    path = ROOT / "assets" / "i18n" / language / "catalog.json"
    if not path.exists():
        return False
    try:
        catalog = load_json(path)
        return (catalog.get("language") == language and catalog.get("sourceSha256") == source_hash
                and catalog.get("direction") == LANGUAGES[language][1]
                and set(catalog.get("ui", {})) == set(ui)
                and all(isinstance(value, str) and value.strip() for value in catalog.get("ui", {}).values())
                and set(catalog.get("categories", {})) == set(categories)
                and all(isinstance(value, str) and value.strip() for value in catalog.get("categories", {}).values()))
    except (ValueError, OSError):
        return False


def article_current(article_id: str, language: str, source_hash: str) -> bool:
    path = ROOT / "assets" / "i18n" / language / "posts" / f"{article_id}.json"
    if not path.exists():
        return False
    try:
        payload = load_json(path)
        source_path = next(iter((ROOT / "_posts").glob(f"*-{article_id}.md")))
        source_meta, source_body, _ = read_markdown(source_path)
        expected_url = f"/assets/i18n/{language}/posts/{article_id}.json"
        generated = ROOT / "_translations/generated" / language / f"{article_id}.md"
        reference = ROOT / "_translations/reference" / language / f"{article_id}.md"
        translation_path = generated if generated.exists() else reference
        translation_meta, translation_body, _ = read_markdown(translation_path)
        validate_markdown(source_body, translation_body, language,
                          allow_legacy_variance=translation_meta.get("translation_provider") != "Codex-assisted")
        renderer = MarkdownIt("commonmark", {"html": True, "linkify": False, "typographer": False})
        return (
            payload.get("articleId") == article_id
            and payload.get("language") == language
            and payload.get("sourceSha256") == source_hash
            and source_meta.get("translation_files", {}).get(language) == expected_url
            and payload.get("translationVersion") == int(source_meta.get("translation_version", 1))
            and payload.get("title") == translation_meta.get("title")
            and payload.get("description") == translation_meta.get("description")
            and payload.get("imageAlt", "") == translation_meta.get("image_alt", "")
            and payload.get("bodyHtml") == renderer.render(translation_body)
        )
    except (ValueError, OSError, StopIteration, KeyError):
        return False


def write_translation_markdown(path: Path, language: str, article_id: str, source_meta: dict, translated: dict) -> None:
    metadata = {
        "layout": "post", "article_id": article_id, "lang": language,
        "translation_provider": "Codex-assisted", "translation_version": source_meta.get("translation_version", 1),
        "title": translated["title"], "description": translated["description"], "image_alt": translated["imageAlt"],
    }
    front = yaml.safe_dump(metadata, allow_unicode=True, sort_keys=False).rstrip()
    content = f"---\n{front}\n---\n{translated['bodyMarkdown'].rstrip()}\n"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")


def add_translation_path(source_path: Path, language: str, url: str) -> None:
    metadata, body, _ = read_markdown(source_path)
    translations = dict(metadata.get("translation_files", {}))
    translations[language] = url
    metadata["translation_files"] = translations
    front = yaml.safe_dump(metadata, allow_unicode=True, sort_keys=False).rstrip()
    source_path.write_text(f"---\n{front}\n---\n{body}", encoding="utf-8")


def write_catalog(language: str, direction: str, ui: dict, categories: dict, source_hash: str) -> None:
    catalog = {"language": language, "direction": direction, "version": 1,
               "sourceSha256": source_hash, "translationProvider": "Codex-assisted",
               "ui": ui, "categories": categories}
    path = ROOT / "assets" / "i18n" / language / "catalog.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(catalog, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")


def update_available_languages(ui: dict, categories: dict, catalog_hash: str, article_sources: list[Path]) -> None:
    complete = ["en"]
    for language in LANGUAGES:
        if not catalog_current(language, catalog_hash, ui, categories):
            continue
        complete.append(language)
    config_path = ROOT / "_data/locales.yml"
    data = yaml.safe_load(config_path.read_text(encoding="utf-8"))
    data["available"] = complete
    data["planned"] = [language for language in LANGUAGES if language not in complete]
    data["direction"] = {language: ("rtl" if language == "ar" else "ltr") for language in complete}
    config_path.write_text(yaml.safe_dump(data, allow_unicode=True, sort_keys=False), encoding="utf-8")


def build_and_test() -> None:
    subprocess.run(["bash", "scripts/validate.sh"], cwd=ROOT, check=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--article", required=True, help="Stable article_id from English front matter")
    parser.add_argument("--language", action="append", choices=sorted(LANGUAGES), help="Limit to one or more locales; default is all missing locales")
    parser.add_argument("--dry-run", action="store_true", help="List missing or stale outputs without invoking Codex")
    parser.add_argument("--no-build", action="store_true", help="Generate and validate translations without Jekyll build/tests")
    parser.add_argument("--input-dir", type=Path, help="Read translations from <locale>.json instead of invoking Codex")
    parser.add_argument("--subset-fonts", action="store_true", help="Regenerate CJK content subsets even in prepare-only mode")
    parser.add_argument("--prepare-only", action="store_true", help="Write validated translation assets without build or test execution")
    args = parser.parse_args()

    if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", args.article):
        raise ValueError("Article ID must be a lowercase URL slug")
    matches = sorted((ROOT / "_posts").glob(f"*-{args.article}.md"))
    source_path = matches[0] if len(matches) == 1 else None
    if source_path is None:
        raise SystemExit(f"English source not found for article ID {args.article}")
    source_meta, source_body, _ = read_markdown(source_path)
    if source_meta.get("article_id") != args.article or source_meta.get("lang") != "en":
        raise SystemExit("Article ID or source language metadata is invalid")
    ui, categories, catalog_hash = catalog_source()
    if source_meta.get("permalink") != f"/posts/{args.article}/":
        raise ValueError("The permalink must match the permanent article ID")
    assigned = source_meta.get("categories")
    if not isinstance(assigned, list) or not assigned or any(
        not isinstance(category, str) or category not in categories for category in assigned
    ):
        raise ValueError("Assign at least one valid category ID in front matter")
    languages = args.language or list(LANGUAGES)
    source_hash = digest_source(source_path)
    missing = [language for language in languages if not (
        article_current(args.article, language, source_hash)
        and catalog_current(language, catalog_hash, ui, categories)
    )]
    if args.dry_run:
        print(f"Article: {args.article}; source SHA-256: {source_hash}")
        print("Missing or stale locales: " + (", ".join(missing) if missing else "none"))
        return 0

    staged: dict[str, tuple[dict, bool, bool]] = {}
    for language in missing:
        need_article = not article_current(args.article, language, source_hash)
        need_catalog = not catalog_current(language, catalog_hash, ui, categories)
        prompt = translation_prompt(language, ui, categories, source_meta, source_body,
                                    need_article=need_article, need_catalog=need_catalog)
        translated = load_json(args.input_dir / f"{language}.json") if args.input_dir else call_codex(prompt)
        validate_result(translated, language, source_body, ui, categories,
                        need_article=need_article, need_catalog=need_catalog)
        staged[language] = (translated, need_article, need_catalog)

    all_sources = list((ROOT / "_posts").glob("*.md"))
    for language, (translated, need_article, need_catalog) in staged.items():
        direction = LANGUAGES[language][1]
        if need_article:
            generated = ROOT / "_translations/generated" / language / f"{args.article}.md"
            write_translation_markdown(generated, language, args.article, source_meta, translated["article"])
            result = subprocess.run([sys.executable, "scripts/build_translation.py", args.article, language, "--refresh-reviewed"], cwd=ROOT, check=False)
            if result.returncode:
                raise SystemExit(f"Static article generation failed for {language}")
            add_translation_path(source_path, language, f"/assets/i18n/{language}/posts/{args.article}.json")
        if need_catalog:
            write_catalog(language, direction, translated["ui"], translated["categories"], catalog_hash)

    update_available_languages(ui, categories, catalog_hash, all_sources)
    if args.subset_fonts or not (args.prepare_only or args.no_build):
        subprocess.run([sys.executable, "scripts/subset_fonts.py"], cwd=ROOT, check=True)
    if args.prepare_only:
        print(f"Prepared {args.article}; wrote {len(staged)} validated locale(s).")
        return 0
    if args.no_build:
        subprocess.run([sys.executable, "-m", "unittest", "discover", "-s", "tests", "-v"], cwd=ROOT, check=True)
        for script in ("assets/js/locale.js", "assets/js/search.js"):
            if not shutil.which("node"):
                raise RuntimeError("Node.js is required for JavaScript syntax validation")
            subprocess.run(["node", "--check", script], cwd=ROOT, check=True)
    else:
        build_and_test()
    print(f"Prepared {args.article}; generated {len(staged)} locale(s), validated Markdown/URLs/code/UI/categories, updated locale coverage.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (RuntimeError, ValueError) as error:
        raise SystemExit(f"ERROR: {error}")
