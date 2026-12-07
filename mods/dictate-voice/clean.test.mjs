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
