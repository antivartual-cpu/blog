import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../scripts/prepare-scheduled.mjs");
// Fixed clock: 2026-12-31 13:00 JST.
const NOW = "2026-12-31T13:00:00+09:00";

function runFixture(scheduled, existingPosts = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "av-scheduled-"));
  const src = path.join(root, "src");
  const dest = path.join(root, "build");
  fs.mkdirSync(path.join(src, "_scheduled"), { recursive: true });
  fs.mkdirSync(path.join(src, "_posts"), { recursive: true });
  fs.writeFileSync(path.join(src, "_config.yml"), "title: Test\n");
  for (const [name, body] of Object.entries(scheduled)) {
    const p = path.join(src, "_scheduled", name);
    if (body === null) fs.mkdirSync(p);
    else fs.writeFileSync(p, body);
  }
  for (const [name, body] of Object.entries(existingPosts)) {
    fs.writeFileSync(path.join(src, "_posts", name), body);
  }
  const result = spawnSync(process.execPath, [script, "--source", src, "--dest", dest, "--now", NOW], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return { src, dest, output: result.stdout };
}
const article = (date) => `---\ntitle: Sample\ndate: ${date}\n---\nBody\n`;

test("due article is copied into build _posts, original preserved", () => {
  const { src, dest, output } = runFixture({ "sample.md": article("2026-12-31 12:00:00 +0900") });
  assert.match(output, /due_count=1/);
  assert.equal(fs.existsSync(path.join(dest, "_posts", "2026-12-31-sample.md")), true);
  assert.equal(fs.existsSync(path.join(src, "_scheduled", "sample.md")), true);
  assert.equal(fs.existsSync(path.join(src, "_posts", "2026-12-31-sample.md")), false);
});

test("future article is never published early", () => {
  const { dest, output } = runFixture({ "future.md": article("2026-12-31 23:59:00 +0900") });
  assert.match(output, /due_count=0/);
  assert.equal(fs.readdirSync(path.join(dest, "_posts")).length, 0);
});

test("timezone offsets are honoured (UTC date still future in JST)", () => {
  // 2026-12-31 10:00 UTC = 19:00 JST, after the 13:00 JST clock.
  const { output } = runFixture({ "utc.md": article("2026-12-31 10:00:00 +0000") });
  assert.match(output, /due_count=0/);
  const due = runFixture({ "utc.md": article("2026-12-31 03:00:00 +0000") }); // 12:00 JST
  assert.match(due.output, /due_count=1/);
});

test("time without seconds and date-only values parse as JST", () => {
  assert.match(runFixture({ "a.md": article("2026-12-31 12:30 +0900") }).output, /due_count=1/);
  assert.match(runFixture({ "a.md": article("2026-12-31 13:30 +0900") }).output, /due_count=0/);
  assert.match(runFixture({ "a.md": article("2026-12-31") }).output, /due_count=1/); // JST midnight
  assert.match(runFixture({ "a.md": article("2027-01-01") }).output, /due_count=0/);
});

test("date in body text is ignored; front matter is required", () => {
  const { output } = runFixture({ "a.md": "---\ntitle: No date\n---\ndate: 2020-01-01\n" });
  assert.match(output, /due_count=0/);
  assert.match(output, /::warning::.*no date/);
});

test("non-existent and malformed dates warn and skip", () => {
  const { output } = runFixture({
    "a.md": article("2026-02-30 12:00:00 +0900"),
    "b.md": article("not-a-date"),
    "c.md": article("2026-1-1"),
  });
  assert.match(output, /due_count=0/);
  assert.equal((output.match(/::warning::/g) || []).length, 3);
});

test("existing published article is never overwritten", () => {
  const { dest, output } = runFixture(
    { "sample.md": article("2026-12-30 12:00:00 +0900") },
    { "2026-12-30-sample.md": "Existing\n" },
  );
  assert.match(output, /due_count=0/);
  assert.match(output, /already exists/);
  assert.equal(fs.readFileSync(path.join(dest, "_posts", "2026-12-30-sample.md"), "utf8"), "Existing\n");
});

test("date-prefixed filename is not doubled", () => {
  const { dest } = runFixture({ "2026-12-30-foo.md": article("2026-12-30 12:00:00 +0900") });
  assert.equal(fs.existsSync(path.join(dest, "_posts", "2026-12-30-foo.md")), true);
});

test("one bad entry does not block other articles", () => {
  const { output } = runFixture({
    "bad.md": null, // directory
    "good.md": article("2026-12-30 12:00:00 +0900"),
  });
  assert.match(output, /due_count=1/);
  assert.match(output, /::warning::.*bad\.md/);
});

test("published: false is skipped with a warning", () => {
  const { output } = runFixture({ "a.md": "---\ntitle: X\ndate: 2026-12-30\npublished: false\n---\nBody\n" });
  assert.match(output, /due_count=0/);
  assert.match(output, /published: false/);
});

test("due_hash is stable for identical input and changes with content", () => {
  const h = (out) => out.match(/due_hash=([0-9a-f]{64})/)[1];
  const a = runFixture({ "s.md": article("2026-12-30") }).output;
  const b = runFixture({ "s.md": article("2026-12-30") }).output;
  const c = runFixture({ "s.md": article("2026-12-30").replace("Body", "Changed") }).output;
  assert.equal(h(a), h(b));
  assert.notEqual(h(a), h(c));
});

test("repeated runs produce the same build (idempotent)", () => {
  const first = runFixture({ "s.md": article("2026-12-30") });
  const again = spawnSync(process.execPath,
    [script, "--source", first.src, "--dest", first.dest, "--now", NOW], { encoding: "utf8" });
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /due_count=1/);
  assert.equal(fs.readdirSync(path.join(first.dest, "_posts")).length, 1);
});
