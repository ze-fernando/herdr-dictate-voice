import { BAR_COUNT, BAR_MAX, BAR_MIN, METER_MAX_DB, METER_MIN_DB } from "./config.js";
import { CODES } from "./errors.js";

export const PHASE = Object.freeze({
  RECORDING: "recording",
  TRANSCRIBING: "transcribing",
  DONE: "done",
  ERROR: "error",
  GROQ_KEY_MISSING: "groq_key_missing",
  SECRET_TOOL_MISSING: "secret_tool_missing",
  MODEL_MISSING: "model_missing",
  COMMAND_COPIED: "command_copied",
});

export const EMPTY_LEVELS = Object.freeze(Array(BAR_COUNT).fill(0));

const CLOSE_TOOLTIP = "Clique para fechar";

const MESSAGES = Object.freeze({
  [CODES.MICROPHONE]: "Não consegui acessar o microfone.",
  [CODES.NO_SPEECH]: "Não ouvi nada. Tente de novo.",
  [CODES.TRANSCRIPTION]: "Falha ao transcrever. Tente de novo.",
  [CODES.PASTE]: "Não consegui inserir o texto.",
  [CODES.SESSION_BUSY]: "Já existe um ditado em andamento.",
  [CODES.GROQ_KEY_INVALID]: "Chave da Groq inválida.",
  [CODES.GROQ_RATE_LIMITED]: "Limite da Groq atingido. Tente em instantes.",
  [CODES.GROQ_OFFLINE]: "Sem conexão com a Groq.",
  [CODES.GROQ_TIMEOUT]: "A Groq demorou para responder. Tente de novo.",
});

const NOTICES = Object.freeze({
  [PHASE.GROQ_KEY_MISSING]: {
    lines: ["Chave da Groq não configurada", "Clique para copiar o comando"],
    icon: "alert",
    border: "blocked",
    interactive: true,
    tooltip: "Clique para copiar o comando",
    action: "",
  },
  [PHASE.SECRET_TOOL_MISSING]: {
    lines: ["secret-tool não encontrado", "Instale com: sudo pacman -S libsecret"],
    icon: "alert",
    border: "blocked",
    interactive: true,
    tooltip: "Clique para copiar o comando",
    action: "Clique para copiar o comando.",
  },
  [PHASE.MODEL_MISSING]: {
    lines: ["Modelo do Whisper não encontrado", "Baixe um modelo e tente de novo."],
    icon: "alert",
    border: "blocked",
    interactive: true,
    tooltip: CLOSE_TOOLTIP,
    action: "Clique para fechar.",
  },
  [PHASE.COMMAND_COPIED]: {
    lines: ["Comando copiado", "Cole no terminal e execute."],
    icon: "check",
    border: "border",
    interactive: false,
    tooltip: null,
    action: "",
  },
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

export function levelToUnit(level) {
  if (!Number.isFinite(level) || level <= 0) return 0;
  const decibels = 20 * Math.log10(Math.min(1, level));
  return Math.min(1, Math.max(0, (decibels - METER_MIN_DB) / (METER_MAX_DB - METER_MIN_DB)));
}

export function barHeights(levels) {
  return levels.map((level) => BAR_MIN + Math.round(levelToUnit(level) * (BAR_MAX - BAR_MIN)));
}

function view(overrides) {
  return {
    kind: "",
    title: "",
    clock: "",
    text: "",
    lines: [],
    bars: [],
    icon: "mic",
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
    icon: "spinner",
    label: "Transcrevendo. Aguarde.",
  });
}

function failure(state) {
  const message = messageFor(state.error);
  return view({
    kind: "error",
    title: message,
    text: message,
    border: "ansi1",
    interactive: true,
    tooltip: CLOSE_TOOLTIP,
    label: `${message} Clique para fechar.`,
  });
}

function notice(phase) {
  const spec = NOTICES[phase];
  const [headline, detail] = spec.lines;
  const closing = detail.endsWith(".") ? detail : `${detail}.`;
  return view({
    kind: "notice",
    title: headline,
    text: spec.lines.join(" "),
    lines: [...spec.lines],
    icon: spec.icon,
    border: spec.border,
    interactive: spec.interactive,
    tooltip: spec.tooltip,
    label: [`${headline}.`, closing, spec.action].filter(Boolean).join(" "),
    ...NOTICE_PILL,
  });
}

export function describe(state) {
  if (state.phase === PHASE.RECORDING) return recording(state);
  if (state.phase === PHASE.ERROR) return failure(state);
  if (state.phase in NOTICES) return notice(state.phase);
  return transcribing();
}
