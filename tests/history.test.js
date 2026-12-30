import test from "node:test";
import assert from "node:assert/strict";
import { lab } from "./helpers.js";
import { historicalIntent, revisionFit } from "../src/rerank.js";

const chosen = { chunker: { type: "heading", max: 250 }, retriever: "bm25", k1: 0.9, b: 0.4, rerank: true, expand: true };
const system = lab.build(chosen);
const topDoc = (q) => system.search(q).results[0].chunk.docId;

test("a plain question still gets the current revision", () => {
  assert.equal(topDoc("What is the household energy rate for the first 300 kWh a month?"), "DE-CUS-401-r3");
  assert.equal(topDoc("How many working days does Drin Energy take to answer a solar connection application?"), "DE-ENG-301-r2");
});

test("asking about a named year finds that year's revision, not the newest one", () => {
  assert.equal(topDoc("What was the household energy rate for the first 300 kWh in the 2025 tariff schedule?"), "DE-CUS-401-r2");
  assert.equal(topDoc("What is the household energy rate for the first 300 kWh in the 2026 tariff schedule?"), "DE-CUS-401-r3");
});

test("asking about an explicit revision number finds that revision", () => {
  assert.equal(topDoc("In revision 1 of the solar connection procedure, how many working days did Drin Energy take to answer?"), "DE-ENG-301-r1");
});

test("words like 'previous' switch the recency nudge off instead of pointing at the newest revision", () => {
  const intent = historicalIntent("What was the previous compensation for a 12 hour cut?");
  assert.equal(intent.historical, true);
  assert.equal(revisionFit({ revision: 2, latestRevision: 2 }, intent), 0);
  assert.equal(revisionFit({ revision: 1, latestRevision: 2 }, intent), 0);
});

test("numbers that are not years or revisions are not read as history", () => {
  for (const q of ["How often must transformers above 2500 kVA have a dissolved gas sample?", "Who qualifies for the Priority Services Register?", "people over 75 who live alone"]) {
    assert.equal(historicalIntent(q).historical, false, q);
  }
});

test("Albanian and Italian 'previous' wording is understood", () => {
  assert.equal(historicalIntent("Cili ishte tarifa e mëparshme?").historical, true);
  assert.equal(historicalIntent("Qual era la tariffa precedente?").historical, true);
});
