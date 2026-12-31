#!/usr/bin/env node
// Prepare a temporary Jekyll source tree that includes due scheduled articles.
//
// The repository itself is never modified: the site source is copied to a
// build directory, and articles from `_scheduled/` whose publication date
// has arrived are copied into `<build>/_posts/`. Future articles, invalid
// articles, and collisions are left untouched in `_scheduled/` and reported
// as warnings. Nothing is committed or pushed, so publication does not
// depend on a GITHUB_TOKEN push triggering another workflow.
//
// Usage: node scripts/prepare-scheduled.mjs [--source DIR] [--dest DIR]
//        [--now ISO8601]   (defaults: source=".", dest="_build_src", now=now)
//
// Outputs (stdout, and $GITHUB_OUTPUT when set):
//   due_count  number of scheduled articles included in the build
//   due_hash   sha256 over the included target names + contents; lets the
//              workflow skip redeploying an unchanged site on schedule runs
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const args = process.argv.slice(2);
function opt(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const sourceDir = path.resolve(opt("--source", "."));
const destDir = path.resolve(opt("--dest", "_build_src"));
const nowArg = opt("--now", null);
const now = nowArg ? Date.parse(nowArg) : Date.now();
if (!Number.isFinite(now)) {
  console.error(`::error::Invalid --now value: ${nowArg}`);
  process.exit(1);
}
if (destDir === sourceDir) {
  console.error("::error::--dest must differ from --source");
  process.exit(1);
}

const warnings = [];
function warn(msg) {
  warnings.push(msg);
  console.log(`::warning::${msg}`);
}

// --- copy site source into the temporary build workspace -------------------
const SKIP = new Set([".git", "_site", "_build_src", "node_modules", "vendor", ".bundle"]);
fs.rmSync(destDir, { recursive: true, force: true });
fs.mkdirSync(destDir, { recursive: true });
// Copy entry by entry so --dest may live inside --source (e.g. _build_src).
for (const entry of fs.readdirSync(sourceDir)) {
  if (SKIP.has(entry)) continue;
  const from = path.join(sourceDir, entry);
  if (from === destDir) continue;
  fs.cpSync(from, path.join(destDir, entry), {
    recursive: true,
    filter: (src) => !SKIP.has(path.basename(src)),
  });
}

// --- strict front-matter date parsing --------------------------------------
// Accepted: YYYY-MM-DD [HH:MM[:SS]] [Z | +HHMM | +HH:MM]
// A missing timezone means Asia/Tokyo (JST, UTC+9, no DST).
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?\s*(Z|[+-]\d{2}:?\d{2})?$/;

function parseDateValue(raw) {
  const m = DATE_RE.exec(raw.trim());
  if (!m) return null;
  const [, y, mo, d, hh = "00", mm = "00", ss = "00", tz] = m;
  const [Y, Mo, D, H, Mi, S] = [y, mo, d, hh, mm, ss].map(Number);
  if (H > 23 || Mi > 59 || S > 59) return null;
  // Reject non-existent calendar dates (e.g. 2026-02-30) instead of
  // letting Date silently roll them into the next month.
  const probe = new Date(Date.UTC(Y, Mo - 1, D));
  if (probe.getUTCFullYear() !== Y || probe.getUTCMonth() !== Mo - 1 || probe.getUTCDate() !== D) return null;
  let offsetMinutes = 9 * 60; // JST default
  if (tz === "Z") offsetMinutes = 0;
  else if (tz) {
    const sign = tz[0] === "-" ? -1 : 1;
    const digits = tz.slice(1).replace(":", "");
    const oh = Number(digits.slice(0, 2)), om = Number(digits.slice(2, 4));
    if (oh > 14 || om > 59) return null;
    offsetMinutes = sign * (oh * 60 + om);
  }
  const epoch = Date.UTC(Y, Mo - 1, D, H, Mi, S) - offsetMinutes * 60000;
  return { epoch, datePart: `${y}-${mo}-${d}` };
}

function frontMatter(text) {
  if (!text.startsWith("---\n") && !text.startsWith("---\r\n")) return null;
  const end = text.indexOf("\n---", 3);
  if (end < 0) return null;
  return text.slice(3, end);
}

// --- select due articles ----------------------------------------------------
const scheduledDir = path.join(sourceDir, "_scheduled");
const postsDir = path.join(destDir, "_posts");
fs.mkdirSync(postsDir, { recursive: true });

const included = []; // { target, contentHash }
const claimedTargets = new Set();
let futureCount = 0;

let entries = [];
if (fs.existsSync(scheduledDir)) {
  entries = fs.readdirSync(scheduledDir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name));
}

for (const entry of entries) {
  const name = entry.name;
  try {
    if (!entry.isFile()) {
      warn(`_scheduled/${name}: not a regular file, skipped`);
      continue;
    }
    if (!/\.(md|markdown)$/i.test(name)) {
      warn(`_scheduled/${name}: unsupported extension, skipped`);
      continue;
    }
    const text = fs.readFileSync(path.join(scheduledDir, name), "utf8");
    const fm = frontMatter(text);
    if (fm === null) {
      warn(`_scheduled/${name}: missing or unterminated front matter, skipped`);
      continue;
    }
    const dateLine = fm.match(/^date:[ \t]*['"]?([^'"\n]+?)['"]?[ \t]*$/m);
    if (!dateLine) {
      warn(`_scheduled/${name}: no date in front matter, skipped`);
      continue;
    }
    const parsed = parseDateValue(dateLine[1]);
    if (!parsed) {
      warn(`_scheduled/${name}: unparseable or non-existent date "${dateLine[1].trim()}", skipped`);
      continue;
    }
    if (/^published:[ \t]*false[ \t]*$/m.test(fm)) {
      warn(`_scheduled/${name}: published: false, skipped`);
      continue;
    }
    if (parsed.epoch > now) {
      futureCount++;
      continue; // future article: never publish early
    }
    // Strip an existing YYYY-MM-DD- filename prefix to avoid doubling it.
    const slug = name.replace(/\.(md|markdown)$/i, "").replace(/^\d{4}-\d{2}-\d{2}-/, "");
    if (!slug) {
      warn(`_scheduled/${name}: empty slug after date prefix, skipped`);
      continue;
    }
    const target = `${parsed.datePart}-${slug}.md`;
    if (claimedTargets.has(target)) {
      warn(`_scheduled/${name}: duplicate target _posts/${target}, skipped`);
      continue;
    }
    if (fs.existsSync(path.join(postsDir, target))) {
      warn(`_scheduled/${name}: _posts/${target} already exists, not overwritten`);
      continue;
    }
    fs.writeFileSync(path.join(postsDir, target), text);
    claimedTargets.add(target);
    included.push({
      target,
      contentHash: crypto.createHash("sha256").update(text).digest("hex"),
    });
    console.log(`Included due article: _scheduled/${name} -> _posts/${target}`);
  } catch (err) {
    // One bad file must not block the others.
    warn(`_scheduled/${name}: ${err.message}, skipped`);
  }
}

// Translation files are public once built, so ship them only for articles
// that are part of this build (not drafts or future scheduled articles).
const builtIds = new Set(fs.readdirSync(postsDir).map((name) => {
  const id = frontMatter(fs.readFileSync(path.join(postsDir, name), "utf8"))?.match(/^article_id:[ \t]*['"]?([a-z0-9-]+)/m);
  return id ? id[1] : name.replace(/\.(md|markdown)$/i, "").replace(/^\d{4}-\d{2}-\d{2}-/, "");
}));
const i18nDir = path.join(destDir, "assets", "i18n");
for (const lang of fs.existsSync(i18nDir) ? fs.readdirSync(i18nDir) : []) {
  const dir = path.join(i18nDir, lang, "posts");
  for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    if (!builtIds.has(name.replace(/\.json$/, ""))) fs.rmSync(path.join(dir, name));
  }
}

const dueHash = crypto.createHash("sha256")
  .update(included.map((i) => `${i.target}:${i.contentHash}`).join("\n"))
  .digest("hex");

console.log(`Due articles included: ${included.length}; future kept scheduled: ${futureCount}; warnings: ${warnings.length}`);
if (process.env.GITHUB_OUTPUT) {
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `due_count=${included.length}\ndue_hash=${dueHash}\n`);
}
console.log(`due_count=${included.length}`);
console.log(`due_hash=${dueHash}`);
