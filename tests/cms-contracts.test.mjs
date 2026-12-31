import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

test("admin points at the deployed Worker URL, not a placeholder", () => {
  const html = read("admin/index.html");
  assert.match(html, /antivirtual-cms-api\.antivartual\.workers\.dev/);
  assert.doesNotMatch(html, /REPLACE-WITH/);
});

test("translation languages cover all non-English locales", () => {
  const html = read("admin/index.html");
  const locales = read("_data/locales.yml");
  const available = [...locales.matchAll(/^- ([a-zA-Z-]+)$/gm)].map((m) => m[1]);
  for (const lang of available.filter((l) => l !== "en")) {
    assert.match(html, new RegExp(`<option value="${lang}">`), lang);
  }
});

test("article save preserves unmanaged front matter such as translation_files", () => {
  const js = read("admin/cms.js");
  assert.match(js, /preservedFront\(originalFront,/);
  assert.match(js, /originalFront=a\.front/);
});

test("scheduled publishing workflow is valid step YAML (no literal \\n)", () => {
  const yml = read(".github/workflows/publish-scheduled.yml");
  assert.doesNotMatch(yml, /publishing\\n/);
  assert.match(yml, /- name: Test scheduled publishing\n\s+run: node --test/);
});

test("worker refuses to overwrite the homepage and checks secrets", () => {
  const worker = read("cloudflare/worker.js");
  assert.match(worker, /p==="index\.md"\)return false/);
  assert.match(worker, /Worker secrets未設定/);
});

test("jekyll build excludes worker sources", () => {
  const config = read("_config.yml");
  assert.match(config, /- cloudflare/);
  assert.match(config, /- wrangler\.toml/);
});
