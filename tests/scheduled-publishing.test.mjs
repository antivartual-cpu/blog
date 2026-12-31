import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../scripts/publish-scheduled.mjs");
function runFixture(files) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "av-scheduled-"));
  fs.mkdirSync(path.join(cwd, "_scheduled"));
  fs.mkdirSync(path.join(cwd, "_posts"));
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(cwd, "_scheduled", name), body);
  const result = spawnSync(process.execPath, [script], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return { cwd, output: result.stdout };
}
const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);

test("publishes due scheduled article into Jekyll _posts", () => {
  const { cwd, output } = runFixture({ "sample.md": `---\ntitle: Sample\ndate: ${yesterday} 12:00:00 +0900\n---\nBody\n` });
  assert.match(output, /Published 1/);
  assert.equal(fs.existsSync(path.join(cwd, "_posts", yesterday + "-sample.md")), true);
  assert.equal(fs.existsSync(path.join(cwd, "_scheduled", "sample.md")), false);
});

test("keeps future articles scheduled", () => {
  const { cwd, output } = runFixture({ "future.md": `---\ntitle: Future\ndate: ${tomorrow} 12:00:00 +0900\n---\nBody\n` });
  assert.match(output, /No scheduled articles due/);
  assert.equal(fs.existsSync(path.join(cwd, "_scheduled", "future.md")), true);
});

test("does not overwrite an existing published article", () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "av-scheduled-"));
  fs.mkdirSync(path.join(cwd, "_scheduled")); fs.mkdirSync(path.join(cwd, "_posts"));
  fs.writeFileSync(path.join(cwd, "_scheduled", "sample.md"), `---\ntitle: Sample\ndate: ${yesterday}\n---\nScheduled\n`);
  fs.writeFileSync(path.join(cwd, "_posts", yesterday + "-sample.md"), "Existing\n");
  const result = spawnSync(process.execPath, [script], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(path.join(cwd, "_posts", yesterday + "-sample.md"), "utf8"), "Existing\n");
  assert.equal(fs.existsSync(path.join(cwd, "_scheduled", "sample.md")), true);
});

test("ignores invalid dates", () => {
  const { cwd, output } = runFixture({ "invalid.md": "---\ntitle: Invalid\ndate: not-a-date\n---\nBody\n" });
  assert.match(output, /No scheduled articles due/);
  assert.equal(fs.existsSync(path.join(cwd, "_scheduled", "invalid.md")), true);
});
