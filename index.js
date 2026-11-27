/**
 * SendPulse Campaigns MCP Server
 * Cria campanhas diárias com Meta templates para Emprego Inglês e Shein
 * Deploy: Railway.app
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import express from 'express';
import { randomUUID } from 'crypto';

const SP_CLIENT_ID     = process.env.SP_CLIENT_ID     || '';
const SP_CLIENT_SECRET = process.env.SP_CLIENT_SECRET || '';
const PORT             = process.env.PORT             || 3000;

const SP_OAUTH  = 'https://api.sendpulse.com/oauth/access_token';
const SP_BASE   = 'https://login.sendpulse.com';

let _token       = null;
let _tokenExpiry = 0;

async function getToken() {
  if (_token && Date.now() < _tokenExpiry - 60_000) return _token;
  const res = await fetch(SP_OAUTH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ grant_type: 'client_credentials', client_id: SP_CLIENT_ID, client_secret: SP_CLIENT_SECRET })
  });
  if (!res.ok) throw new Error(`OAuth2 falhou: ${res.status}`);
  const data = await res.json();
  _token = data.access_token;
  _tokenExpiry = Date.now() + (data.expires_in || 3600) * 1000;
  return _token;
}

const EMPREGO_SOURCE = 'da0359ff-a904-4596-aadd-0aec3514b56e';
const EMPREGO_BOTS = [
  'da0359ff-a904-4596-aadd-0aec3514b56e',
  'cf5dda1b-bdc4-41c1-8407-83a5d95eff86',
  '7200054d-4ee2-454b-95a2-f93e37eb86c0',
  'e83056e8-bda0-471b-a368-23e943b98560',
  'ac816ca7-b489-4119-bd11-2b4a3bc91078',
  '039c4025-6520-4287-87d9-3e2ef74db6fd',
  '797f775c-cccf-4385-adc5-8ad7aad032e6',
  '5858e723-1e4a-4f07-aa3a-a6e838bc8c2f',
  '29a0fed2-7184-4d66-9604-1b7f8ef0548d'
];

const SHEIN_SOURCE = '7295f7e6-b164-4f16-ba85-de938e589cfe';
const SHEIN_BOTS = [
  '7295f7e6-b164-4f16-ba85-de938e589cfe',
  'f57051e2-eb00-43b5-9624-ab95b995c2c0'
];

const EMPREGO_SCHEDULE = [
  { name: 'amazon05',   hour: 14, tomorrow: false },
  { name: 'usps02',     hour: 17, tomorrow: false },
  { name: 'fritolay03', hour: 20, tomorrow: false },
  { name: 'usps01',     hour: 21, tomorrow: false },
  { name: 'coca05',     hour: 22, tomorrow: false },
  { name: 'walmart02',  hour: 23, tomorrow: false },
  { name: 'amazon01',   hour:  0, tomorrow: true  }
];

const SHEIN_TEMPLATES = ['bolsa01','bolsa02','maquiagem01','maquiagem02','sapatos01','sapatos02','roupas01','roupas02','joias01','joias02'];

const SHEIN_SLOTS = [
  { hour: 13, tomorrow: false }, { hour: 14, tomorrow: false },
  { hour: 16, tomorrow: false }, { hour: 17, tomorrow: false },
  { hour: 19, tomorrow: false }, { hour: 20, tomorrow: false },
  { hour: 21, tomorrow: false }, { hour: 22, tomorrow: false },
  { hour: 23, tomorrow: false }, { hour:  0, tomorrow: true  }
];

function getBRTDates() {
  const pad = n => String(n).padStart(2, '0');
  const fmt = d => `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
  const brt = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
  const tom = new Date(brt.getTime() + 86_400_000);
  return { today: fmt(brt), tomorrow: fmt(tom) };
}

function slotDate(hour, isTomorrow, { today, tomorrow }) {
  return `${isTomorrow ? tomorrow : today} ${String(hour).padStart(2,'0')}:00`;
}

function getBodyText(tpl) {
  const mbt = tpl.messenger_business_template;
  if (!mbt || !mbt.components) return mbt ? mbt.name : '';
  for (const c of mbt.components) {
    if ((c.type === 'BODY' || c.type === 'body') && c.text) return c.text;
  }
  return mbt.name || '';
}

function buildComponents(tpl) {
  const text = getBodyText(tpl);
  const regex = /\{\{(\w+)\}\}/g;
  const varMap = { '1': 'full_name', '2': 'email', '3': 'phone' };
  const params = []; const seen = {}; let match;
  while ((match = regex.exec(text)) !== null) {
    const v = match[1], attr = varMap[v] || v;
    if (!seen[v]) { seen[v] = true; params.push({ type: 'text', parameter_name: attr, text: `{{${attr}}}` }); }
  }
  return params.length ? [{ type: 'body', parameters: params }] : [];
}

async function fetchTemplates(botId, token) {
  const res = await fetch(`${SP_BASE}/api/messenger-service/bots/${botId}/templates?limit=200`, { headers: { Authorization: `Bearer ${token}` } });
  const data = await res.json();
  return Array.isArray(data) ? data : (data.data || []);
}

async function createCampaign({ botId, source, tpl, sendDate, token }) {
  const body = {
    bot_id: botId, source, actions: [],
    messages: [{ template: { name: tpl.messenger_business_template.name, language: { code: 'en' }, components: buildComponents(tpl) } }],
    options: { notification_type: 'REGULAR', message_type: 'UTILITY', is_draft: false, send_date: sendDate, title: getBodyText(tpl) }
  };
  const res = await fetch(`${SP_BASE}/api/messenger-service/campaigns`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json();
  return { ok: res.ok && !data.error, data };
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length-1; i>0; i--) { const j = Math.floor(Math.random()*(i+1)); [a[i],a[j]]=[a[j],a[i]]; }
  return a;
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function runEmprego() {
  const token = await getToken(); const dates = getBRTDates();
  const templates = await fetchTemplates(EMPREGO_SOURCE, token);
  let ok=0, fail=0; const errors=[];
  const schedule = EMPREGO_SCHEDULE.map(s => ({ name: s.name, date: slotDate(s.hour, s.tomorrow, dates) }));
  for (const botId of EMPREGO_BOTS) {
    for (const slot of EMPREGO_SCHEDULE) {
      const tpl = templates.find(t => t.messenger_business_template?.name === slot.name);
      if (!tpl) { fail++; errors.push(`Bot ${botId}: template "${slot.name}" não encontrado`); continue; }
      const result = await createCampaign({ botId, source: EMPREGO_SOURCE, tpl, sendDate: slotDate(slot.hour, slot.tomorrow, dates), token });
      if (result.ok) ok++; else { fail++; errors.push(`Bot ${botId} / ${slot.name}: ${JSON.stringify(result.data)}`); }
      await sleep(120);
    }
  }
  return { summary: `Emprego OK=${ok} FAIL=${fail} de ${ok+fail}`, dates, schedule, errors };
}

async function runShein() {
  const token = await getToken(); const dates = getBRTDates();
  const templates = await fetchTemplates(SHEIN_SOURCE, token);
  const order = shuffle(SHEIN_TEMPLATES); let ok=0, fail=0; const errors=[];
  for (const botId of SHEIN_BOTS) {
    for (let i=0; i<SHEIN_SLOTS.length; i++) {
      const slot = SHEIN_SLOTS[i]; const templateName = order[i];
      const tpl = templates.find(t => t.messenger_business_template?.name === templateName);
      if (!tpl) { fail++; errors.push(`Bot ${botId}: template "${templateName}" não encontrado`); continue; }
      const result = await createCampaign({ botId, source: SHEIN_SOURCE, tpl, sendDate: slotDate(slot.hour, slot.tomorrow, dates), token });
      if (result.ok) ok++; else { fail++; errors.push(`Bot ${botId} / ${templateName}: ${JSON.stringify(result.data)}`); }
      await sleep(120);
    }
  }
  return { summary: `Shein OK=${ok} FAIL=${fail} de ${ok+fail}`, dates, order, errors };
}

function buildMcpServer() {
  const server = new McpServer({ name: 'sendpulse-campaigns', version: '1.0.0' });

  server.tool('status', 'Verifica autenticação com SendPulse e data BRT atual', {}, async () => {
    try {
      const token = await getToken(); const dates = getBRTDates();
      return { content: [{ type: 'text', text: JSON.stringify({ ok: true, token: token.substring(0,20)+'...', expires_at: new Date(_tokenExpiry).toISOString(), brt_today: dates.today, brt_tomorrow: dates.tomorrow }, null, 2) }] };
    } catch(err) { return { content: [{ type: 'text', text: `Erro: ${err.message}` }], isError: true }; }
  });

  server.tool('emprego_diario', 'Cria as 63 campanhas diárias do nicho Emprego Inglês no SendPulse (9 bots × 7 templates, horários BRT). Datas calculadas automaticamente.', {}, async () => {
    try { const r = await runEmprego(); return { content: [{ type: 'text', text: JSON.stringify(r, null, 2) }] }; }
    catch(err) { return { content: [{ type: 'text', text: `Erro: ${err.message}` }], isError: true }; }
  });

  server.tool('shein_diario', 'Cria as 20 campanhas diárias do nicho Shein no SendPulse (2 bots × 10 templates em ordem aleatória, horários BRT). Datas calculadas automaticamente.', {}, async () => {
    try { const r = await runShein(); return { content: [{ type: 'text', text: JSON.stringify(r, null, 2) }] }; }
    catch(err) { return { content: [{ type: 'text', text: `Erro: ${err.message}` }], isError: true }; }
  });

  return server;
}

const app = express();
const sessions = new Map();
app.use(express.json());
app.get('/health', (_req, res) => res.json({ status: 'ok' }));

app.post('/mcp', async (req, res) => {
  const sessionId = req.headers['mcp-session-id'];
  if (sessionId && sessions.has(sessionId)) { await sessions.get(sessionId).handleRequest(req, res, req.body); return; }
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID() });
  transport.onclose = () => { if (transport.sessionId) sessions.delete(transport.sessionId); };
  const server = buildMcpServer();
  await server.connect(transport);
  if (transport.sessionId) sessions.set(transport.sessionId, transport);
  await transport.handleRequest(req, res, req.body);
});

app.get('/mcp', async (req, res) => {
  const sessionId = req.headers['mcp-session-id'];
  if (!sessionId || !sessions.has(sessionId)) return res.status(400).json({ error: 'Sessão inválida' });
  await sessions.get(sessionId).handleRequest(req, res);
});

app.delete('/mcp', (req, res) => {
  const sessionId = req.headers['mcp-session-id'];
  if (sessionId) sessions.delete(sessionId);
  res.status(200).json({ ok: true });
});

app.listen(PORT, () => {
  console.log(`✅ SendPulse MCP server rodando na porta ${PORT}`);
  console.log(`   SP_CLIENT_ID configurado: ${SP_CLIENT_ID ? 'SIM' : 'NÃO ⚠️'}`);
});
