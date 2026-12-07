import { BAR_COUNT, BAR_MAX, BAR_MIN } from "./config.js";
import { CODES } from "./errors.js";

export const PHASE = Object.freeze({
  RECORDING: "recording",
  TRANSCRIBING: "transcribing",
  DONE: "done",
  ERROR: "error",
  WHISPER_MISSING: "whisper_missing",
  MODEL_MISSING: "model_missing",
});

export const EMPTY_LEVELS = Object.freeze(Array(BAR_COUNT).fill(0));

const MESSAGES = Object.freeze({
  [CODES.MICROPHONE]: "Não consegui acessar o microfone.",
  [CODES.NO_SPEECH]: "Não ouvi nada. Tente de novo.",
  [CODES.TRANSCRIPTION]: "Falha ao transcrever. Tente de novo.",
  [CODES.PASTE]: "Não consegui inserir o texto.",
});

const NOTICES = Object.freeze({
  [PHASE.WHISPER_MISSING]: ["Whisper não encontrado", "Instale com: sudo pacman -S whisper-cpp"],
  [PHASE.MODEL_MISSING]: ["Modelo do Whisper não encontrado", "Baixe um modelo e tente de novo."],
});

const PILL = { height: 36, radius: 18 };
const NOTICE_PILL = { height: 56, radius: 14 };

export const messageFor = (code) => MESSAGES[code];

export function formatClock(milliseconds) {
  const total = Math.max(0, Math.floor(milliseconds / 1000));
  const minutes = String(Math.floor(total / 60)).padStart(2, "0");
  const seconds = String(total % 60).padStart(2, "0");
  return `${minutes}:${seconds}`;
}

export function pushLevel(levels, level) {
  return [...levels, level].slice(-BAR_COUNT);
}

export function barHeights(levels) {
  return levels.map((level) => {
    const clamped = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
    return BAR_MIN + Math.round(clamped * (BAR_MAX - BAR_MIN));
  });
}

function view(overrides) {
  return {
    kind: "",
    title: "",
    clock: "",
    text: "",
    lines: [],
    bars: [],
    spinner: false,
    interactive: false,
    tooltip: null,
    label: "",
    background: "popover",
    border: "border",
    ...PILL,
    ...overrides,
  };
}

function recording(state) {
  const clock = state.clock ?? "00:00";
  return view({
    kind: "recording",
    title: "Gravando…",
    clock,
    text: `Gravando… ${clock}`,
    bars: barHeights(state.levels),
    interactive: true,
    tooltip: "Clique ou Alt+Shift+V para parar",
    label: "Gravando. Clique para parar e inserir o texto.",
  });
}

function transcribing() {
  return view({
    kind: "transcribing",
    title: "Transcrevendo…",
    text: "Transcrevendo…",
    spinner: true,
    label: "Transcrevendo. Aguarde.",
  });
}

function failure(state) {
  const message = messageFor(state.error);
  return view({ kind: "error", title: message, text: message, border: "ansi1", interactive: true, label: message });
}

function notice(phase) {
  const lines = NOTICES[phase];
  const closing = lines[1].endsWith(".") ? lines[1] : `${lines[1]}.`;
  return view({
    kind: "notice",
    title: lines[0],
    text: lines.join(" "),
    lines: [...lines],
    border: "blocked",
    interactive: true,
    label: `${lines[0]}. ${closing} Clique para fechar.`,
    ...NOTICE_PILL,
  });
}

export function describe(state) {
  if (state.phase === PHASE.RECORDING) return recording(state);
  if (state.phase === PHASE.ERROR) return failure(state);
  if (state.phase in NOTICES) return notice(state.phase);
  return transcribing();
}
