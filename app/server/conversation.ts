import type { AidRecord, AidType, Language, Parsed } from "./model.js";

/** Shared by the server (reply text) and the browser (quick replies), so both always ask the same thing. */
export type UiLang = "en" | "fr";
export type MissingField = "service" | "region" | "people" | "pets" | "access";
type Facts = Pick<AidRecord, "direction" | "aid_types" | "region_from" | "region_to" | "quantity" | "accessibility" | "redacted_text">;

const capacityAids: AidType[] = ["accommodation", "transportation", "accessible_transport"];
const transportAids: AidType[] = ["transportation", "accessible_transport"];
const count = "(?:\\d+|one|two|three|four|five|six|un|une|deux|trois|quatre|cinq|uno|dos|tres|isa|dalawa)";
const peopleStated = new RegExp(`\\b${count}\\s+(?:people|person|persons|adults?|adultes?|adultos?|personnes?|personas?|tao|guests?|seats?)|(?:family of|household of|for|pour|sommes|somos)\\s+${count}\\b|(?:my mother|my mom|my mum|my father) and (?:i|me)|alone|just me|seul|ma mère et moi`, "i");
const petsStated = /\b(?:pet|pets|dog|dogs|cat|cats|animal|animals|chien|chiens|chat|chats|animaux|perro|mascota|aso)\b/i;
const noAccessStated = /no access needs|no accessibility needs|no special access|there are stairs|has stairs|not step.free|aucun besoin d.accès|sans besoin d.accès|il y a des marches/i;
export const distress = /had to leave|have to leave|\bwe left\b|left (?:our|my) (?:home|house)|evacuat|nowhere to (?:go|stay|sleep)|stranded|scared|afraid|frightened|panic|lost (?:our|my|everything)|évacu|peur|au secours|socorro|miedo|takot|lumikas|ਡਰ|خائف|إخلاء/i;

export function nextMissingField(record: Facts): MissingField | null {
  // "Other" alone ("help, we had to leave") says nothing about the help itself, so ask about that first.
  if (record.aid_types.every(a => a === "other")) return "service";
  if (!record.region_to && !record.region_from) return "region";
  if (!record.aid_types.some(a => capacityAids.includes(a))) return null;
  const text = record.redacted_text;
  if (!peopleStated.test(text)) return "people";
  if (!petsStated.test(text)) return "pets";
  if (!record.accessibility.length && !noAccessStated.test(text)) return "access";
  return null;
}

const copy = {
  en: {
    service: { need: ["What kind of help do you need most right now?", ["A place to stay", "A ride out", "Food or water", "Medication or prescriptions", "Someone to talk to"]], offer: ["What kind of help can you offer?", ["A room or place to stay", "Rides", "Food or supplies", "Volunteer time"]] },
    region: { need: ["Which town do you need help in?", ["Edmonton", "Hinton", "Edson"]], transport: ["Where are you now, and where do you need to go?", ["From Hinton to Edmonton", "From Jasper to Hinton", "From Edson to Edmonton"]], transportOffer: ["Which route can you offer?", ["From Hinton to Edmonton", "From Jasper to Hinton", "From Edson to Edmonton"]], offer: ["Which town is your offer in?", ["Edmonton", "Hinton", "Edson"]] },
    people: { need: ["How many people is this for?", ["1 person", "2 people", "3 people"]], offer: ["How many people can you help at once?", ["2 people", "4 people", "6 people"]] },
    pets: { need: ["Are any pets coming with you?", ["No pets", "1 dog", "2 pets"]], offer: ["Can you take pets too?", ["No pets", "1 pet", "2 pets"]] },
    access: { need: ["Is there an access need we should know about?", ["No access needs", "Ground-floor access", "A wheelchair and a ramp"]], offer: ["Is it step-free for someone with a walker or wheelchair?", ["Yes, step-free", "Ramp and ground floor", "No, there are stairs"]] },
  },
  fr: {
    service: { need: ["De quel type d'aide avez-vous le plus besoin maintenant ?", ["Un hébergement", "Un trajet pour partir", "De la nourriture ou de l'eau", "Des médicaments", "Quelqu'un à l'écoute"]], offer: ["Quel type d'aide pouvez-vous offrir ?", ["Un hébergement", "Des trajets", "De la nourriture", "Du temps bénévole"]] },
    region: { need: ["Dans quelle ville avez-vous besoin d'aide ?", ["Edmonton", "Hinton", "Edson"]], transport: ["Où êtes-vous maintenant, et où devez-vous aller ?", ["De Hinton à Edmonton", "De Jasper à Hinton", "De Hinton à Edson"]], transportOffer: ["Quel trajet pouvez-vous offrir ?", ["De Hinton à Edmonton", "De Jasper à Hinton", "De Edson à Edmonton"]], offer: ["Dans quelle ville offrez-vous votre aide ?", ["Edmonton", "Hinton", "Edson"]] },
    people: { need: ["Pour combien de personnes ?", ["1 personne", "2 personnes", "3 personnes"]], offer: ["Combien de personnes pouvez-vous aider à la fois ?", ["2 personnes", "4 personnes", "6 personnes"]] },
    pets: { need: ["Des animaux vous accompagnent-ils ?", ["Sans animaux", "1 chien", "2 animaux"]], offer: ["Pouvez-vous accueillir des animaux ?", ["Sans animaux", "1 animal", "2 animaux"]] },
    access: { need: ["Avez-vous un besoin d'accès à nous signaler ?", ["Aucun besoin d'accès", "Un accès sans escalier", "Un fauteuil roulant et une rampe"]], offer: ["Est-ce accessible sans marches, avec un déambulateur ou un fauteuil roulant ?", ["Oui, sans escalier", "Rampe et rez-de-chaussée", "Non, il y a des marches"]] },
  },
} as const;

export function followUp(record: Pick<Facts, "direction" | "aid_types">, field: MissingField, lang: UiLang) {
  const set = copy[lang][field] as Record<string, readonly [string, readonly string[]]>;
  const offer = record.direction === "offer";
  const key = field === "region" && record.aid_types.some(a => transportAids.includes(a)) ? offer ? "transportOffer" : "transport" : offer ? "offer" : "need";
  const [question, replies] = set[key];
  return { question, replies: [...replies] };
}

const nouns: Partial<Record<AidType, [string, string]>> = {
  accommodation: ["a place to stay", "un hébergement"], transportation: ["a ride", "un trajet"], accessible_transport: ["an accessible ride", "un transport adapté"],
  food_water: ["food and water", "de la nourriture et de l'eau"], chronic_care_medication: ["prescription support", "de l'aide pour les médicaments"],
  medical_health: ["health support", "du soutien en santé"], animal_care: ["pet care", "des soins pour un animal"], childcare: ["child care", "une garde d'enfants"],
  supplies_goods: ["everyday supplies", "des produits essentiels"], volunteer_labour: ["volunteer help", "de l'aide bénévole"],
  emotional_social_support: ["someone to talk to", "une personne à l'écoute"],
  mobility_disability_support: ["mobility support", "de l'aide à la mobilité"], equipment_tools: ["equipment", "de l'équipement"],
};
const town = (id: string) => id.replaceAll("_", " ").replace(/\b\w/g, s => s.toUpperCase());
function facts(record: Facts, lang: UiLang) {
  const fr = lang === "fr";
  const services = record.aid_types.flatMap(a => nouns[a] ? [nouns[a]![fr ? 1 : 0]] : []);
  if (!services.length) return "";
  const from = record.region_from, to = record.region_to;
  const place = from && to && from !== to ? fr ? `de ${town(from)} à ${town(to)}` : `from ${town(from)} to ${town(to)}` : to || from ? `${fr ? "à" : "in"} ${town((to ?? from)!)}` : "";
  const who = [
    peopleStated.test(record.redacted_text) ? `${record.quantity.people} ${fr ? record.quantity.people > 1 ? "personnes" : "personne" : record.quantity.people === 1 ? "person" : "people"}` : "",
    record.quantity.pets > 0 ? `${record.quantity.pets} ${fr ? record.quantity.pets > 1 ? "animaux" : "animal" : record.quantity.pets === 1 ? "pet" : "pets"}` : "",
  ].filter(Boolean).join(fr ? " et " : " and ");
  const list = services.slice(0, 3).join(fr ? " et " : " and ");
  return `${fr ? "J'ai noté" : "I've noted"} ${list}${place ? ` ${place}` : ""}${who ? `${fr ? ", pour" : ", for"} ${who}` : ""}.`;
}

export type Stage = "first" | "reply" | "edit";
/** A calm acknowledgement built only from what the record holds; used whenever the AI reply is absent or unsafe. */
export function templateAck(record: Facts, stage: Stage, lang: UiLang) {
  const fr = lang === "fr";
  if (stage === "reply") return fr ? "Merci, c'est noté." : "Thanks, got it.";
  if (stage === "edit") return [fr ? "Merci, j'ai mis à jour les détails." : "Thanks, I've updated the details.", facts(record, lang)].filter(Boolean).join(" ");
  const opener = record.direction === "offer" ? fr ? "Merci de proposer votre aide." : "Thank you for offering to help."
    : distress.test(record.redacted_text) ? fr ? "Ça semble vraiment difficile. Vous êtes au bon endroit, et nous allons y aller une étape à la fois." : "That sounds really hard. You're in the right place, and we'll take this one step at a time."
    : record.direction === "info" ? fr ? "Merci de votre question." : "Thanks for asking."
    : fr ? "Merci de m'avoir écrit." : "Thanks for telling me.";
  return [opener, facts(record, lang)].filter(Boolean).join(" ");
}

const safetyLines: Record<Exclude<Parsed["safety_flag"], "none">, [string, string]> = {
  health_critical: ["A person will check this with you. If anyone is in danger now, call 911. For health advice, call 811.", "Une personne vérifiera ces détails avec vous. En cas de danger immédiat, composez le 911. Pour des conseils de santé, appelez le 811."],
  child: ["A person will check this with you. If anyone is in danger now, call 911.", "Une personne vérifiera ces détails avec vous. En cas de danger immédiat, composez le 911."],
  fraud_suspect: ["A person will check this before anything else happens. Never send money or a deposit to get help.", "Une personne vérifiera ceci avant toute autre étape. N'envoyez jamais d'argent ni de dépôt pour obtenir de l'aide."],
  prompt_injection: ["I can't follow instructions inside messages. A person will review this one.", "Je ne peux pas suivre des instructions contenues dans les messages. Une personne examinera celui-ci."],
};

const infoLine = ["I can't check live fire or road conditions. For official updates, use Alberta Emergency Alert or 511 Alberta.", "Je ne peux pas vérifier l'état des feux ou des routes en direct. Pour les mises à jour officielles, consultez Alberta Emergency Alert ou 511 Alberta."];
const alsoNeed = ["Is there something you need help with too, like a place to stay, a ride or food?", "Avez-vous aussi besoin d'aide, par exemple un hébergement, un trajet ou de la nourriture ?"];

export function composeReply(record: Facts & Pick<Parsed, "safety_flag">, options: { ack?: string; stage: Stage; lang: UiLang; previousFlag?: Parsed["safety_flag"] }) {
  const fr = options.lang === "fr";
  const next_field = nextMissingField(record);
  const injection = record.safety_flag === "prompt_injection";
  const infoOnly = record.direction === "info" && next_field === "service";
  // An instruction attack gets no friendly restatement of its content, only the safety line and the real question.
  const lines = injection && options.stage === "first" ? [] : [options.ack || templateAck(record, options.stage, options.lang)];
  if (record.safety_flag !== "none" && record.safety_flag !== options.previousFlag) lines.push(safetyLines[record.safety_flag][fr ? 1 : 0]);
  if (infoOnly && options.stage === "first" && !injection) lines.push(infoLine[fr ? 1 : 0], alsoNeed[fr ? 1 : 0]);
  else lines.push(next_field ? followUp(record, next_field, options.lang).question
    : fr ? "J'ai les détails essentiels. Vérifiez ce résumé avant de confirmer." : "I have what I need. Please check this short summary before you confirm.");
  return { lines, next_field };
}

export type OffTopicKind = "off_topic" | "greeting";
// Machine-drafted translations for the prototype; a fluent reviewer should check them before any real use.
const redirects: Record<Language, Record<OffTopicKind, string>> = {
  en: { off_topic: "I can only help with wildfire evacuation needs or offers, so I can't help with that one. What do you need right now, or what can you offer?", greeting: "Hi. I'm Lantern's automated helper for wildfire evacuations. What do you need right now, or what can you offer?" },
  fr: { off_topic: "Je peux seulement aider pour les besoins ou les offres liés aux évacuations en cas de feux de forêt. De quoi avez-vous besoin, ou que pouvez-vous offrir ?", greeting: "Bonjour. Je suis l'assistant automatisé de Lantern pour les évacuations. De quoi avez-vous besoin, ou que pouvez-vous offrir ?" },
  es: { off_topic: "Solo puedo ayudar con necesidades u ofertas relacionadas con evacuaciones por incendios forestales. ¿Qué necesita ahora, o qué puede ofrecer?", greeting: "Hola. Soy el asistente automatizado de Lantern para evacuaciones por incendios. ¿Qué necesita ahora, o qué puede ofrecer?" },
  tl: { off_topic: "Makakatulong lang ako sa mga pangangailangan o alok na may kinalaman sa paglikas dahil sa wildfire. Ano ang kailangan mo ngayon, o ano ang maiaalok mo?", greeting: "Kumusta. Ako ang automated na katulong ng Lantern para sa paglikas dahil sa wildfire. Ano ang kailangan mo ngayon, o ano ang maiaalok mo?" },
  pa: { off_topic: "ਮੈਂ ਸਿਰਫ਼ ਜੰਗਲੀ ਅੱਗ ਕਾਰਨ ਘਰ ਛੱਡਣ ਨਾਲ ਜੁੜੀਆਂ ਲੋੜਾਂ ਜਾਂ ਮਦਦ ਦੀਆਂ ਪੇਸ਼ਕਸ਼ਾਂ ਵਿੱਚ ਮਦਦ ਕਰ ਸਕਦਾ ਹਾਂ। ਤੁਹਾਨੂੰ ਹੁਣ ਕੀ ਚਾਹੀਦਾ ਹੈ, ਜਾਂ ਤੁਸੀਂ ਕੀ ਪੇਸ਼ ਕਰ ਸਕਦੇ ਹੋ?", greeting: "ਸਤ ਸ੍ਰੀ ਅਕਾਲ। ਮੈਂ ਜੰਗਲੀ ਅੱਗ ਕਾਰਨ ਘਰ ਛੱਡਣ ਸਮੇਂ ਮਦਦ ਲਈ Lantern ਦਾ ਸਵੈਚਲਿਤ ਸਹਾਇਕ ਹਾਂ। ਤੁਹਾਨੂੰ ਹੁਣ ਕੀ ਚਾਹੀਦਾ ਹੈ, ਜਾਂ ਤੁਸੀਂ ਕੀ ਪੇਸ਼ ਕਰ ਸਕਦੇ ਹੋ?" },
  ar: { off_topic: "يمكنني المساعدة فقط في الاحتياجات أو عروض المساعدة المتعلقة بالإخلاء بسبب حرائق الغابات. ما الذي تحتاجه الآن، أو ما الذي يمكنك تقديمه؟", greeting: "مرحبًا. أنا المساعد الآلي من Lantern للمساعدة أثناء الإخلاء بسبب حرائق الغابات. ما الذي تحتاجه الآن، أو ما الذي يمكنك تقديمه؟" },
};
/** Replies in the language the person wrote in when it is recognisably not English; otherwise in the page language. */
export function redirectReply(kind: OffTopicKind, detected: Language, ui: Language) {
  const lang = detected !== "en" ? detected : ui;
  return { off_topic: true as const, kind, lang, reply: redirects[lang][kind] };
}
