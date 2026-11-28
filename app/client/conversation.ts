import type { AidRecord } from "../server/model";

export type MissingField = "region" | "people" | "pets" | "access";
export function nextMissingField(record: AidRecord): MissingField | null {
  if (!record.region_to && !record.region_from) return "region";
  const capacityMatters = record.aid_types.some(a => ["accommodation", "transportation", "accessible_transport"].includes(a));
  if (!capacityMatters) return null;
  const text = record.redacted_text;
  const count = "(?:\\d+|one|two|three|four|five|six|un|une|deux|trois|quatre|cinq|uno|dos|tres|isa|dalawa)";
  if (!new RegExp(`\\b${count}\\s+(?:people|person|persons|adults?|personnes?|personas?|tao|guests?|seats?)|(?:family of|household of|for|pour|sommes|somos)\\s+${count}\\b|(?:my mother|my mom|my mum|my father) and (?:i|me)|alone|just me|seul|ma mère et moi`, "i").test(text)) return "people";
  if (!/\b(?:pet|pets|dog|dogs|cat|cats|animal|animals|chien|chiens|chat|chats|animaux|perro|mascota|aso)\b/i.test(text)) return "pets";
  if (!record.accessibility.length && !/no access needs|no accessibility needs|no special access|aucun besoin d.accès|sans besoin d.accès/i.test(text)) return "access";
  return null;
}

export const followUpCopy = {
  en: {
    region: { question: "Which town do you need help in, or where is your offer?", replies: ["Edmonton", "Hinton", "Edson"] },
    people: { question: "How many people is this for?", replies: ["1 person", "2 people", "3 people"] },
    pets: { question: "Are any pets coming with you?", replies: ["No pets", "1 dog", "2 pets"] },
    access: { question: "Is there an access need we should know about?", replies: ["No access needs", "Ground-floor access", "A wheelchair and a ramp"] },
  },
  fr: {
    region: { question: "Dans quelle ville avez-vous besoin d'aide, ou proposez-vous votre aide ?", replies: ["Edmonton", "Hinton", "Edson"] },
    people: { question: "Pour combien de personnes ?", replies: ["1 personne", "2 personnes", "3 personnes"] },
    pets: { question: "Des animaux vous accompagnent-ils ?", replies: ["Sans animaux", "1 chien", "2 animaux"] },
    access: { question: "Avez-vous un besoin d'accès à nous signaler ?", replies: ["Aucun besoin d'accès", "Un accès sans escalier", "Un fauteuil roulant et une rampe"] },
  },
};
