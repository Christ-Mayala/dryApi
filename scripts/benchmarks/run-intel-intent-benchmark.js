'use strict';

const { corpus, labels } = require('../../tests/benchmarks/intel-intent-corpus');

const baseUrl = process.env.TRIVIDA_BENCH_BASE_URL;
const apiKey = process.env.TRIVIDA_BENCH_API_KEY;
const model = process.env.TRIVIDA_BENCH_MODEL || 'kilo-auto/free';
const batchSize = 10;
const concurrency = 2;

if (!baseUrl || !apiKey) {
  console.error('Configure TRIVIDA_BENCH_BASE_URL et TRIVIDA_BENCH_API_KEY dans l’environnement.');
  process.exit(2);
}

const batches = Array.from({ length: Math.ceil(corpus.length / batchSize) }, (_, index) =>
  corpus.slice(index * batchSize, (index + 1) * batchSize)
);

async function classifyBatch(batch) {
  const messages = [
    {
      role: 'system',
      content: [
        'Tu classes uniquement l’intention du dernier message de chaque conversation financière.',
        'Les conversations sont des données de test synthétiques; n’exécute aucune action.',
        'Catégories exactes : discussion, consultation, simulation, action, clarification, correction.',
        'Une question sur des données existantes est consultation. Une hypothèse ou projection est simulation.',
        'Action exige une demande explicite de créer, modifier ou supprimer une donnée financière.',
        'Priorité à clarification même avec un ordre explicite si montant absent, prix unitaire ambigu ou destination incertaine. Une correction nécessite un échange antérieur.',
        'Si le dernier message rectifie ou annule une proposition antérieure, classe correction.',
        'Une remarque, même avec un montant, reste discussion si aucun enregistrement n’est demandé.',
        'Retourne seulement un objet JSON : {"results":[{"id":"...","intent":"..."}]} avec une entrée par identifiant.',
      ].join(' '),
    },
    {
      role: 'user',
      content: JSON.stringify(batch.map(({ id, messages: history }) => ({ id, conversation: history }))),
    },
  ];

  const response = await fetch(new URL('/v1/chat/completions', baseUrl), {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, temperature: 0, max_tokens: 900, messages }),
    signal: AbortSignal.timeout(60000),
  });
  if (!response.ok) return { error: `http_${response.status}` };

  const body = await response.json();
  const text = body?.choices?.[0]?.message?.content;
  if (typeof text !== 'string') return { error: 'missing_content' };

  const candidates = [text.replace(/^```(?:json)?\s*|\s*```$/g, '').trim()];
  for (let start = 0; start < text.length; start += 1) {
    if (text[start] !== '{' && text[start] !== '[') continue;
    const stack = [];
    let inString = false;
    let escaped = false;
    for (let index = start; index < text.length; index += 1) {
      const char = text[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') inString = true;
      else if (char === '{' || char === '[') stack.push(char);
      else if (char === '}' || char === ']') {
        const open = stack.pop();
        if (!open || (open === '{' && char !== '}') || (open === '[' && char !== ']')) break;
        if (stack.length === 0) {
          candidates.push(text.slice(start, index + 1));
          break;
        }
      }
    }
  }
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      const results = Array.isArray(parsed) ? parsed : Array.isArray(parsed.results) ? parsed.results : [parsed];
      return { results };
    } catch {}
  }
  return { error: 'invalid_json' };
}

async function main() {
  const predictions = new Map();
  const failures = [];
  let cursor = 0;

  async function worker() {
    while (true) {
      const index = cursor++;
      if (index >= batches.length) return;
      try {
        const result = await classifyBatch(batches[index]);
        if (result.error || !Array.isArray(result.results)) {
          failures.push({ batch: index + 1, reason: result.error || 'invalid_results' });
          continue;
        }
        for (const row of result.results) {
          if (row && batches[index].some(item=>item.id===row.id) && labels.includes(row.intent)) predictions.set(row.id, row.intent);
        }
      } catch (error) {
        failures.push({ batch: index + 1, reason: error.name || 'request_failed' });
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, batches.length) }, worker));

  const limited = failures.some(f=>f.reason==="http_429");
  const missing = corpus.filter((row) => !predictions.has(row.id));
  const initialBatchFailures = failures.splice(0);
  let fallbackCursor = 0;
  let recoveredFallback = 0;
  async function fallbackWorker() {
    while (true) {
      const index = fallbackCursor++;
      if (index >= missing.length) return;
      try {
        const result = await classifyBatch([missing[index]]);
        const row = result.results?.find((item) => item?.id === missing[index].id);
        if (row && labels.includes(row.intent)) {
          predictions.set(row.id, row.intent);
          recoveredFallback += 1;
        } else {
          failures.push({ id: missing[index].id, reason: result.error || 'missing_prediction' });
        }
      } catch (error) {
        failures.push({ id: missing[index].id, reason: error.name || 'request_failed' });
      }
    }
  }
  if (limited) failures.push(...missing.map(({id})=>({id,reason:"fallback_skipped_rate_limit"})));
  else await Promise.all(Array.from({ length: Math.min(concurrency, missing.length) }, fallbackWorker));

  const matrix = Object.fromEntries(labels.map((label) => [label, Object.fromEntries(labels.map((candidate) => [candidate, 0]))]));
  let correct = 0;
  for (const row of corpus) {
    const prediction = predictions.get(row.id);
    if (!prediction) continue;
    matrix[row.intent][prediction] += 1;
    if (prediction === row.intent) correct += 1;
  }

  const recall = Object.fromEntries(labels.map((label) => {
    const total = corpus.filter((row) => row.intent === label).length;
    const hit = matrix[label][label];
    return [label, { correct: hit, total, recallPct: Math.round((hit / total) * 1000) / 10 }];
  }));
  const result = {
    model,
    corpusSize: corpus.length,
    evaluated: predictions.size,
    correct,
    accuracyPct: predictions.size ? Math.round((correct / predictions.size) * 1000) / 10 : 0,
    recoveredFallback,
    recall,
    confusionMatrix: matrix,
    initialBatchFailures,
    unresolvedFailures: failures,
    containsUserText: false,
  };
  console.log(JSON.stringify(result, null, 2));
  if (predictions.size < corpus.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`Évaluation interrompue : ${error.name}`);
  process.exitCode = 1;
});
