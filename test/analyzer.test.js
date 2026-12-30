'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { parseCSV, analyze } = require('../lib/analyzer');

const csv = 'region,revenue\nNorth,100\nSouth,50\nNorth,25\n';

test('parseCSV reads headers and rows', () => {
  const { headers, records } = parseCSV(csv);
  assert.deepStrictEqual(headers, ['region', 'revenue']);
  assert.strictEqual(records.length, 3);
});

test('analyze computes real sums (rule-based, no API key)', async () => {
  delete process.env.LLM_API_KEY;
  const r = await analyze(csv, 'Which region brings in the most revenue?');
  assert.deepStrictEqual(r.chartData, [{ label: 'North', value: 125 }, { label: 'South', value: 50 }]);
  assert.match(r.sql, /SUM\(revenue\)/);
  assert.match(r.python, /groupby\("region"/);
  assert.match(r.insight, /North leads/);
});

test('analyze handles average by category', async () => {
  const r = await analyze('category,units\nAudio,10\nAudio,20\nHome,5\n', 'What is the average units by category?');
  assert.strictEqual(r.chartData[0].label, 'Audio');
  assert.strictEqual(r.chartData[0].value, 15);
});

const { profile, suggestQuestions } = require('../lib/analyzer');

test('count rows per group', async () => {
  const r = await analyze(csv, 'How many rows per region?');
  assert.deepStrictEqual(r.chartData, [{ label: 'North', value: 2 }, { label: 'South', value: 1 }]);
  assert.match(r.sql, /COUNT\(\*\)/);
});

test('trend by month is chronological with line chart and change insight', async () => {
  const trend = 'month,revenue\n2026-02,150\n2026-01,100\n2026-03,200\n';
  const r = await analyze(trend, 'How does revenue trend by month?');
  assert.deepStrictEqual(r.chartData.map(d => d.label), ['2026-01', '2026-02', '2026-03']);
  assert.strictEqual(r.chartType, 'line');
  assert.match(r.insight, /100.0% change/);
});

test('invalid and empty CSV are rejected with clear errors', async () => {
  await assert.rejects(() => analyze('', 'Which region?'), /empty/i);
  await assert.rejects(() => analyze('only,headers\n', 'Which region?'), /at least one data row/);
  await assert.rejects(() => analyze('a,a\n1,2\n', 'Which a?'), /unique/);
  await assert.rejects(() => analyze(csv, ''), /Ask a question/);
});

test('profile reports types, nulls and range; suggestions are generated', () => {
  const { headers, records } = parseCSV('month,region,revenue\n2026-01,North,100\n2026-02,,50\n');
  const cols = profile(headers, records);
  assert.strictEqual(cols.find(c => c.name === 'month').type, 'date');
  assert.strictEqual(cols.find(c => c.name === 'region').nulls, 1);
  assert.strictEqual(cols.find(c => c.name === 'revenue').max, 100);
  assert.ok(suggestQuestions(cols).length >= 2);
});

test('blank numeric cells are skipped, not counted as zero in averages', async () => {
  const r = await analyze('cat,units\nAudio,10\nAudio,\nAudio,20\n', 'What is the average units by cat?');
  assert.strictEqual(r.chartData[0].value, 15);
});

test('result CSV and chart type choice are returned', async () => {
  const r = await analyze(csv, 'Which region brings in the most revenue?', { chartType: 'pie' });
  assert.strictEqual(r.chartType, 'pie');
  assert.match(r.resultCsv, /region,sum_revenue\nNorth,125/);
});
