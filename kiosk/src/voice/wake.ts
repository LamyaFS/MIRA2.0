const NAME = /\b(?:hey|hi|okay|ok)?[\s,]*\b(?:mira|meera|mirah|myra|mirra|meira|maira|amira|mera|mirror)\b[\s,.!?:;-]*/gi;

export function addressedToMira(text: string): string | null {
  NAME.lastIndex = 0;
  if (!NAME.test(text)) return null;
  NAME.lastIndex = 0;
  return text.replace(NAME, ' ').replace(/\s+/g, ' ').replace(/^[\s,.!?:;-]+/, '').trim();
}
