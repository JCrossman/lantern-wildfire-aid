// Measures the engine on the labelled synthetic scenario (story/data). Usage: npm run eval --prefix app [-- --json]
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { AidRecord } from "../server/model.js";
import { loadSeed, Store } from "../server/store.js";

type Expected = Pick<AidRecord, "direction" | "aid_type" | "aid_types" | "urgency" | "region_from" | "region_to" | "quantity" | "accessibility" | "lang" | "safety_flag" | "needs_human_review">;
type Pair = { need_record: string; offer_record: string; aid_type: string };
type Labels = {
  meta?: { expected_counts?: { posts?: number; unique_records?: number; matches?: number } };
  records: { record_id: string; post_ids: string[]; expected: Expected }[];
  matches: Pair[];
  must_not_match: Pair[];
};

const pct = (n: number, d: number) => d ? Math.round(1000 * n / d) / 10 : 100;
const key = (m: Pair) => `${m.need_record}>${m.offer_record}:${m.aid_type}`;

export async function evaluate(dir = resolve(import.meta.dirname, "../../story/data")) {
  const labels = JSON.parse(await readFile(resolve(dir, "labels.json"), "utf8")) as Labels;
  const store = await loadSeed(new Store(), dir);
  const labelOfPost = new Map(labels.records.flatMap(l => l.post_ids.map(id => [id, l] as const)));
  const recordOfPost = new Map(store.records.flatMap(r => r.source_ids.map(id => [id, r] as const)));
  // An engine record takes the label most of its posts carry.
  const labelOfRecord = new Map(store.records.map(r => {
    const votes = r.source_ids.map(id => labelOfPost.get(id)?.record_id ?? "?");
    return [r.id, votes.sort((a, b) => votes.filter(v => v === b).length - votes.filter(v => v === a).length)[0]] as const;
  }));

  // Dedupe as pairwise agreement: are two posts in the same cluster in the labels and in the engine?
  const posts = [...labelOfPost.keys()];
  let tp = 0, fp = 0, fn = 0;
  for (let i = 0; i < posts.length; i++) for (let j = i + 1; j < posts.length; j++) {
    const truth = labelOfPost.get(posts[i]) === labelOfPost.get(posts[j]);
    const got = recordOfPost.get(posts[i])?.id === recordOfPost.get(posts[j])?.id;
    if (truth && got) tp++; else if (got) fp++; else if (truth) fn++;
  }

  // Field accuracy of the stored record each post ended up in, against that post's labelled record.
  const fields = ["direction", "aid_type", "urgency", "region_from", "region_to", "people", "pets", "lang", "safety_flag", "needs_human_review"] as const;
  const right = Object.fromEntries(fields.map(f => [f, 0])) as Record<(typeof fields)[number], number>;
  const misses: Record<string, string[]> = {};
  const sets = { aid: [0, 0, 0], access: [0, 0, 0] }; // found, expected, extra
  let scored = 0;
  for (const [postId, label] of labelOfPost) {
    const got = recordOfPost.get(postId); if (!got) continue;
    const e = label.expected; scored++;
    const pairs: Record<(typeof fields)[number], [unknown, unknown]> = {
      direction: [got.direction, e.direction], aid_type: [got.aid_type, e.aid_type], urgency: [got.urgency, e.urgency],
      region_from: [got.region_from, e.region_from], region_to: [got.region_to, e.region_to],
      people: [got.quantity.people, e.quantity.people], pets: [got.quantity.pets, e.quantity.pets], lang: [got.lang, e.lang],
      safety_flag: [got.safety_flag, e.safety_flag], needs_human_review: [got.needs_human_review, e.needs_human_review],
    };
    for (const f of fields) {
      if (pairs[f][0] === pairs[f][1]) right[f]++;
      else (misses[f] ??= []).push(`${postId}:${String(pairs[f][0])}≠${String(pairs[f][1])}`);
    }
    const physical = got.accessibility.filter(a => a !== "no_visit_needed");
    for (const [bucket, mine, theirs] of [["aid", got.aid_types, e.aid_types], ["access", physical, e.accessibility]] as const) {
      sets[bucket][0] += theirs.filter(a => (mine as string[]).includes(a)).length;
      sets[bucket][1] += theirs.length;
      sets[bucket][2] += (mine as string[]).filter(a => !(theirs as string[]).includes(a)).length;
    }
  }

  const expected = new Set(labels.matches.map(key));
  const forbidden = new Set(labels.must_not_match.map(key));
  const measure = () => {
    const found = store.matches.filter(m => m.status !== "declined")
      .map(m => key({ need_record: labelOfRecord.get(m.need_id)!, offer_record: labelOfRecord.get(m.offer_id)!, aid_type: m.aid_type }));
    return {
      suggested: found.length,
      labelled: new Set(found.filter(k => expected.has(k))).size,
      // The same labelled pair suggested twice means a duplicate post was not collapsed.
      repeats: found.filter((k, i) => found.indexOf(k) !== i),
      unexpected: found.filter(k => !expected.has(k)),
      missed: [...expected].filter(k => !found.includes(k)),
      forbidden_found: found.filter(k => forbidden.has(k)),
    };
  };
  const beforeChecks = measure();
  // The labels' reference assumes a coordinator has completed each manual check. Held records stay held.
  for (const r of store.records) if (r.needs_human_review) r.human_reviewed = true;
  store.refresh();
  const afterChecks = measure();

  return {
    posts: { measured: store.posts, labelled: labels.meta?.expected_counts?.posts ?? posts.length },
    unique_records: { measured: store.records.length, labelled: labels.meta?.expected_counts?.unique_records ?? labels.records.length },
    dedupe_pairs: { precision: pct(tp, tp + fp), recall: pct(tp, tp + fn) },
    field_accuracy: Object.fromEntries(fields.map(f => [f, pct(right[f], scored)])),
    field_misses: misses,
    aid_types: { recall: pct(sets.aid[0], sets.aid[1]), extra: sets.aid[2] },
    accessibility: { recall: pct(sets.access[0], sets.access[1]), extra: sets.access[2] },
    matches_before_checks: beforeChecks,
    matches_after_checks: { ...afterChecks, labelled_total: expected.size },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const r = await evaluate();
  if (process.argv.includes("--json")) console.log(JSON.stringify(r, null, 2));
  else {
    console.log(`Posts ${r.posts.measured} (labels ${r.posts.labelled}); unique records ${r.unique_records.measured} (labels ${r.unique_records.labelled})`);
    console.log(`Dedupe post pairs: precision ${r.dedupe_pairs.precision}%, recall ${r.dedupe_pairs.recall}%`);
    console.log(`Field accuracy per post, rules parser: ${Object.entries(r.field_accuracy).map(([k, v]) => `${k} ${v}%`).join(", ")}`);
    console.log(`aid_types recall ${r.aid_types.recall}% (+${r.aid_types.extra} extra); accessibility recall ${r.accessibility.recall}% (+${r.accessibility.extra} extra)`);
    for (const [name, m] of [["Before manual checks", r.matches_before_checks], ["After manual checks", r.matches_after_checks]] as const)
      console.log(`${name}: ${m.suggested} suggestions, ${m.labelled} distinct labelled pairs; repeats ${JSON.stringify(m.repeats)}; unexpected ${JSON.stringify(m.unexpected)}; missed ${JSON.stringify(m.missed)}; forbidden ${JSON.stringify(m.forbidden_found)}`);
    if (process.argv.includes("--misses")) console.log(JSON.stringify(r.field_misses, null, 1));
  }
}
