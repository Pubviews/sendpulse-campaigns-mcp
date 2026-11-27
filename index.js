/**
 * SendPulse Campaigns MCP Server â Stateless implementation
 * Cria campanhas diÃ¡rias com Meta templates para Emprego InglÃªs e Shein
 */

import express from 'express';

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3000;
const SP_OAUTH  = 'https://api.sendpulse.com/oauth/access_token';
const SP_BASE   = 'https://login.sendpulse.com';

const SP_CLIENT_ID     = process.env.SP_CLIENT_ID     || '';
const SP_CLIENT_SECRET = process.env.SP_CLIENT_SECRET || '';

// ââ Token cache âââââââââââââââââââââââââââââââââââââââââââââââââââââââââââââ
let _token       = null;
let _tokenExpiry = 0;

async function getToken() {
  if (_token && Date.now() < _tokenExpiry - 60_000) return _token;
  const res = await fetch(SP_OAUTH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grant_type:    'client_credentials',
      client_id:     SP_CLIENT_ID,
      client_secret: SP_CLIENT_SECRET,
    }),
  });
  if (!res.ok) throw new Error(`OAuth2 falhou: ${res.status} ${await res.text()}`);
  const data = await res.json();
  _token       = data.access_token;
  _tokenExpiry = Date.now() + (data.expires_in || 3600) * 1000;
  return _token;
}

// ââ Date helpers (BRT = UTC-3) âââââââââââââââââââââââââââââââââââââââââââââââ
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

// ââ Template helpers ââââââââââââââââââââââââââââââââââââââââââââââââââââââââââ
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

// ââ Dados dos bots ââââââââââââââââââââââââââââââââââââââââââââââââââââââââââââ
const EMPREGO_SOURCE = 'da0359ff-a904-4596-aadd-0aec3514b56e';
const EMPREGO_BOTS = [
  'da0359ff-a904-4596-aadd-0aec3514b56e',
  'cf5dda1b-bdc4-41c1-8407-83a5d95eff86',
  '7200054d-4ee2-454b-95a2-f93e37eb86c0',
  'e83056e8-bda0-471b-a368-23e943b98560', // Emma Miller (23 contacts â TESTE)
  'ac816ca7-b489-4119-bd11-2b4a3bc91078',
  '039c4025-6520-4287-87d9-3e2ef74db6fd',
  '797f775c-cccf-4385-adc5-8ad7aad032e6',
  '5858e723-1e4a-4f07-aa3a-a6e838bc8c2f',
  '29a0fed2-7184-4d66-9604-1b7f8ef0548d',
];

const SHEIN_SOURCE = '7295f7e6-b164-4f16-ba85-de938e589cfe';
const SHEIN_BOTS = [
  '7295f7e6-b164-4f16-ba85-de938e589cfe',
  'f57051e2-eb00-43b5-9624-ab95b995c2c0',
];

// Template por slot: [nome, hora, isTomorrow]
const EMPREGO_SCHEDULE = [
  { name: 'amazon05',   hour: 14, tomorrow: false },
  { name: 'usps02',     hour: 17, tomorrow: false },
  { name: 'fritolay03', hour: 20, tomorrow: false },
  { name: 'usps01',     hour: 21, tomorrow: false },
  { name: 'coca05',     hour: 22, tomorrow: false },
  { name: 'walmart02',  hour: 23, tomorrow: false },
  { name: 'amazon01',   hour:  0, tomorrow: true  },
];

const SHEIN_TEMPLATES = [
  'bolsa01','bolsa02','maquiagem01','maquiagem02',
  'sapatos01','sapatos02','roupas01','roupas02','joias01','joias02',
];

const SHEIN_SLOTS = [
  { hour: 13, tomorrow: false }, { hour: 14, tomorrow: false },
  { hour: 16, tomorrow: false }, { hour: 17, tomorrow: false },
  { hour: 19, tomorrow: false }, { hour: 20, tomorrow: false },
  { hour: 21, tomorrow: false }, { hour: 22, tomorrow: false },
  { hour: 23, tomorrow: false }, { hour:  0, tomorrow: true  },
];

// ââ API helpers âââââââââââââââââââââââââââââââââââââââââââââââââââââââââââââââ
async function fetchTemplates(botId) {
  const token = await getToken();
  const res = await fetch(`${SP_BASE}/api/messenger-service/bots/${botId}/templates?limit=200`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`Templates falhou (${botId}): ${res.status}`);
  const data = await res.json();
  return Array.isArray(data) ? data : (data.data || []);
}

async function createCampaign({ botId, source, tpl, sendDate }) {
  const token = await getToken();
  const body = {
    bot_id:  botId,
    source,
    actions: [],
    messages: [{
      template: {
        name:       tpl.messenger_business_template.name,
        language:   { code: 'en' },   // â ï¸ NUNCA MUDAR ESTE CAMPO
        components: buildComponents(tpl),
      },
    }],
    options: {
      notification_type: 'REGULAR',
      message_type:      'UTILITY',
      is_draft:          false,
      send_date:         sendDate,
      title:             getBodyText(tpl),
    },
  };
  const res = await fetch(`${SP_BASE}/api/messenger-service/campaigns`, {
    method:  'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body:    JSON.stringify(body),
  });
  const data = await res.json();
  return { ok: res.ok && !data.error, status: res.status, data };
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length-1; i>0; i--) {
    const j = Math.floor(Math.random()*(i+1));
    [a[i],a[j]] = [a[j],a[i]];
  }
  return a;
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// ââ Business logic ââââââââââââââââââââââââââââââââââââââââââââââââââââââââââââ
async function runEmprego() {
  const dates = getBRTDates();
  const templates = await fetchTemplates(EMPREGO_SOURCE);
  let ok=0, fail=0; const errors=[];

  for (const botId of EMPREGO_BOTS) {
    for (const slot of EMPREGO_SCHEDULE) {
      const tpl = templates.find(t => t.messenger_business_template?.name === slot.name);
      if (!tpl) {
        fail++;
        errors.push(`Bot ${botId.substring(0,8)}: template "${slot.name}" nÃ£o encontrado`);
        continue;
      }
      const sendDate = slotDate(slot.hour, slot.tomorrow, dates);
      const result = await createCampaign({ botId, source: EMPREGO_SOURCE, tpl, sendDate });
      if (result.ok) {
        ok++;
      } else {
        fail++;
        errors.push(`Bot ${botId.substring(0,8)} / ${slot.name}: HTTP ${result.status} ${JSON.stringify(result.data)}`);
      }
      await sleep(120);
    }
  }

  return { summary: `Emprego OK=${ok} FAIL=${fail} de ${ok+fail}`, dates, errors };
}

async function runShein() {
  const dates = getBRTDates();
  const templates = await fetchTemplates(SHEIN_SOURCE);
  const order = shuffle(SHEIN_TEMPLATES);
  let ok=0, fail=0; const errors=[];

  for (const botId of SHEIN_BOTS) {
    for (let i=0; i<SHEIN_SLOTS.length; i++) {
      const slot = SHEIN_SLOTS[i];
      const templateName = order[i];
      const tpl = templates.find(t => t.messenger_business_template?.name === templateName);
      if (!tpl) {
        fail++;
        errors.push(`Bot ${botId.substring(0,8)}: template "${templateName}" nÃ£o encontrado`);
        continue;
      }
      const sendDate = slotDate(slot.hour, slot.tomorrow, dates);
      const result = await createCampaign({ botId, source: SHEIN_SOURCE, tpl, sendDate });
      if (result.ok) {
        ok++;
      } else {
        fail++;
        errors.push(`Bot ${botId.substring(0,8)} / ${templateName}: HTTP ${result.status} ${JSON.stringify(result.data)}`);
      }
      await sleep(120);
    }
  }

  return { summary: `Shein OK=${ok} FAIL=${fail} de ${ok+fail}`, dates, order, errors };
}

// ââ Tool handlers âââââââââââââââââââââââââââââââââââââââââââââââââââââââââââââ
async function toolStatus() {
  const token = await getToken();
  const dates = getBRTDates();
  return JSON.stringify({
    ok: true,
    token: token.substring(0,20)+'...',
    expires_at: new Date(_tokenExpiry).toISOString(),
    brt_today: dates.today,
    brt_tomorrow: dates.tomorrow,
    SP_CLIENT_ID: SP_CLIENT_ID ? 'SIM' : 'NÃO â ï¸',
    emprego_bots: EMPREGO_BOTS.length,
    shein_bots:   SHEIN_BOTS.length,
  }, null, 2);
}

async function toolEmpregoDiario() {
  const r = await runEmprego();
  return JSON.stringify(r, null, 2);
}

async function toolSheinDiario() {
  const r = await runShein();
  return JSON.stringify(r, null, 2);
}

// ââ Tool definitions ââââââââââââââââââââââââââââââââââââââââââââââââââââââââââ
const TOOLS = [
  {
    name: 'status',
    description: 'Verifica autenticaÃ§Ã£o SendPulse e retorna status do servidor MCP com datas BRT',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'emprego_diario',
    description: 'Cria 63 campanhas diÃ¡rias de Emprego InglÃªs (9 bots Ã 7 templates) com Meta templates aprovados',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'shein_diario',
    description: 'Cria 20 campanhas diÃ¡rias da Shein (2 bots Ã 10 templates em ordem aleatÃ³ria) com Meta templates aprovados',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
];

// ââ MCP message handler (stateless) ââââââââââââââââââââââââââââââââââââââââââ
async function handleMcpMessage(msg) {
  const { jsonrpc = '2.0', id, method, params = {} } = msg;
  const isNotification = id === undefined || id === null;

  try {
    switch (method) {
      case 'initialize':
        return {
          jsonrpc, id,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'sendpulse-campaigns', version: '1.0.0' },
          },
        };

      case 'notifications/initialized':
      case 'ping':
        if (isNotification) return null;
        return { jsonrpc, id, result: {} };

      case 'tools/list':
        return { jsonrpc, id, result: { tools: TOOLS } };

      case 'tools/call': {
        const name = params.name;
        let text;
        if      (name === 'status')          text = await toolStatus();
        else if (name === 'emprego_diario')  text = await toolEmpregoDiario();
        else if (name === 'shein_diario')    text = await toolSheinDiario();
        else throw new Error(`Tool desconhecida: ${name}`);

        return {
          jsonrpc, id,
          result: { content: [{ type: 'text', text }] },
        };
      }

      default:
        if (isNotification) return null;
        return {
          jsonrpc, id,
          error: { code: -32601, message: `Method not found: ${method}` },
        };
    }
  } catch (err) {
    console.error(`[MCP] Erro em ${method}:`, err.message);
    if (isNotification) return null;
    return {
      jsonrpc, id,
      error: { code: -32603, message: err.message },
    };
  }
}

// ââ Express routes ââââââââââââââââââââââââââââââââââââââââââââââââââââââââââââ
app.post('/mcp', async (req, res) => {
  res.setHeader('Content-Type', 'application/json');

  const body = req.body;
  if (!body) {
    return res.status(400).json({ error: 'Body vazio' });
  }

  // Batch request (array)
  if (Array.isArray(body)) {
    const responses = await Promise.all(body.map(handleMcpMessage));
    return res.json(responses.filter(r => r !== null));
  }

  // Single request
  const response = await handleMcpMessage(body);
  if (response === null) {
    return res.status(202).end();
  }
  return res.json(response);
});

// GET /mcp â para clientes que tentam SSE
app.get('/mcp', (req, res) => {
  res.status(405).json({ error: 'Use POST /mcp' });
});

// DELETE /mcp â cleanup de sessÃ£o (stateless: sempre ok)
app.delete('/mcp', (req, res) => {
  res.status(200).json({ ok: true });
});

app.get('/health', (_req, res) => {
  res.json({ status: 'ok' });
});

app.listen(PORT, () => {
  console.log(`â SendPulse MCP server rodando na porta ${PORT}`);
  console.log(`   SP_CLIENT_ID configurado: ${SP_CLIENT_ID ? 'SIM' : 'NÃO â ï¸'}`);
});
// v2
