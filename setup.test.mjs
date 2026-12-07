import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SETUP = join(dirname(fileURLToPath(import.meta.url)), "setup.sh");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function sandbox(curlBody) {
  const root = mkdtempSync(join(tmpdir(), "dv-setup-"));
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "curl"), `#!/bin/sh\n${curlBody}\n`);
  chmodSync(join(bin, "curl"), 0o755);
  const env = { ...process.env, PATH: `${bin}:/usr/bin:/bin`, HERDR_APP_HOME: join(root, "home") };
  const part = join(root, "home", "data", "dictate-voice", "models", "ggml-small.bin.part");
  return { root, env, part, args: join(root, "args"), cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test("should download over https with tls 1.2 or newer and discard a model with a wrong checksum", () => {
  const box = sandbox(`echo "$@" > "$0.args"\nwhile [ $# -gt 0 ]; do [ "$1" = "-o" ] && echo fake > "$2"; shift; done`);
  try {
    const result = spawnSync("sh", [SETUP], { env: box.env, encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /sha256 diferente/);
    const args = readFileSync(join(box.root, "bin", "curl.args"), "utf8");
    assert.match(args, /--proto =https/);
    assert.match(args, /--proto-redir =https/);
    assert.match(args, /--tlsv1\.2/);
    assert.match(args, /https:\/\/huggingface\.co\//);
    assert.equal(existsSync(box.part), false);
  } finally {
    box.cleanup();
  }
});

for (const [signal, status] of [
  ["SIGTERM", 143],
  ["SIGINT", 130],
]) {
  test(`should remove the partial download when interrupted by ${signal}`, async () => {
    const box = sandbox(`while [ $# -gt 0 ]; do [ "$1" = "-o" ] && echo partial > "$2"; shift; done\nexec sleep 30`);
    try {
      const child = spawn("sh", [SETUP], { env: box.env, stdio: "ignore", detached: true });
      const exited = new Promise((resolve) => child.on("exit", (code, received) => resolve({ code, received })));
      await sleep(600);
      assert.equal(existsSync(box.part), true);
      process.kill(-child.pid, signal);
      const outcome = await exited;
      assert.ok(outcome.code === status || outcome.received === signal);
      assert.equal(existsSync(box.part), false);
    } finally {
      box.cleanup();
    }
  });
}

test("should keep an already verified model without downloading again", () => {
  const box = sandbox("exit 99");
  try {
    const model = join(box.root, "home", "data", "dictate-voice", "models");
    mkdirSync(model, { recursive: true });
    writeFileSync(join(box.root, "bin", "sha256sum"), '#!/bin/sh\necho "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b  $1"\n');
    chmodSync(join(box.root, "bin", "sha256sum"), 0o755);
    writeFileSync(join(model, "ggml-small.bin"), "x");
    const result = spawnSync("sh", [SETUP], { env: box.env, encoding: "utf8" });
    assert.equal(result.status, 0);
    assert.match(result.stdout, /já instalado/);
  } finally {
    box.cleanup();
  }
});
