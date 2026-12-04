// Las conexiones de la Oficina, probadas de verdad y no solo «configuradas»: Odoo (entra y cuenta
// compañías), la API de Claude (la clave responde), el correo (SMTP acepta la conexión) y el plugin de
// Hacienda (habló hace poco). El Inicio las muestra como puntos verde / rojo / gris. Se prueban al pedirlo
// y se guardan unos minutos; nunca en cada carga de pantalla.
const CACHE = new WeakMap();   // por inquilino (su base de datos es el objeto estable)
const VIGENCIA_MS = 5 * 60e3;
const PLUGIN_RECIENTE_MS = 15 * 60e3;

export async function conexiones(ctx, { probar = false, fetchImpl = globalThis.fetch } = {}) {
  const previo = CACHE.get(ctx.db);
  if (!probar && previo && Date.now() - previo.cuando < VIGENCIA_MS) return { ...previo.resultado, plugin: estadoPlugin(ctx) };
  const resultado = { cuando: new Date().toISOString(), odoo: await probarOdoo(ctx), claude: await probarClaude(ctx, fetchImpl), correo: await probarCorreo(ctx) };
  CACHE.set(ctx.db, { cuando: Date.now(), resultado });
  return { ...resultado, plugin: estadoPlugin(ctx) };
}

async function probarOdoo(ctx) {
  const t0 = Date.now();
  if (ctx.cfg.ODOO_SIMULADO) return { estado: "ok", texto: `Simulado (${ctx.cfg.ODOO_SIMULADO})`, ms: 0 };
  if (!ctx.cfg.ODOO_URL) return { estado: "sin-configurar", texto: "Falta ODOO_URL" };
  try {
    const odoo = ctx.corridas.crearCliente({ meta: { escribe: false } });
    if (odoo.timeoutMs) odoo.timeoutMs = Math.min(odoo.timeoutMs, 20_000);
    await odoo.conectar();
    const propias = await odoo.companiasPermitidas();
    const total = await odoo.leer("res.company", "search_count", [[]], {}).catch(() => null);
    const faltan = total != null ? total - propias.length : 0;
    return { estado: faltan > 0 ? "aviso" : "ok", texto: `${ctx.cfg.ODOO_USER || "?"} en ${String(ctx.cfg.ODOO_URL).replace(/^https?:\/\//, "")} · ${propias.length} compañías${faltan > 0 ? ` (el usuario no tiene ${faltan} de ${total})` : ""}`, ms: Date.now() - t0, companias: propias.length, total };
  } catch (e) { return { estado: "error", texto: e.message, ms: Date.now() - t0 }; }
}

async function probarClaude(ctx, fetchImpl) {
  const t0 = Date.now();
  if (!ctx.cfg.CLAUDE_API_KEY) return { estado: "sin-configurar", texto: "Sin CLAUDE_API_KEY: Director de palabras, sin juez de IA" };
  try {
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 15_000);
    const r = await fetchImpl("https://api.anthropic.com/v1/models?limit=1", { headers: { "x-api-key": ctx.cfg.CLAUDE_API_KEY, "anthropic-version": "2023-06-01" }, signal: ctrl.signal }).finally(() => clearTimeout(timer));
    if (r.status === 401 || r.status === 403) return { estado: "error", texto: `La clave no es válida (HTTP ${r.status})`, ms: Date.now() - t0 };
    if (!r.ok) return { estado: "aviso", texto: `La API respondió HTTP ${r.status}`, ms: Date.now() - t0 };
    // El modelo configurado existe todavía (claude-sonnet-4-5 se retiró el 30 nov 2026)
    const modelo = ctx.cfg.DIRECTOR_MODELO || ctx.director?.modelo || "claude-sonnet-5-5";
    const ctrl2 = new AbortController(), timer2 = setTimeout(() => ctrl2.abort(), 15_000);
    const m = await fetchImpl(`https://api.anthropic.com/v1/models/${encodeURIComponent(modelo)}`, { headers: { "x-api-key": ctx.cfg.CLAUDE_API_KEY, "anthropic-version": "2023-06-01" }, signal: ctrl2.signal }).finally(() => clearTimeout(timer2)).catch(() => null);
    if (m && m.status === 404) return { estado: "error", texto: `Clave válida, pero el modelo ${modelo} ya no existe en la API (retirado): cambie DIRECTOR_MODELO (el Director usa ${ctx.director?.modelo || "el modelo por defecto"} mientras tanto)`, ms: Date.now() - t0 };
    return { estado: "ok", texto: `Clave válida · modelo ${modelo}`, ms: Date.now() - t0 };
  } catch (e) { return { estado: "error", texto: `Sin conexión con la API: ${e.message}`, ms: Date.now() - t0 }; }
}

async function probarCorreo(ctx) {
  const t0 = Date.now(), c = ctx.cfg;
  if (!(c.SMTP_HOST && c.SMTP_USER && c.SMTP_PASS)) return { estado: "sin-configurar", texto: "Sin SMTP: nada sale (los correos quedan en borrador)" };
  const ensayo = String(c.CORREO_PRUEBA || "").trim();
  try {
    const nodemailer = (await import("nodemailer")).default;
    const port = Number(c.SMTP_PORT || 465);
    const tr = nodemailer.createTransport({ host: c.SMTP_HOST, port, secure: port === 465, auth: { user: c.SMTP_USER, pass: c.SMTP_PASS }, connectionTimeout: 15_000 });
    await tr.verify();
    return { estado: ensayo ? "aviso" : "ok", texto: `${c.SMTP_HOST} acepta la conexión${ensayo ? ` · modo ensayo: todo va a ${ensayo}` : " · envío real"}`, ms: Date.now() - t0, ensayo: ensayo || null };
  } catch (e) { return { estado: "error", texto: `${c.SMTP_HOST}: ${e.message}`, ms: Date.now() - t0 }; }
}

function estadoPlugin(ctx) {
  const v = ctx.pluginVisto;
  if (!v) return { estado: "sin-conexion", texto: "Nunca se ha conectado a esta Oficina" };
  const hace = Date.now() - new Date(v.cuando).getTime();
  if (hace <= PLUGIN_RECIENTE_MS) return { estado: "ok", texto: `Conectado hace ${Math.max(1, Math.round(hace / 60e3))} min como ${v.quien || "plugin"} (${v.version || "?"})`, visto: v };
  return { estado: "aviso", texto: `Última conexión ${v.cuando.slice(0, 16).replace("T", " ")} como ${v.quien || "plugin"}`, visto: v };
}
