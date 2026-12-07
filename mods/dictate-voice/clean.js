const NOISE_TAGS =
  /\[(?:BLANK_AUDIO|MUSIC|NOISE|SILENCE|INAUDIBLE|M[ÚU]SICA|SIL[ÊE]NCIO)[^\]]*\]|\((?:silence|music|noise|sil[êe]ncio|m[úu]sica)[^)]*\)|♪+/gi;
const HALLUCINATION =
  /^(?:thank you\.?|thanks for watching[.!]?|you|\.+|bye\.?|obrigad[oa]\.?|obrigado por assistir\.?|tchau\.?|legendas? .*)$/i;

const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g;
const MAX_CHARS = 16384;

export function clean(text) {
  const collapsed = String(text ?? "")
    .replace(NOISE_TAGS, " ")
    .replace(/\s+/g, " ")
    .replace(UNSAFE, "")
    .slice(0, MAX_CHARS)
    .trim();
  return HALLUCINATION.test(collapsed) ? "" : collapsed;
}
