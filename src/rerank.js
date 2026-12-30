import { tokenSpans } from "./text.js";

/** Weights are fixed by hand and not tuned on the data. */
export const RERANK_WEIGHTS = { proximity: 0.15, title: 0.3, recency: 0.25 };

/**
 * Smallest window of consecutive tokens that holds every matched query term, as a share of
 * how tight the match is: matched terms / window length, scaled by how many query terms matched.
 * @param {{term: string}[]} tokens chunk tokens in order
 * @param {Set<string>} queryTerms
 * @returns {number} 0 to 1
 */
export function proximity(tokens, queryTerms) {
  if (queryTerms.size === 0) return 0;
  const present = new Set(tokens.map((t) => t.term).filter((t) => queryTerms.has(t)));
  const m = present.size;
  if (m === 0) return 0;
  let best = Infinity;
  const counts = new Map();
  let have = 0;
  let left = 0;
  for (let right = 0; right < tokens.length; right++) {
    const t = tokens[right].term;
    if (present.has(t)) {
      counts.set(t, (counts.get(t) || 0) + 1);
      if (counts.get(t) === 1) have++;
    }
    while (have === m) {
      best = Math.min(best, right - left + 1);
      const l = tokens[left].term;
      if (present.has(l)) {
        counts.set(l, counts.get(l) - 1);
        if (counts.get(l) === 0) have--;
      }
      left++;
    }
  }
  return (m / queryTerms.size) * (m / best);
}

/**
 * 1 for the newest revision of a document, falling by 0.5 for every revision behind it.
 * @param {{revision: number, latestRevision: number}} doc
 */
export function recency(doc) {
  return Math.max(0, 1 - 0.5 * (doc.latestRevision - doc.revision));
}

const OLD_WORDS = /(?<!\p{L})(previous|prior|former|old|older|earlier|superseded|outdated|used to|before the change|vjet[eë]r\p{L}*|m[eë]parsh\p{L}*|precedent[ei]|vecchi[oaei]|prima del)(?!\p{L})/iu;

/**
 * Did the user ask about an older revision on purpose? Then the recency nudge would be wrong.
 * Reads an explicit revision number ("revision 1", "rev. 2"), a year ("the 2025 tariffs")
 * or a word such as "previous" or "old".
 * @param {string} text the question as typed
 * @returns {{historical: boolean, revision: number|null, year: number|null}}
 */
export function historicalIntent(text) {
  const rev = /\b(?:revision|rev\.?|rishikimi|revisione)\s*(\d{1,2})\b/i.exec(text);
  const year = /\b(19\d\d|20\d\d)\b/.exec(text);
  const revision = rev ? Number(rev[1]) : null;
  const y = year ? Number(year[1]) : null;
  return { historical: revision !== null || y !== null || OLD_WORDS.test(text), revision, year: y };
}

/**
 * The recency feature for one document, given what the question asked for.
 * With no historical intent this is plain recency. With an explicit revision or year,
 * the revision that matches it scores 1 and the others 0. With only a word like "previous",
 * the nudge is switched off (0 for all) so the retriever and the other features decide.
 * @param {{revision: number, latestRevision: number, title?: string, date?: string}} doc
 * @param {ReturnType<typeof historicalIntent>} [intent]
 */
export function revisionFit(doc, intent) {
  if (!intent || !intent.historical) return recency(doc);
  if (intent.revision !== null) return doc.revision === intent.revision ? 1 : 0;
  if (intent.year !== null) {
    const titleYear = /\b(19\d\d|20\d\d)\b/.exec(doc.title || "");
    const docYear = titleYear ? Number(titleYear[1]) : doc.date ? Number(doc.date.slice(0, 4)) : null;
    return docYear === intent.year ? 1 : 0;
  }
  return 0;
}

/**
 * Re-order the top results using three cheap signals on top of the retriever score.
 * @param {{index: number, score: number}[]} ranked top results, best first
 * @param {{chunks: import("./chunkers.js").Chunk[], corpus: import("./corpus.js").Corpus,
 *   queryTerms: Set<string>, analyzer: import("./text.js").AnalyzerOptions, weights?: typeof RERANK_WEIGHTS,
 *   intent?: ReturnType<typeof historicalIntent>}} ctx
 */
export function rerank(ranked, { chunks, corpus, queryTerms, analyzer, weights = RERANK_WEIGHTS, intent }) {
  const top = Math.max(...ranked.map((r) => r.score), 0) || 1;
  const rows = ranked.map((r) => {
    const chunk = chunks[r.index];
    const doc = corpus.byId.get(chunk.docId);
    const sec = doc.sections.find((s) => s.passage === chunk.passage);
    const heading = new Set(tokenSpans(`${doc.title} ${sec ? sec.heading : ""}`, analyzer).map((t) => t.term));
    const hits = [...queryTerms].filter((t) => heading.has(t)).length;
    const features = {
      base: r.score / top,
      proximity: proximity(tokenSpans(chunk.text, analyzer), queryTerms),
      title: queryTerms.size ? hits / queryTerms.size : 0,
      recency: doc.latestRevision > 1 ? revisionFit(doc, intent) : recency(doc),
    };
    const rerankScore = features.base + weights.proximity * features.proximity + weights.title * features.title + weights.recency * features.recency;
    return { ...r, rerankScore, features, before: 0 };
  });
  rows.forEach((r, i) => (r.before = i + 1));
  return rows.sort((a, b) => b.rerankScore - a.rerankScore || a.index - b.index);
}
