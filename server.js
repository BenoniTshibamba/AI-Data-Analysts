'use strict';
const express = require('express');
const path = require('path');
const fs = require('fs');
const { analyze, parseCSV, profile, suggestQuestions, LIMITS } = require('./lib/analyzer');

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '6mb' }));
// Same-origin by default; set CORS_ORIGIN to allow a separate frontend.
app.use((req, res, next) => {
  if (process.env.CORS_ORIGIN) {
    res.set('Access-Control-Allow-Origin', process.env.CORS_ORIGIN);
    res.set('Access-Control-Allow-Headers', 'Content-Type');
    res.set('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
  }
  next();
});
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/health', (_req, res) => res.json({ status: 'ok', version: require('./package.json').version, limits: LIMITS }));

app.get('/api/sample', (_req, res) => {
  const csv = fs.readFileSync(path.join(__dirname, 'data', 'sample-sales.csv'), 'utf8');
  res.json({ name: 'Sample · E-commerce sales (labeled sample data)', csv });
});

app.post('/api/profile', (req, res) => {
  try {
    const { headers, records } = parseCSV((req.body || {}).csv);
    const columns = profile(headers, records);
    res.json({ rowCount: records.length, columns, suggestions: suggestQuestions(columns), preview: records.slice(0, 10) });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.post('/api/ask', async (req, res) => {
  try {
    const { csv, question, chartType } = req.body || {};
    if (!csv) return res.status(400).json({ error: 'Load or paste a CSV first.' });
    res.json(await analyze(csv, question, { chartType }));
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.use('/api', (_req, res) => res.status(404).json({ error: 'Unknown API route.' }));
// JSON parse errors etc. -> clean JSON, no stack traces.
app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.type === 'entity.too.large' ? 'Payload too large (max 5 MB CSV).' : 'Request failed.' }));

const port = process.env.PORT || 3000;
if (require.main === module) app.listen(port, () => console.log(`AI Data Analyst Agent on http://localhost:${port}`));
module.exports = app;
