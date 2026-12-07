import { WHISPER_MISSING } from "./config.js";
import { CODES } from "./errors.js";
import { PHASE } from "./view-model.js";

const READY = "ready";
const FALLBACK_CODES = new Set([CODES.GROQ_RATE_LIMITED, CODES.GROQ_OFFLINE, CODES.GROQ_TIMEOUT]);
const WITHOUT_LOCAL = new Set([WHISPER_MISSING, PHASE.MODEL_MISSING]);

export function createTranscriber({ groq, whisper }) {
  let useGroq = false;
  let localReady = false;

  async function status() {
    useGroq = await groq.hasKey();
    const local = await whisper.status();
    localReady = local === READY;
    if (useGroq) return READY;
    if (!WITHOUT_LOCAL.has(local)) return local;
    return groq.secretToolMissing() ? PHASE.SECRET_TOOL_MISSING : PHASE.GROQ_KEY_MISSING;
  }

  async function warmUp() {
    return useGroq ? false : whisper.warmUp();
  }

  async function transcribe(wav) {
    if (!useGroq) return whisper.transcribe(wav);
    try {
      return await groq.transcribe(wav);
    } catch (error) {
      if (!localReady || !FALLBACK_CODES.has(error.code)) throw error;
      return whisper.transcribe(wav);
    }
  }

  async function cancel(wav) {
    await Promise.all([groq.cancel(wav), whisper.cancel(wav)]);
  }

  return { status, warmUp, transcribe, cancel };
}
