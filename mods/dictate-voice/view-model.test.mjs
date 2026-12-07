import test from "node:test";
import assert from "node:assert/strict";
import { PHASE, EMPTY_LEVELS, formatClock, pushLevel, barHeights, levelToUnit, describe, messageFor } from "./view-model.js";

const base = { phase: PHASE.RECORDING, clock: "00:07", levels: EMPTY_LEVELS, error: null };

test("should format the clock as mm:ss", () => {
  assert.equal(formatClock(0), "00:00");
  assert.equal(formatClock(7400), "00:07");
  assert.equal(formatClock(61000), "01:01");
  assert.equal(formatClock(300000), "05:00");
  assert.equal(formatClock(-50), "00:00");
});

test("should keep only the last five levels", () => {
  assert.deepEqual(pushLevel([0, 0, 0, 0, 0], 0.5), [0, 0, 0, 0, 0.5]);
  assert.deepEqual(pushLevel([1, 2, 3, 4, 5], 6), [2, 3, 4, 5, 6]);
});

test("should map levels to a unit value on a decibel scale from -50 to -10 dBFS", () => {
  assert.equal(levelToUnit(0), 0);
  assert.equal(levelToUnit(-1), 0);
  assert.equal(levelToUnit(Number.NaN), 0);
  assert.equal(levelToUnit(0.001), 0);
  assert.ok(Math.abs(levelToUnit(10 ** (-30 / 20)) - 0.5) < 1e-9);
  assert.ok(Math.abs(levelToUnit(10 ** (-20 / 20)) - 0.75) < 1e-9);
  assert.equal(levelToUnit(10 ** (-10 / 20)), 1);
  assert.equal(levelToUnit(0.5), 1);
  assert.equal(levelToUnit(1), 1);
  assert.equal(levelToUnit(4), 1);
});

test("should keep silence at the bottom, speech in the middle and saturation at the top", () => {
  const silence = 0.0004;
  const whisper = 10 ** (-42 / 20);
  const speech = 10 ** (-30 / 20);
  const loud = 10 ** (-18 / 20);
  const saturated = 1;
  assert.deepEqual(barHeights([silence, whisper, speech, loud, saturated]), [4, 6, 10, 14, 16]);
  assert.deepEqual(barHeights([0, 0.5, 1, 2, -1]), [4, 16, 16, 16, 4]);
  assert.deepEqual(barHeights([Number.NaN, 0, 0, 0, 0]), [4, 4, 4, 4, 4]);
});

test("should keep the heights of a saturated microphone moving with the speech", () => {
  const heights = barHeights([0.6, 0.8, 1, 0.05, 0.002]);
  assert.ok(heights[3] > 4 && heights[3] < 16);
  assert.equal(heights[4], 4);
  assert.ok(Math.min(...heights) >= 4 && Math.max(...heights) <= 16);
});

test("should start with five empty levels", () => {
  assert.deepEqual(EMPTY_LEVELS, [0, 0, 0, 0, 0]);
});

test("should describe the recording pill", () => {
  const view = describe({ ...base, levels: [0, 0.0316, 1, 0, 0] });
  assert.equal(view.kind, "recording");
  assert.equal(view.title, "Gravando…");
  assert.equal(view.clock, "00:07");
  assert.deepEqual(view.bars, [4, 10, 16, 4, 4]);
  assert.equal(view.icon, "mic");
  assert.equal(view.background, "popover");
  assert.equal(view.border, "border");
  assert.equal(view.height, 36);
  assert.equal(view.radius, 18);
  assert.equal(view.interactive, true);
  assert.equal(view.tooltip, "Clique ou Alt+Shift+V para parar");
  assert.equal(view.label, "Gravando. Clique para parar e inserir o texto.");
  assert.equal(view.text, "Gravando… 00:07");
  assert.deepEqual(view.lines, []);
});

test("should describe transcribing with a spinner", () => {
  const view = describe({ ...base, phase: PHASE.TRANSCRIBING });
  assert.equal(view.kind, "transcribing");
  assert.equal(view.title, "Transcrevendo…");
  assert.equal(view.icon, "spinner");
  assert.equal(view.interactive, false);
  assert.equal(view.tooltip, null);
  assert.equal(view.label, "Transcrevendo. Aguarde.");
  assert.equal(view.border, "border");
});

test("should describe done like transcribing", () => {
  assert.equal(describe({ ...base, phase: PHASE.DONE }).kind, "transcribing");
});

test("should describe every error with the red border and its message", () => {
  const cases = {
    microphone_unavailable: "Não consegui acessar o microfone.",
    no_speech: "Não ouvi nada. Tente de novo.",
    transcription_failed: "Falha ao transcrever. Tente de novo.",
    paste_failed: "Não consegui inserir o texto.",
    session_busy: "Já existe um ditado em andamento.",
    groq_key_invalid: "Chave da Groq inválida.",
    groq_rate_limited: "Limite da Groq atingido. Tente em instantes.",
    groq_offline: "Sem conexão com a Groq.",
    groq_timeout: "A Groq demorou para responder. Tente de novo.",
  };
  for (const [code, message] of Object.entries(cases)) {
    const view = describe({ ...base, phase: PHASE.ERROR, error: code });
    assert.equal(view.kind, "error");
    assert.equal(view.title, message);
    assert.equal(view.border, "ansi1");
    assert.equal(view.label, `${message} Clique para fechar.`);
    assert.equal(view.interactive, true);
    assert.equal(view.tooltip, "Clique para fechar");
    assert.equal(messageFor(code), message);
  }
});

test("should describe a missing groq key as a two line notice", () => {
  const view = describe({ ...base, phase: PHASE.GROQ_KEY_MISSING });
  assert.equal(view.kind, "notice");
  assert.deepEqual(view.lines, ["Chave da Groq não configurada", "Clique para copiar o comando"]);
  assert.equal(view.border, "blocked");
  assert.equal(view.height, 56);
  assert.equal(view.radius, 14);
  assert.equal(view.interactive, true);
  assert.equal(view.icon, "alert");
  assert.equal(view.tooltip, "Clique para copiar o comando");
  assert.equal(view.label, "Chave da Groq não configurada. Clique para copiar o comando.");
});

test("should describe a missing secret-tool as a clickable two line notice", () => {
  const view = describe({ ...base, phase: PHASE.SECRET_TOOL_MISSING });
  assert.deepEqual(view.lines, ["secret-tool não encontrado", "Instale com: sudo pacman -S libsecret"]);
  assert.equal(view.border, "blocked");
  assert.equal(view.interactive, true);
  assert.equal(view.tooltip, "Clique para copiar o comando");
  assert.equal(view.label, "secret-tool não encontrado. Instale com: sudo pacman -S libsecret. Clique para copiar o comando.");
});

test("should describe a missing model as a two line notice", () => {
  const view = describe({ ...base, phase: PHASE.MODEL_MISSING });
  assert.deepEqual(view.lines, ["Modelo do Whisper não encontrado", "Baixe um modelo e tente de novo."]);
  assert.equal(view.border, "blocked");
  assert.equal(view.icon, "alert");
  assert.equal(view.tooltip, "Clique para fechar");
  assert.equal(view.label, "Modelo do Whisper não encontrado. Baixe um modelo e tente de novo. Clique para fechar.");
});

test("should fall back to the default clock", () => {
  assert.equal(describe({ phase: PHASE.RECORDING, levels: EMPTY_LEVELS }).clock, "00:00");
});

test("should confirm the copied command without being clickable", () => {
  const view = describe({ ...base, phase: PHASE.COMMAND_COPIED });
  assert.equal(view.kind, "notice");
  assert.deepEqual(view.lines, ["Comando copiado", "Cole no terminal e execute."]);
  assert.equal(view.icon, "check");
  assert.equal(view.border, "border");
  assert.equal(view.interactive, false);
  assert.equal(view.tooltip, null);
  assert.equal(view.label, "Comando copiado. Cole no terminal e execute.");
});
