import test from "node:test";
import assert from "node:assert/strict";
import { clean } from "./clean.js";

test("should keep a normal sentence", () => {
  assert.equal(clean("  Abre o arquivo   do Claude. "), "Abre o arquivo do Claude.");
});

test("should drop noise tags and keep the spoken text", () => {
  assert.equal(clean("[BLANK_AUDIO] olá [Música] mundo (silêncio)"), "olá mundo");
  assert.equal(clean("♪♪ teste ♪"), "teste");
});

test("should return empty when only a hallucination remains", () => {
  for (const phrase of ["Obrigado.", "obrigada", "Thank you.", "you", "...", "Tchau.", "Legendas pela comunidade", "[Música]", "[BLANK_AUDIO]"]) {
    assert.equal(clean(phrase), "", phrase);
  }
});

test("should keep a hallucination-like word inside a longer sentence", () => {
  assert.equal(clean("Obrigado por rodar o teste"), "Obrigado por rodar o teste");
});

test("should treat nullish input as empty", () => {
  assert.equal(clean(null), "");
  assert.equal(clean(undefined), "");
});

test("should strip control, escape and bidi characters", () => {
  assert.equal(clean("a\u001b[201~\u000fb\u0003\u009bc"), "a[201~bc");
  assert.equal(clean("x\u007fy\u200bz\u202ew\u2066v"), "xyzwv");
  assert.equal(clean("linha1\nlinha2\tfim"), "linha1 linha2 fim");
});

test("should cap the text at 16 KB", () => {
  assert.equal(clean("a".repeat(20000)).length, 16384);
});
