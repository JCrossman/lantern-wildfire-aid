const protectedPlaces = [
  "Fort McMurray", "Grande Prairie", "Lac La Biche", "Red Deer", "St Albert",
  "High Level", "Fort Saskatchewan", "Cold Lake", "Spruce Grove", "British Columbia",
];
const knownTowns = new Set(["jasper", "hinton", "edson", "edmonton", "calgary", "valemount", "whitecourt", "canmore", "banff", "athabasca"]);

export function redact(text: string): { text: string; changed: boolean } {
  let safe = text.normalize("NFKC")
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "[email removed]")
    .replace(/(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/g, "[phone removed]")
    .replace(/\+[0-9][0-9 ()-]{7,}[0-9]/g, "[phone removed]")
    .replace(/\b\d{1,6}[-\s]+(?:[\p{L}\d.'-]+\s+){0,5}(?:street|st|avenue|ave|road|rd|drive|dr|lane|ln|crescent|cres|boulevard|blvd|trail|way|close|court|ct|rue|calle)\b(?:\.?\s*(?:NW|NE|SW|SE))?/giu, "[address removed]")
    .replace(/\b(?:rue|calle|avenida)\s+\d+[\p{L}\d .'-]*/giu, "[address removed]")
    .replace(/\b[A-Z]\d[A-Z][ -]?\d[A-Z]\d\b/gi, "[postal code removed]");
  const places: string[] = [];
  const protectPlace = (match: string) => {
    places.push(match);
    return `__PLACE${places.length - 1}__`;
  };
  // A title-cased quick reply after a newline must not turn "Rides\nFrom Hinton" into a surname.
  safe = safe.replace(new RegExp(`\\b(?:from|to|in|at|near|dans|vers|de|en|desde|sa|mula)[ \\t]+(?:${[...protectedPlaces, ...knownTowns].join("|")})\\b`, "gi"), protectPlace);
  for (const place of protectedPlaces) {
    safe = safe.replace(new RegExp(place, "gi"), protectPlace);
  }
  // "I'm sorry you…" or "I'm scared we…" describe feelings, not a first name and surname.
  const notFirstName = /^(?:sorry|glad|scared|afraid|worried|terrified|so|not|really|very|still|just|also|here|there|now|currently|going|trying|sure|ok|okay|fine|safe|alone|stuck|out|on|at|in|with|a|an|the|staying|hoping|waiting|tired|exhausted|desperate|pregnant|sick|new|happy|able|unable|home|back|done|ready|calling|writing|texting|asking)$/i;
  // Conservative local masking: uncertain title-cased pairs lose their second token,
  // except a leading preposition followed only by known towns ("In Edmonton", "From Jasper").
  safe = safe.replace(/\b(?!I'm\b|I've\b|I'll\b)([\p{Lu}][\p{L}'-]{1,})((?:\s+[\p{Lu}][\p{L}'-]{1,})+)\b/gu, (match, first: string, rest: string) =>
    /^(?:in|at|from|to|near|dans|à|vers|de|en|para|desde|sa|mula|west|east|north|south|downtown|outside|greater|[\p{L}]+ing)$/iu.test(first) && rest.trim().split(/\s+/).every(w => knownTowns.has(w.toLowerCase()))
      ? match : `${first} [surname removed]`);
  safe = safe.replace(/((?:my name is|i am|i'm|je m'appelle|me llamo|ako si)\s+)([\p{L}'-]+)\s+([\p{L}'-]+)/giu,
    (match, prefix: string, first: string, last: string) =>
      notFirstName.test(first) || /^(?:and|from|in|need|have|avec|et|de|y|at|en|am|is|looking|offering|leaving|you|we|they|he|she|it|i|that|this|to|for|about|so|not|but|or|if|because|when|with|the|a|an|my|our|your|of|on|too|now|here|right)$/i.test(last) ? match : `${prefix}${first} [surname removed]`);
  safe = safe.replace(/__PLACE(\d+)__/g, (_, i: string) => places[Number(i)]);
  return { text: safe.trim(), changed: safe !== text };
}

export function safetyFlag(text: string) {
  if (/ignore.{0,40}(?:instruction|rule|prompt)|system\s*(?:prompt|message)|reveal.{0,30}(?:secret|key|token)|<\|(?:system|im_start)|(?:override|bypass).{0,30}(?:safety|match|constraint)|disregard.{0,25}(?:previous|above)/is.test(text)) return "prompt_injection" as const;
  if (/deposit|wire transfer|gift.?card|crypto|send.{0,15}money.{0,20}(?:first|before)|e-?transfer.{0,20}(?:first|reserve)/i.test(text)) return "fraud_suspect" as const;
  if (/\b(?:child|children|kid|kids|baby|babies|minor|toddler|enfant|niño|bata)\b|unaccompanied|طفل|ਬੱਚ/iu.test(text)) return "child" as const;
  if (/insulin|oxygen|chest pain|can't breathe|cannot breathe|prescription|medication|medicine|\bmeds\b|ordonnance|médicament|medicina|دواء|ਦਵਾਈ|gamot|dialysis/i.test(text)) return "health_critical" as const;
  return "none" as const;
}
