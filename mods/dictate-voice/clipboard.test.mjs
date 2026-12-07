import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPaste } from "./clipboard.js";
import { realExec } from "./testing.mjs";

const FAKE_WL_COPY = `#!/bin/sh
store="$FAKE_CLIP"
type="text/plain"
while [ $# -gt 0 ]; do
  case "$1" in
    --clear) rm -f "$store/data" "$store/type"; exit 0 ;;
    --type) type="$2"; shift ;;
  esac
  shift
done
mkdir -p "$store"
cat > "$store/data"
printf %s "$type" > "$store/type"
`;

const FAKE_WL_PASTE = `#!/bin/sh
store="$FAKE_CLIP"
[ -f "$store/type" ] || exit 1
case "$1" in
  --list-types) cat "$store/type"; echo ;;
  *) cat "$store/data" ;;
esac
`;

function sandbox({ failingCopy = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "dv-clip-"));
  const bin = join(root, "bin");
  const store = join(root, "store");
  mkdirSync(bin);
  mkdirSync(store);
  writeFileSync(join(bin, "wl-copy"), failingCopy ? "#!/bin/sh\nexit 1\n" : FAKE_WL_COPY);
  writeFileSync(join(bin, "wl-paste"), FAKE_WL_PASTE);
  chmodSync(join(bin, "wl-copy"), 0o755);
  chmodSync(join(bin, "wl-paste"), 0o755);
  const exec = realExec({ PATH: `${bin}:/usr/bin:/bin`, FAKE_CLIP: store });
  const calls = [];
  const logs = [];
  const paste = createPaste({
    exec,
    run: (name, args) => calls.push([name, args]),
    dataDir: join(root, "data"),
    log: (message) => logs.push(message),
    restoreSeconds: 0,
  });
  const clip = (name) => (existsSync(join(store, name)) ? readFileSync(join(store, name), "utf8") : null);
  return { root, store, paste, calls, logs, clip, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test("should replace the clipboard with the text and restore the previous text", async () => {
  const box = sandbox();
  try {
    writeFileSync(join(box.store, "data"), "original");
    writeFileSync(join(box.store, "type"), "text/plain;charset=utf-8");
    await box.paste.prepare("texto ditado");
    assert.equal(box.clip("data"), "texto ditado");
    assert.equal(box.clip("type"), "text/plain");
    await box.paste.commit();
    assert.deepEqual(box.calls, [["terminal.paste", {}]]);
    assert.equal(box.clip("data"), "original");
    assert.equal(box.clip("type"), "text/plain;charset=utf-8");
    assert.equal(existsSync(join(box.root, "data", "clipboard", "clip")), false);
  } finally {
    box.cleanup();
  }
});

test("should clear the clipboard afterwards when it was empty", async () => {
  const box = sandbox();
  try {
    await box.paste.prepare("ditado");
    assert.equal(box.clip("data"), "ditado");
    await box.paste.commit();
    assert.equal(box.clip("data"), null);
  } finally {
    box.cleanup();
  }
});

test("should keep special characters and accents intact", async () => {
  const box = sandbox();
  try {
    const text = `ação "aspas" 'simples' $(touch hacked) \`x\` ; & | \\ não`;
    await box.paste.prepare(text);
    assert.equal(box.clip("data"), text);
    assert.equal(existsSync(join(box.root, "hacked")), false);
    await box.paste.commit();
  } finally {
    box.cleanup();
  }
});

test("should restore a non-text clipboard with its type", async () => {
  const box = sandbox();
  try {
    writeFileSync(join(box.store, "data"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]));
    writeFileSync(join(box.store, "type"), "image/png");
    await box.paste.prepare("ditado");
    await box.paste.commit();
    assert.deepEqual([...readFileSync(join(box.store, "data"))], [0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]);
    assert.equal(box.clip("type"), "image/png");
  } finally {
    box.cleanup();
  }
});

test("should keep the saved clipboard private", async () => {
  const box = sandbox();
  try {
    writeFileSync(join(box.store, "data"), "segredo");
    writeFileSync(join(box.store, "type"), "text/plain");
    await box.paste.prepare("ditado");
    const { statSync } = await import("node:fs");
    assert.equal(statSync(join(box.root, "data", "clipboard", "clip")).mode & 0o077, 0);
    await box.paste.commit();
  } finally {
    box.cleanup();
  }
});

test("should fail to prepare when wl-copy fails", async () => {
  const box = sandbox({ failingCopy: true });
  try {
    await assert.rejects(box.paste.prepare("x"), /wl-copy/);
  } finally {
    box.cleanup();
  }
});

test("should log a failed restore without throwing", async () => {
  const logs = [];
  const paste = createPaste({
    exec: async () => {
      throw new Error("sh missing");
    },
    run: () => {},
    dataDir: "/d",
    log: (message) => logs.push(message),
  });
  await paste.commit();
  assert.match(logs[0], /restore/);
});

test("should use the default restore delay and logger", () => {
  const paste = createPaste({ exec: async () => ({ code: 0, stdout: "", stderr: "" }), run: () => {}, dataDir: "/d" });
  assert.equal(typeof paste.commit, "function");
});
