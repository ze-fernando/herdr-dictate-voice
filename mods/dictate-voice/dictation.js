import { ERROR_VISIBLE_MS, MIN_SPEECH_SECONDS, PASTE_DELAY_MS } from "./config.js";
import { clean } from "./clean.js";
import { CODES, DictationError, guard } from "./errors.js";
import { EMPTY_LEVELS, PHASE, barHeights, formatClock, messageFor, pushLevel } from "./view-model.js";

const CLOSABLE = new Set([PHASE.ERROR, PHASE.WHISPER_MISSING, PHASE.MODEL_MISSING]);

const asDictationError = (error) => (error instanceof DictationError ? error : new DictationError(CODES.TRANSCRIPTION, error));

export function createDictation({ whisper, recorder, paste, sleep, closeOverlay, report, log, now }) {
  let state = { phase: PHASE.RECORDING, startedAt: null, clock: "00:00", levels: EMPTY_LEVELS, error: null };
  let cancelled = false;

  const update = (patch, notify) => {
    state = { ...state, ...patch };
    notify();
  };

  async function fail(failure, notify) {
    if (cancelled) return;
    const error = asDictationError(failure);
    log(`dictate-voice: ${error.code}: ${error.cause?.message ?? ""}`);
    update({ phase: PHASE.ERROR, error: error.code }, notify);
    await sleep(ERROR_VISIBLE_MS);
    if (!cancelled) closeOverlay();
  }

  async function capture(warm, notify) {
    try {
      const recording = await guard(CODES.MICROPHONE, () => recorder.record());
      if (cancelled) return null;
      update({ phase: PHASE.TRANSCRIBING }, notify);
      if (!recording.heard || recording.seconds < MIN_SPEECH_SECONDS) throw new DictationError(CODES.NO_SPEECH);
      await warm;
      const text = clean(await guard(CODES.TRANSCRIPTION, () => whisper.transcribe(recorder.wav)));
      if (cancelled) return null;
      if (!text) throw new DictationError(CODES.NO_SPEECH);
      return text;
    } finally {
      await recorder.cleanup();
    }
  }

  async function run(notify) {
    const status = await whisper.status();
    if (cancelled) return;
    if (status !== "ready") {
      update({ phase: status }, notify);
      return;
    }
    if (state.phase !== PHASE.RECORDING) {
      await fail(new DictationError(CODES.NO_SPEECH), notify);
      return;
    }
    update({ startedAt: now() }, notify);
    const warm = whisper.warmUp();
    try {
      const text = await capture(warm, notify);
      if (text === null) return;
      await guard(CODES.PASTE, () => paste.prepare(text));
      if (cancelled) return;
      update({ phase: PHASE.DONE }, notify);
      closeOverlay();
    } catch (error) {
      await fail(error, notify);
    }
  }

  async function press(notify) {
    if (state.phase === PHASE.RECORDING) {
      update({ phase: PHASE.TRANSCRIBING }, notify);
      await recorder.stop();
      return;
    }
    if (CLOSABLE.has(state.phase)) closeOverlay();
  }

  async function sample(notify) {
    if (state.phase !== PHASE.RECORDING || state.startedAt === null) return;
    const level = await recorder.level();
    if (state.phase !== PHASE.RECORDING) return;
    const levels = pushLevel(state.levels, level);
    const clock = formatClock(now() - state.startedAt);
    const changed = clock !== state.clock || barHeights(levels).join() !== barHeights(state.levels).join();
    state = { ...state, levels, clock };
    if (changed) notify();
  }

  async function close() {
    if (state.phase === PHASE.DONE) {
      await sleep(PASTE_DELAY_MS);
      try {
        void paste.commit();
      } catch (error) {
        log(`dictate-voice: ${CODES.PASTE}: ${error.message}`);
        report(messageFor(CODES.PASTE));
      }
      return;
    }
    cancelled = true;
    if (state.phase === PHASE.RECORDING) await recorder.stop();
    await recorder.cleanup();
  }

  return { state: () => state, run, press, sample, close };
}
