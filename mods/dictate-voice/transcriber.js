import { PHASE } from "./view-model.js";

const LOCAL_MISSING = "whisper_missing";

export function createTranscriber({ groq, whisper }) {
  let useGroq = false;

  async function status() {
    useGroq = await groq.hasKey();
    if (useGroq) return "ready";
    const local = await whisper.status();
    return local === LOCAL_MISSING ? PHASE.GROQ_KEY_MISSING : local;
  }

  async function warmUp() {
    return useGroq ? false : whisper.warmUp();
  }

  async function transcribe(wav) {
    return useGroq ? groq.transcribe(wav) : whisper.transcribe(wav);
  }

  async function cancel(wav) {
    await Promise.all([groq.cancel(wav), whisper.cancel(wav)]);
  }

  return { status, warmUp, transcribe, cancel };
}
