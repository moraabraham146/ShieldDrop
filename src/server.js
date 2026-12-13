import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  buildDropiAuthorizationUrl,
  exchangeCodeForToken,
  setManualBearerToken,
  getActiveSession,
  clearSession
} from './oauthMcp.js';
import {
  listDropiMcpTools,
  fetchRealDropiOrders,
  auditRealBuyerFingerprint,
  buildWhatsAppConfirmationLink
} from './mcpClient.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

app.get('/', (req, res) => {
  const indexPath = path.join(__dirname, '..', 'public', 'index.html');
  let html = fs.readFileSync(indexPath, 'utf-8');
  html = html
    .replace(/<title>.*?<\/title>/, '<title>ShieldDrop AI</title>');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.send(html);
});

app.use(express.static(path.join(__dirname, '..', 'public'), { etag: false, maxAge: 0 }));

const DATA_DIR = path.join(__dirname, '..', 'data');
const HISTORY_FILE = path.join(DATA_DIR, 'real_audits.json');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function loadRealHistory() {
  try {
    if (fs.existsSync(HISTORY_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf-8'));
      return parsed.map((item) => {
        if (!item.whatsapp || !item.whatsapp.wa_url) {
          item.whatsapp = buildWhatsAppConfirmationLink(item.phone);
        }
        return item;
      });
    }
  } catch (e) {
    console.error('Error leyendo historial real:', e.message);
  }
  return [];
}

function saveRealHistory(list) {
  fs.writeFileSync(HISTORY_FILE, JSON.stringify(list.slice(0, 100), null, 2), 'utf-8');
}

function appendRealHistory(record) {
  const list = loadRealHistory();
  list.unshift(record);
  saveRealHistory(list);
}

app.get('/api/auth/status', async (req, res) => {
  const session = getActiveSession();
  if (!session || !session.access_token) {
    return res.json({
      authenticated: false,
      mcp_endpoint: process.env.DROPI_MCP_URL || 'https://mcp.dropi.co/mcp',
      oauth_domain: 'https://oauth.dropi.co'
    });
  }

  try {
    const tools = await listDropiMcpTools();
    return res.json({
      authenticated: true,
      connected_at: session.connected_at,
      client_id: session.client_id,
      mcp_endpoint: process.env.DROPI_MCP_URL || 'https://mcp.dropi.co/mcp',
      default_shipping_cost: Number(process.env.DEFAULT_RTO_SHIPPING_COST || 5.50),
      available_tools: tools.map((t) => ({ name: t.name, description: t.description }))
    });
  } catch (error) {
    clearSession();
    return res.json({
      authenticated: false,
      error: 'La sesión OAuth expiró o fue cerrada en otra ventana. Vuelve a iniciar sesión con Dropi.'
    });
  }
});

app.get('/auth/login', async (req, res) => {
  try {
    const authUrl = await buildDropiAuthorizationUrl();
    res.redirect(authUrl);
  } catch (error) {
    res.status(500).send(`Error iniciando autenticación OAuth con Dropi: ${error.message}`);
  }
});

app.get('/auth/callback', async (req, res) => {
  const { code, state, error, error_description } = req.query;
  if (error) {
    return res.redirect(`/?auth_error=${encodeURIComponent(error_description || error)}`);
  }
  try {
    await exchangeCodeForToken(code, state);
    res.redirect('/');
  } catch (err) {
    res.redirect(`/?auth_error=${encodeURIComponent(err.message)}`);
  }
});

app.post('/api/auth/token', async (req, res) => {
  try {
    const { token } = req.body;
    setManualBearerToken(token);
    const tools = await listDropiMcpTools();
    res.json({
      authenticated: true,
      tools_count: tools.length
    });
  } catch (err) {
    clearSession();
    res.status(401).json({ error: `No se pudo validar la sesión con Dropi MCP: ${err.message}` });
  }
});

app.post('/api/auth/logout', (req, res) => {
  clearSession();
  res.json({ authenticated: false });
});

app.get('/api/orders/real', async (req, res) => {
  try {
    const result = await fetchRealDropiOrders(20);
    res.json(result);
  } catch (err) {
    const status = err.code === 'AUTH_REQUIRED' ? 401 : 502;
    res.status(status).json({ error: err.message });
  }
});

app.post('/api/audit/real-phone', async (req, res) => {
  try {
    const { phone, customer_name, product } = req.body;
    const audit = await auditRealBuyerFingerprint(phone, { customer_name, product });
    appendRealHistory(audit);
    res.json({ audit });
  } catch (err) {
    const status = err.code === 'AUTH_REQUIRED' ? 401 : 502;
    res.status(status).json({ error: err.message });
  }
});

app.post('/api/audit/:auditId/manual-approve', (req, res) => {
  const { auditId } = req.params;
  const { reason, operator } = req.body;

  if (!reason || reason.trim().length < 5) {
    return res.status(400).json({
      error: 'Debes indicar una justificación operativa de al menos 5 caracteres para registrar la excepción manual.'
    });
  }

  const history = loadRealHistory();
  const idx = history.findIndex((item) => item.audit_id === auditId);

  if (idx === -1) {
    return res.status(404).json({ error: 'Registro de auditoría no encontrado.' });
  }

  const record = history[idx];
  const previousStatus = record.decision.status;

  record.decision = {
    status: 'MANUALLY_APPROVED',
    badge: 'Aprobado Manualmente (Excepción)',
    recommendation: `Excepción operativa aplicada sobre caso ${record.is_null_case ? 'nulo / sin historial' : previousStatus}. Autorizado para despacho.`
  };

  record.manual_override = {
    applied: true,
    previous_status: previousStatus,
    reason: reason.trim(),
    approved_by: (operator && operator.trim()) || 'Operador Tienda Dropi',
    approved_at: new Date().toISOString()
  };

  history[idx] = record;
  saveRealHistory(history);

  res.json({ audit: record });
});

app.get('/api/history/real', (req, res) => {
  const history = loadRealHistory();
  res.json({
    metrics: {
      total_audited: history.length,
      approved: history.filter((h) => h.decision?.status === 'APPROVED').length,
      manually_approved: history.filter((h) => h.decision?.status === 'MANUALLY_APPROVED').length,
      null_pending: history.filter((h) => h.decision?.status === 'NULL_PENDING').length,
      review: history.filter((h) => h.decision?.status === 'REVIEW').length,
      blocked: history.filter((h) => h.decision?.status === 'BLOCKED').length
    },
    history
  });
});

app.delete('/api/history/real', (req, res) => {
  saveRealHistory([]);
  res.json({ cleared: true });
});

app.listen(PORT, () => {
  console.log(`\n================================================================`);
  console.log(`  ShieldDrop`);
  console.log(`  Powered by BrancioTecnology`);
  console.log(`  Abre en navegador: http://localhost:${PORT}`);
  console.log(`  Servidor MCP:      ${process.env.DROPI_MCP_URL || 'https://mcp.dropi.co/mcp'}`);
  console.log(`================================================================\n`);
});
