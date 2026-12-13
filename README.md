# 🛡️ ShieldDrop — Auditoría en Tiempo Real, Confirmación WhatsApp y Control de Devoluciones para Dropi

**Powered by [BrancioTecnology](https://branciotecnology.pages.dev)** | **Hack-atón by Dropi**

---

## 🔒 Arquitectura 100% Real-Time + Control Comercial
**ShieldDrop** se conecta mediante **OAuth 2.0 PKCE (`oauth.dropi.co`)** directamente al servidor MCP oficial de Dropi (`https://mcp.dropi.co/mcp`), sin datos ficticios ni simulaciones:

* **Identidad Visual Completa (`favicon.ico` + `favicon.png`):** Icono multi-resolución personalizado de ShieldDrop para la pestaña del navegador y el encabezado.
* **Autenticación Obligatoria OAuth 2.0:** Vincula la cuenta real del dropshipper en `oauth.dropi.co` respetando el aislamiento total de la *wallet*.
* **Sincronización Real de Órdenes (`list_orders`):** Adaptada dinámicamente al esquema oficial de paginación de Dropi MCP (`result_number` y `start`).
* **Auditoría de Huella Digital en Vivo (`get_customer_fingerprint_profile`):** Consulta el historial real del comprador en la red Dropi y muestra la respuesta cruda del protocolo MCP.
* **Confirmación por WhatsApp en 1 Clic:** Genera enlaces directos (`wa.me`) con normalización automática de prefijos internacionales (Venezuela `+58`, Colombia `+57`) y mensaje pre-redactado para validar dirección y disponibilidad de pago antes del despacho.
* **Excepción de Aprobación Manual (Casos Nulos / Sin Historial):** Permite al operador aprobar manualmente compradores nuevos sin historial (`NULL_PENDING`), registrando responsable y justificación en la bitácora auditable (`MANUALLY_APPROVED`).
* **Calculadora de ROI / Fletes Ahorrados + Limpieza de Historial:** Estima en tiempo real el capital protegido por devoluciones evitadas y permite reiniciar la bitácora desde la interfaz.

---

## 🚀 Instalación y Arranque
```bash
npm install
npm start
```
Abre **`http://localhost:3000`**, autentica tu cuenta en `oauth.dropi.co` y comienza a auditar en vivo.
