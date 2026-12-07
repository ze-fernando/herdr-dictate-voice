const NOISE_TAGS =
  /\[(?:BLANK_AUDIO|MUSIC|NOISE|SILENCE|INAUDIBLE|M[ÚU]SICA|SIL[ÊE]NCIO)[^\]]*\]|\((?:silence|music|noise|sil[êe]ncio|m[úu]sica)[^)]*\)|♪+/gi;
const HALLUCINATION =
  /^(?:thank you\.?|thanks for watching[.!]?|you|\.+|bye\.?|obrigad[oa]\.?|obrigado por assistir\.?|tchau\.?|legendas? .*)$/i;

export function clean(text) {
  const collapsed = String(text ?? "")
    .replace(NOISE_TAGS, " ")
    .replace(/\s+/g, " ")
    .trim();
  return HALLUCINATION.test(collapsed) ? "" : collapsed;
}
