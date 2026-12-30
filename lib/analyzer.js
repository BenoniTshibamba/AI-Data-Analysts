'use strict';
// Core analysis engine: numbers are ALWAYS computed from the actual rows.
// An LLM (optional) only helps plan which aggregation to run; it never
// invents the numbers. Without an API key, a rule-based planner is used.

const LIMITS = { maxRows: 10000, maxColumns: 50, maxBytes: 5 * 1024 * 1024, maxQuestionChars: 500 };

function parseCSV(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('CSV is empty. Paste or upload data with a header row.');
  if (Buffer.byteLength(text, 'utf8') > LIMITS.maxBytes) throw new Error(`CSV is too large (max ${LIMITS.maxBytes / 1024 / 1024} MB).`);
  const rows = [];
  let row = [], field = '', inQuotes = false;
  const src = String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"' && src[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') inQuotes = false;
      else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ',' || c === '\t' || c === ';') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  const clean = rows.filter(r => r.some(v => String(v).trim() !== ''));
  if (clean.length < 2) throw new Error('CSV needs a header row and at least one data row.');
  const headers = clean[0].map(h => String(h).trim());
  if (headers.some(h => !h)) throw new Error('Every column needs a header name.');
  if (new Set(headers).size !== headers.length) throw new Error('Column headers must be unique.');
  if (headers.length > LIMITS.maxColumns) throw new Error(`Too many columns (max ${LIMITS.maxColumns}).`);
  if (clean.length - 1 > LIMITS.maxRows) throw new Error(`Too many rows (max ${LIMITS.maxRows.toLocaleString()}).`);
  const records = clean.slice(1).map(r => {
    const o = {};
    headers.forEach((h, i) => { o[h] = (r[i] ?? '').trim(); });
    return o;
  });
  return { headers, records };
}

function isNumber(v) { return v !== '' && v !== null && !Number.isNaN(Number(String(v).replace(/[$,]/g, ''))); }
function toNumber(v) { return Number(String(v).replace(/[$,]/g, '')); }

const DATE_RE = /^\d{4}[-/]\d{1,2}([-/]\d{1,2})?$/;
function profile(headers, records) {
  return headers.map(name => {
    const all = records.map(r => r[name] ?? '');
    const vals = all.filter(v => String(v).trim() !== '');
    const numeric = vals.length > 0 && vals.every(isNumber);
    const date = !numeric && vals.length > 0 && vals.every(v => DATE_RE.test(String(v).trim()));
    const col = { name, type: numeric ? 'number' : date ? 'date' : 'text',
      distinct: new Set(vals).size, nulls: all.length - vals.length };
    if (numeric) { const nums = vals.map(toNumber); col.min = Math.min(...nums); col.max = Math.max(...nums); }
    return col;
  });
}

function suggestQuestions(columns) {
  const num = columns.find(c => c.type === 'number');
  const cat = columns.find(c => c.type === 'text');
  const date = columns.find(c => c.type === 'date') || columns.find(c => /month|date|year/i.test(c.name));
  const out = [];
  if (num && cat) out.push(`Which ${cat.name} brings in the most ${num.name}?`, `What is the average ${num.name} by ${cat.name}?`);
  if (num && date) out.push(`How does ${num.name} trend by ${date.name}?`);
  if (cat) out.push(`How many rows per ${cat.name}?`);
  return out.slice(0, 4);
}

const AGG_WORDS = [
  ['average', 'avg'], ['avg', 'avg'], ['mean', 'avg'],
  ['total', 'sum'], ['sum', 'sum'], ['most', 'sum'], ['highest', 'sum'],
  ['count', 'count'], ['how many', 'count'], ['number of', 'count'],
  ['maximum', 'max'], ['max', 'max'], ['minimum', 'min'], ['min', 'min'],
];

// Rule-based planner: find a group-by column and a metric column mentioned
// (or implied) by the question.
function planRuleBased(question, columns) {
  const q = ' ' + question.toLowerCase() + ' ';
  const mentioned = columns.filter(c => q.includes(c.name.toLowerCase().replace(/_/g, ' ')) || q.includes(c.name.toLowerCase()));
  const numeric = columns.filter(c => c.type === 'number');
  const categorical = columns.filter(c => c.type !== 'number');
  let agg = 'sum';
  for (const [word, fn] of AGG_WORDS) if (q.includes(word)) { agg = fn; break; }
  let metric = mentioned.find(c => c.type === 'number') || numeric[0] || null;
  let groupBy = mentioned.find(c => c.type !== 'number') || null;
  if (!groupBy) {
    // "by region", "per category", trend over month/date...
    const byMatch = q.match(/\b(?:by|per|over|each)\s+([a-z_ ]+?)(?:\?|$)/);
    if (byMatch) groupBy = categorical.find(c => byMatch[1].includes(c.name.toLowerCase()));
  }
  if (!groupBy) groupBy = categorical.find(c => /month|date|day|year/i.test(c.name) && /trend|over time|month/i.test(q))
    || categorical[0] || null;
  if (agg === 'count') metric = null;
  if (!groupBy) throw new Error('Could not find a column to group by. Mention a column name in your question.');
  return { groupBy: groupBy.name, metric: metric ? metric.name : null, agg, planner: 'rule-based' };
}

// Optional LLM planner (OpenAI-compatible). Returns a plan or null.
async function planWithLLM(question, columns) {
  const key = process.env.LLM_API_KEY;
  if (!key) return null;
  const base = process.env.LLM_BASE_URL || 'https://api.openai.com/v1';
  const model = process.env.LLM_MODEL || 'gpt-4o-mini';
  const prompt = `Columns: ${JSON.stringify(columns)}. Question: "${question}". ` +
    'Reply with ONLY JSON: {"groupBy":"<column>","metric":"<numeric column or null>","agg":"sum|avg|count|max|min"}';
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], temperature: 0 }),
  });
  if (!res.ok) throw new Error(`LLM planner failed: ${res.status}`);
  const data = await res.json();
  const plan = JSON.parse(data.choices[0].message.content.replace(/```json|```/g, '').trim());
  const names = columns.map(c => c.name);
  if (!names.includes(plan.groupBy)) throw new Error('LLM planned an unknown column.');
  if (plan.metric && !names.includes(plan.metric)) throw new Error('LLM planned an unknown metric.');
  return { ...plan, planner: `llm:${model}` };
}

function aggregate(records, plan) {
  const groups = new Map();
  for (const r of records) {
    const label = String(r[plan.groupBy] ?? '(blank)');
    if (!groups.has(label)) groups.set(label, []);
    if (!plan.metric) { groups.get(label).push(1); continue; }
    const v = r[plan.metric];
    if (isNumber(v)) groups.get(label).push(toNumber(v));
  }
  let out = [...groups.entries()].filter(([, vals]) => vals.length).map(([label, vals]) => {
    let value;
    if (plan.agg === 'count') value = vals.length;
    else if (plan.agg === 'avg') value = vals.reduce((a, b) => a + b, 0) / vals.length;
    else if (plan.agg === 'max') value = Math.max(...vals);
    else if (plan.agg === 'min') value = Math.min(...vals);
    else value = vals.reduce((a, b) => a + b, 0);
    return { label, value: Math.round(value * 100) / 100 };
  });
  const timeLike = /month|date|day|year/i.test(plan.groupBy);
  out.sort((a, b) => timeLike ? String(a.label).localeCompare(String(b.label)) : b.value - a.value);
  return out.slice(0, 20);
}

const qid = n => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n) ? n : '"' + String(n).replace(/"/g, '""') + '"';
function sqlFor(plan) {
  const fn = { sum: 'SUM', avg: 'AVG', count: 'COUNT', max: 'MAX', min: 'MIN' }[plan.agg];
  const expr = plan.agg === 'count' ? 'COUNT(*)' : `${fn}(${qid(plan.metric)})`;
  const alias = plan.agg === 'count' ? 'count' : `${plan.agg}_${plan.metric}`;
  const order = /month|date|day|year/i.test(plan.groupBy) ? qid(plan.groupBy) : `${alias} DESC`;
  return `SELECT ${qid(plan.groupBy)}, ${expr} AS ${alias}\nFROM data\nGROUP BY ${qid(plan.groupBy)}\nORDER BY ${order}\nLIMIT 20;`;
}

function pythonFor(plan) {
  const fn = { sum: 'sum', avg: 'mean', count: 'count', max: 'max', min: 'min' }[plan.agg];
  if (plan.agg === 'count') {
    return `import pandas as pd\n\ndf = pd.read_csv("data.csv")\nresult = (\n    df.groupby("${plan.groupBy}", as_index=False)\n      .size()\n      .rename(columns={"size": "count"})\n      .sort_values("count", ascending=False)\n      .head(20)\n)\nprint(result)`;
  }
  return `import pandas as pd\n\ndf = pd.read_csv("data.csv")\nresult = (\n    df.groupby("${plan.groupBy}", as_index=False)["${plan.metric}"]\n      .${fn}()\n      .rename(columns={"${plan.metric}": "${plan.agg}_${plan.metric}"})\n      .sort_values("${plan.agg}_${plan.metric}", ascending=False)\n      .head(20)\n)\nprint(result)`;
}

function insightFor(question, plan, chartData) {
  if (!chartData.length) return 'No rows matched.';
  if (/month|date|day|year/i.test(plan.groupBy) && chartData.length > 1) {
    const first = chartData[0], last = chartData[chartData.length - 1];
    const pct = first.value ? ((last.value - first.value) / Math.abs(first.value) * 100).toFixed(1) : 'n/a';
    const peak = chartData.reduce((a, d) => d.value > a.value ? d : a);
    return `${plan.agg} ${plan.metric || 'rows'} went from ${first.value} in ${first.label} to ${last.value} in ${last.label} (${pct}% change), peaking at ${peak.value} in ${peak.label}.`;
  }
  const top = chartData[0];
  const total = chartData.reduce((a, d) => a + d.value, 0);
  const metricLabel = plan.agg === 'count' ? 'rows' : `${plan.agg} ${plan.metric}`;
  const share = total ? ` (${(top.value / total * 100).toFixed(1)}% of ${Math.round(total * 100) / 100} total)` : '';
  const second = chartData[1] ? `, ahead of ${chartData[1].label} at ${chartData[1].value}` : '';
  return `${top.label} leads on ${metricLabel} with ${top.value}${share}${second}.`;
}

async function analyze(csvText, question, opts = {}) {
  if (typeof question !== 'string' || !question.trim()) throw new Error('Ask a question, e.g. "Which region brings in the most revenue?"');
  if (question.length > LIMITS.maxQuestionChars) throw new Error(`Question is too long (max ${LIMITS.maxQuestionChars} characters).`);
  const trace = [];
  const t0 = Date.now();
  const { headers, records } = parseCSV(csvText);
  const columns = profile(headers, records);
  trace.push({ stage: 'Load data', detail: `${records.length} rows, ${headers.length} columns (${columns.map(c => `${c.name}:${c.type}`).join(', ')})`, ms: Date.now() - t0 });

  let plan = null;
  try { plan = await planWithLLM(question, columns); } catch (e) { trace.push({ stage: 'LLM planner', detail: `Fell back to rule-based (${e.message})`, ms: 0 }); }
  if (!plan) plan = planRuleBased(question, columns);
  trace.push({ stage: 'Agent orchestrator', detail: `Plan (${plan.planner}): group by ${plan.groupBy}, ${plan.agg}${plan.metric ? ' of ' + plan.metric : ''}`, ms: Date.now() - t0 });

  const chartData = aggregate(records, plan);
  trace.push({ stage: 'Query database + Run code', detail: `Aggregated ${records.length} rows by ${plan.groupBy} -> ${chartData.length} result rows`, ms: Date.now() - t0 });
  const timeLike = /month|date|day|year/i.test(plan.groupBy);
  const chartType = ['bar', 'line', 'pie'].includes(opts.chartType) ? opts.chartType : (timeLike ? 'line' : 'bar');
  trace.push({ stage: 'Generate chart', detail: `${chartType} chart, ${chartData.length} points`, ms: Date.now() - t0 });

  const insight = insightFor(question, plan, chartData);
  trace.push({ stage: 'Interpret results', detail: 'Read the computed result and wrote the answer', ms: Date.now() - t0 });

  const alias = plan.agg === 'count' ? 'count' : `${plan.agg}_${plan.metric}`;
  const esc = v => /[",\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : v;
  const resultCsv = `${plan.groupBy},${alias}\n` + chartData.map(d => `${esc(d.label)},${d.value}`).join('\n') + '\n';
  return {
    question, plan, columns, rowCount: records.length,
    suggestions: suggestQuestions(columns),
    sql: sqlFor(plan), python: pythonFor(plan), resultCsv,
    chartType, chartData, insight, trace,
  };
}

module.exports = { parseCSV, profile, suggestQuestions, planRuleBased, aggregate, sqlFor, pythonFor, analyze, LIMITS };
