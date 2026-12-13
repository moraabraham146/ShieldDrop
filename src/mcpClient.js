import crypto from 'crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { getActiveSession } from './oauthMcp.js';

const DROPI_MCP_URL = process.env.DROPI_MCP_URL || 'https://mcp.dropi.co/mcp';

export function normalizePhone(rawPhone) {
  if (!rawPhone) return '';
  return String(rawPhone).replace(/[^0-9]/g, '');
}

export function buildWhatsAppConfirmationLink(rawPhone, customerName = '', orderProduct = '') {
  let digits = normalizePhone(rawPhone);
  if (digits.startsWith('04') && digits.length === 11) {
    digits = '58' + digits.slice(1);
  } else if (digits.startsWith('3') && digits.length === 10) {
    digits = '57' + digits;
  }

  const saludo = customerName ? `Hola ${customerName},` : '¡Hola!';
  const detalle = orderProduct ? ` de *${orderProduct}*` : '';
  const text = `${saludo} te escribimos del equipo de logística para confirmar tu pedido contraentrega${detalle}. Por favor confírmanos tu dirección exacta con punto de referencia y disponibilidad para recibirlo antes de generar tu guía de envío. ¡Muchas gracias!`;

  return {
    wa_url: `https://wa.me/${digits}?text=${encodeURIComponent(text)}`,
    formatted_number: digits,
    message_preview: text
  };
}

async function connectAuthenticatedMcpClient() {
  const session = getActiveSession();
  if (!session || !session.access_token) {
    const authErr = new Error('NO_AUTHENTICATED_SESSION');
    authErr.code = 'AUTH_REQUIRED';
    throw authErr;
  }

  const transport = new StreamableHTTPClientTransport(new URL(DROPI_MCP_URL), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${session.access_token}`
      }
    }
  });

  const client = new Client(
    { name: 'ShieldDrop', version: '1.0.0' },
    { capabilities: {} }
  );

  await client.connect(transport);
  return client;
}

export async function listDropiMcpTools() {
  const client = await connectAuthenticatedMcpClient();
  try {
    const response = await client.listTools();
    return response.tools || [];
  } finally {
    await client.close();
  }
}

export async function fetchRealDropiOrders(limit = 15) {
  const client = await connectAuthenticatedMcpClient();
  try {
    const toolsList = await client.listTools();
    const listOrdersTool = toolsList.tools.find(
      (t) =>
        t.name.toLowerCase().includes('list_orders') ||
        t.name.toLowerCase().includes('listar_ordenes') ||
        (t.name.toLowerCase().includes('order') && t.name.toLowerCase().includes('list'))
    );

    if (!listOrdersTool) {
      throw new Error('La herramienta List Orders no está disponible en el servidor MCP.');
    }

    const props = listOrdersTool.inputSchema?.properties || {};
    const args = {};
    if ('result_number' in props) args.result_number = limit;
    if ('start' in props) args.start = 0;
    if ('limit' in props && !('result_number' in props)) args.limit = limit;
    if ('page' in props && !('start' in props)) args.page = 1;

    const result = await client.callTool({
      name: listOrdersTool.name,
      arguments: args
    });

    const rawText = result?.content?.[0]?.text || '[]';
    return {
      tool_used: listOrdersTool.name,
      arguments_sent: args,
      raw_output: rawText,
      orders: parseOrdersFromMcp(rawText)
    };
  } finally {
    await client.close();
  }
}

export async function auditRealBuyerFingerprint(phone, meta = {}) {
  const cleanPhone = normalizePhone(phone);
  if (!cleanPhone || cleanPhone.length < 7) {
    throw new Error('Número telefónico inválido. Debe tener al menos 7 dígitos.');
  }

  const client = await connectAuthenticatedMcpClient();
  try {
    const toolsList = await client.listTools();
    const fingerprintTool = toolsList.tools.find(
      (t) =>
        t.name.toLowerCase().includes('huella') ||
        t.name.toLowerCase().includes('fingerprint') ||
        t.name.toLowerCase().includes('buyer') ||
        t.name.toLowerCase().includes('comprador')
    );

    if (!fingerprintTool) {
      throw new Error(
        `Herramienta de huella digital no encontrada. Herramientas activas: ${toolsList.tools.map((t) => t.name).join(', ')}`
      );
    }

    const schemaProps = fingerprintTool.inputSchema?.properties || {};
    const args = {};
    if ('phone' in schemaProps) args.phone = cleanPhone;
    if ('telefono' in schemaProps) args.telefono = cleanPhone;
    if ('number' in schemaProps) args.number = cleanPhone;
    if (Object.keys(args).length === 0) {
      const firstKey = Object.keys(schemaProps)[0] || 'phone';
      args[firstKey] = cleanPhone;
    }

    const result = await client.callTool({
      name: fingerprintTool.name,
      arguments: args
    });

    const rawText = result?.content?.[0]?.text || JSON.stringify(result);
    const parsed = parseFingerprintMetrics(cleanPhone, rawText);
    return evaluateRealRisk(parsed, fingerprintTool.name, rawText, meta);
  } finally {
    await client.close();
  }
}

function parseOrdersFromMcp(rawText) {
  try {
    const parsed = JSON.parse(rawText);
    if (Array.isArray(parsed)) return parsed;
    if (Array.isArray(parsed.orders)) return parsed.orders;
    if (Array.isArray(parsed.objects)) return parsed.objects;
    if (Array.isArray(parsed.data)) return parsed.data;
    return [];
  } catch {
    return [];
  }
}

function parseFingerprintMetrics(phone, rawText) {
  const lower = String(rawText || '').toLowerCase();
  const isExplicitlyEmpty =
    !rawText ||
    rawText.trim() === '' ||
    rawText.trim() === '{}' ||
    rawText.trim() === 'null' ||
    lower.includes('sin historial') ||
    lower.includes('no se encontr') ||
    lower.includes('not found') ||
    lower.includes('no data');

  try {
    const json = JSON.parse(rawText);
    const rawDelivery = json.probabilidad_entrega ?? json.delivery_probability ?? null;
    const rawReturn = json.probabilidad_devolucion ?? json.return_probability ?? null;

    const hasMetrics =
      rawDelivery !== null &&
      rawReturn !== null &&
      !(Number(rawDelivery) === 0 && Number(rawReturn) === 0);

    return {
      phone,
      is_null_case: isExplicitlyEmpty || !hasMetrics,
      buyer_type: json.tipo_comprador || json.buyer_type || (hasMetrics ? 'Evaluado' : 'Nuevo / Sin Historial'),
      risk_label: json.etiqueta_riesgo || json.risk_label || (hasMetrics ? 'Con Datos' : 'Nulo / Indeterminado'),
      delivery_probability: hasMetrics ? Number(rawDelivery) : null,
      return_probability: hasMetrics ? Number(rawReturn) : null
    };
  } catch {
    const entregaMatch = rawText.match(/entrega[^\d]*(\d+)/i);
    const devolucionMatch = rawText.match(/devoluci[oó]n[^\d]*(\d+)/i);
    const tipoMatch = rawText.match(/Tipo de comprador[^\w]*([A-Za-zÁÉÍÓÚáéíóúñÑ\s]+)/i);
    const riesgoMatch = rawText.match(/Etiqueta de riesgo[^\w]*([A-Za-zÁÉÍÓÚáéíóúñÑ\s]+)/i);

    const deliveryVal = entregaMatch ? Number(entregaMatch[1]) : null;
    const returnVal = devolucionMatch ? Number(devolucionMatch[1]) : null;
    const hasMetrics =
      deliveryVal !== null &&
      returnVal !== null &&
      !(deliveryVal === 0 && returnVal === 0);

    return {
      phone,
      is_null_case: isExplicitlyEmpty || !hasMetrics,
      buyer_type: tipoMatch ? tipoMatch[1].trim().split('\n')[0] : (hasMetrics ? 'Consultado en Red' : 'Nuevo / Sin Historial'),
      risk_label: riesgoMatch ? riesgoMatch[1].trim().split('\n')[0] : (hasMetrics ? 'Evaluado' : 'Nulo / Indeterminado'),
      delivery_probability: hasMetrics ? deliveryVal : null,
      return_probability: hasMetrics ? returnVal : null
    };
  }
}

function evaluateRealRisk(metrics, toolName, rawOutput, meta = {}) {
  const delivery = metrics.delivery_probability;
  const ret = metrics.return_probability;

  let status = 'REVIEW';
  let badge = 'Confirmación Requerida';
  let recommendation = 'Verificar dirección exacta y disponibilidad de pago contraentrega por WhatsApp antes de despachar.';
  let allowManualOverride = false;

  if (metrics.is_null_case || delivery === null || ret === null) {
    status = 'NULL_PENDING';
    badge = 'Sin Historial (Nulo) — Excepción Manual Disponible';
    recommendation = 'El comprador no posee órdenes finalizadas previas en la red Dropi (resultado nulo). Envía confirmación por WhatsApp y aplica la Excepción de Aprobación Manual.';
    allowManualOverride = true;
  } else if (delivery >= 75 && ret <= 20) {
    status = 'APPROVED';
    badge = 'Aprobado para Despacho';
    recommendation = 'Historial positivo verificado en la red Dropi. Proceder con generación de guía.';
  } else if (ret >= 60 || (delivery < 40 && ret >= 45)) {
    status = 'BLOCKED';
    badge = 'Alto Riesgo - Retenido';
    recommendation = 'Alta tasa de devolución real en Dropi. Retener despacho y solicitar pago anticipado.';
    allowManualOverride = true;
  } else {
    status = 'REVIEW';
    badge = `Riesgo Moderado (${delivery}% / ${ret}%)`;
    recommendation = 'Tendencia mixta en órdenes previas. Confirmar pedido vía WhatsApp antes de enviar.';
    allowManualOverride = true;
  }

  const whatsapp = buildWhatsAppConfirmationLink(
    metrics.phone,
    meta.customer_name || '',
    meta.product || ''
  );

  return {
    audit_id: 'AUD-' + crypto.randomBytes(3).toString('hex').toUpperCase(),
    phone: metrics.phone,
    is_null_case: metrics.is_null_case,
    buyer_type: metrics.buyer_type,
    risk_label: metrics.risk_label,
    delivery_probability: delivery,
    return_probability: ret,
    allow_manual_override: allowManualOverride,
    manual_override: null,
    whatsapp,
    decision: {
      status,
      badge,
      recommendation
    },
    mcp_tool_executed: toolName,
    raw_mcp_response: rawOutput,
    audited_at: new Date().toISOString()
  };
}
