#!/usr/bin/env node
// Servidor MCP (stdio) del plugin «Oficina Hacienda»: las manos del plugin hacia la Oficina.
// Habla con /api/hacienda de TheOffice (declaraciones) y, desde v0.4, con el resto de la Oficina en
// solo lectura: estado, hallazgos de cada agente, cierre de mes, reglas de la firma y el Director.
// Sin dependencias. No guarda credenciales de Hacienda: el portal lo abre la persona en su propio
// navegador. Nunca aprueba, aplica, envía ni presenta nada.
//
//   OFICINA_URL    https://…up.railway.app/t/iasima  o  http://127.0.0.1:4180
//   OFICINA_TOKEN  su token personal (ofi_…, creado en la Oficina → Hacienda → «Token para el plugin»); vacío si corre local sin usuarios
//   OFICINA_QUIEN  nombre que queda en la auditoría (p. ej. «plugin (Victor)»)
// Se leen de las variables de entorno de la cuenta y, si no están (o la app no las pasa), del archivo
// oficina-hacienda.json en la carpeta personal: { "url": "…", "token": "…", "quien": "…" }.
import { createInterface } from "node:readline";
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import tls, { connect as tlsConnect } from "node:tls";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

const VERSION = "0.6.0";
const RUTA_CONFIG = join(homedir(), "oficina-hacienda.json");
function leerConfig() {
  try { return existsSync(RUTA_CONFIG) ? JSON.parse(readFileSync(RUTA_CONFIG, "utf8")) : {}; } catch { return {}; }
}
// Un valor del entorno vale si existe y no es un marcador sin expandir («${OFICINA_URL}»).
const deEntorno = k => { const v = process.env[k]; return v && !/^\$\{/.test(v) ? v : null; };
const CFG = leerConfig();
const URL_BASE = String(deEntorno("OFICINA_URL") || CFG.url || "http://127.0.0.1:4180").replace(/\/+$/, "");
const TOKEN = deEntorno("OFICINA_TOKEN") || CFG.token || "";
const QUIEN = deEntorno("OFICINA_QUIEN") || CFG.quien || "plugin oficina-hacienda";
const FUENTE = { url: deEntorno("OFICINA_URL") ? "variable OFICINA_URL" : CFG.url ? RUTA_CONFIG : "por omisión", token: deEntorno("OFICINA_TOKEN") ? "variable OFICINA_TOKEN" : CFG.token ? RUTA_CONFIG : "ninguna" };

// --- Red: por el proxy de la app si lo hay, si no directo ---
// Cuando la app de Claude lanza el plugin dentro de su entorno de trabajo, la única salida a internet es
// un proxy (variables https_proxy / HTTPS_PROXY) que filtra por dominio. El fetch de Node NO usa esas
// variables, y sin DNS directo falla con un «fetch failed» mudo. Aquí se abre un túnel CONNECT por el
// proxy cuando está configurado (y el destino no está en no_proxy); si no, se va directo. Los errores
// dicen qué pasó: DNS, proxy (403 = dominio no permitido), certificado o tiempo de espera.
const PROXY = (() => { const v = process.env.https_proxy || process.env.HTTPS_PROXY || process.env.all_proxy || process.env.ALL_PROXY || process.env.http_proxy || process.env.HTTP_PROXY; try { return v ? new URL(v) : null; } catch { return null; } })();
const SIN_PROXY = String(process.env.no_proxy || process.env.NO_PROXY || "").split(",").map(x => x.trim()).filter(Boolean);
const usaProxy = host => PROXY && !SIN_PROXY.some(p => host === p || host.endsWith("." + p.replace(/^\./, "")) || p === "*");
const describirProxy = () => (PROXY ? `${PROXY.protocol}//${PROXY.hostname}:${PROXY.port}` : null);
// Certificados: la app de Claude no le pasa al plugin NODE_OPTIONS ni NODE_EXTRA_CA_CERTS, y en algunas
// PCs un antivirus o filtro de red interpone su propio certificado en las conexiones de la app (Node solo
// confía en su lista propia → UNABLE_TO_VERIFY_LEAF_SIGNATURE). Desde v0.5.3 el servidor confía además en
// los certificados del sistema (Windows/macOS) cuando Node lo permite (22.19+, 24.5+), sin variables.
const CA = (() => {
  const r = { sistema: 0, extra: 0, modo: "solo los de Node" };
  try {
    if (typeof tls.getCACertificates !== "function" || typeof tls.setDefaultCACertificates !== "function") { r.modo = `Node ${process.version} no permite cargar los del sistema (hace falta 22.19 o 24.5)`; return r; }
    const sistema = tls.getCACertificates("system"), extra = tls.getCACertificates("extra");
    r.sistema = sistema.length; r.extra = extra.length;
    tls.setDefaultCACertificates([...new Set([...tls.getCACertificates("bundled"), ...sistema, ...extra])]);
    r.modo = "los de Node + los del sistema";
  } catch (e) { r.modo = `no se pudieron cargar los del sistema: ${e.message}`; }
  return r;
})();
const detalleError = e => { const c = e && e.cause ? e.cause : e; return [c?.code, c?.message].filter(Boolean).join(" ") || e?.message || String(e); };

// Lee el certificado que llega (directo o por el túnel) sin validarlo: emisor, sujeto, cadena y si Node lo acepta.
async function certificadoDe(u, timeoutMs = 10_000) {
  const socket = usaProxy(u.hostname) ? await tunel(u, timeoutMs) : null;
  return new Promise((resolve, reject) => {
    const op = { ...(isIP(u.hostname) ? {} : { servername: u.hostname }), rejectUnauthorized: false, timeout: timeoutMs, ...(socket ? { socket } : { host: u.hostname, port: Number(u.port) || 443 }) };
    const s = tlsConnect(op, () => {
      const c = s.getPeerCertificate(true), nombre = x => x ? [x.O, x.CN].filter(Boolean).join(" · ") : null;
      const cadena = []; let x = c; const vistos = new Set();
      while (x && x.fingerprint && !vistos.has(x.fingerprint)) { vistos.add(x.fingerprint); cadena.push(nombre(x.subject)); x = x.issuerCertificate; }
      resolve({ sujeto: nombre(c.subject), emisor: nombre(c.issuer), cadena, vence: c.valid_to, aceptado: s.authorized, motivo: s.authorized ? null : s.authorizationError, via: socket ? "proxy" : "directo" });
      s.end();
    });
    s.on("error", reject); s.on("timeout", () => s.destroy(new Error("sin respuesta a tiempo")));
  });
}

function tunel(destino, timeoutMs = 20_000) {
  return new Promise((resolve, reject) => {
    const auth = PROXY.username ? "Basic " + Buffer.from(decodeURIComponent(PROXY.username) + ":" + decodeURIComponent(PROXY.password || "")).toString("base64") : null;
    const req = httpRequest({ host: PROXY.hostname, port: Number(PROXY.port) || 3128, method: "CONNECT", path: `${destino.hostname}:${destino.port || 443}`, headers: { Host: `${destino.hostname}:${destino.port || 443}`, ...(auth ? { "Proxy-Authorization": auth } : {}) }, timeout: timeoutMs });
    req.on("connect", (res, socket) => { if (res.statusCode !== 200) { socket.destroy(); return reject(Object.assign(new Error(`el proxy ${describirProxy()} respondió ${res.statusCode} al CONNECT: ${res.statusCode === 403 ? "el dominio no está permitido en la red de Claude (Admin settings → Capabilities → dominios permitidos)" : res.statusMessage || ""}`), { code: `PROXY_${res.statusCode}` })); } resolve(socket); });
    req.on("timeout", () => { req.destroy(new Error("el proxy no respondió a tiempo")); });
    req.on("error", e => reject(Object.assign(new Error(`no se pudo hablar con el proxy ${describirProxy()}: ${detalleError(e)}`), { code: e.code })));
    req.end();
  });
}
// Una petición HTTP(S) a la Oficina. Devuelve { status, json }.
async function pedir(url, { method = "GET", headers = {}, body = null, timeoutMs = 30_000 } = {}) {
  const u = new URL(url);
  if (!usaProxy(u.hostname)) {
    const ctrl = new AbortController(), t = setTimeout(() => ctrl.abort(), timeoutMs);
    try { const r = await fetch(url, { method, headers, body, signal: ctrl.signal }); return { status: r.status, json: await r.json().catch(() => ({})) }; }
    catch (e) { throw Object.assign(new Error(`conexión directa (sin proxy): ${detalleError(e)}`), { code: e?.cause?.code || e.code }); }
    finally { clearTimeout(t); }
  }
  const socket = await tunel(u, timeoutMs);
  return new Promise((resolve, reject) => {
    const op = { host: u.hostname, port: Number(u.port) || (u.protocol === "https:" ? 443 : 80), method, path: u.pathname + u.search, headers: { ...headers, Host: u.host }, timeout: timeoutMs };
    const hacer = u.protocol === "https:" ? httpsRequest({ ...op, createConnection: () => tlsConnect({ socket, servername: u.hostname }) }) : httpRequest({ ...op, createConnection: () => socket });
    hacer.on("response", res => { let d = ""; res.setEncoding("utf8"); res.on("data", x => d += x); res.on("end", () => { let j = {}; try { j = JSON.parse(d); } catch { /* sin JSON */ } resolve({ status: res.statusCode, json: j }); }); });
    hacer.on("timeout", () => hacer.destroy(new Error("la Oficina no respondió a tiempo por el túnel")));
    hacer.on("error", e => reject(Object.assign(new Error(`por el proxy ${describirProxy()}: ${detalleError(e)}`), { code: e.code })));
    if (body) hacer.write(body);
    hacer.end();
  });
}

// El Director puede tardar minutos cuando corre agentes (91 compañías): a esa ruta se le espera más.
async function oficina(ruta, cuerpo, { timeoutMs = ruta.startsWith("/api/director") ? 600_000 : 30_000 } = {}) {
  const op = { timeoutMs, headers: { "X-Quien": QUIEN, "X-Plugin": `oficina-hacienda/${VERSION}`, ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}) } };
  if (cuerpo !== undefined) { op.method = "POST"; op.headers["Content-Type"] = "application/json"; op.body = JSON.stringify(cuerpo); }
  let r;
  try { r = await pedir(URL_BASE + ruta, op); }
  catch (e) {
    if (/abort/i.test(e.message)) throw new Error(`La Oficina en ${URL_BASE} no respondió en ${Math.round(timeoutMs / 1000)} s (${ruta}). Si era el Director corriendo agentes, la corrida sigue en el servidor: consulte estado_oficina o hallazgos en un momento.`);
    throw new Error(`No se pudo llegar a la Oficina en ${URL_BASE} (${FUENTE.url}): ${e.message}. Use la herramienta diagnostico_conexion para ver DNS, proxy y certificado.`);
  }
  const j = r.json;
  if (r.status === 401 || r.status === 403) throw new Error(`La Oficina en ${URL_BASE} no aceptó el token (${TOKEN ? `${TOKEN.length} caracteres, tomado de ${FUENTE.token}` : "no hay token configurado"}): ${j.error || `HTTP ${r.status}`}. Use su token personal (en la Oficina, pestaña Hacienda → «Token para el plugin», empieza por ofi_), copiado completo, sin espacios ni comillas.`);
  if (r.status < 200 || r.status >= 300) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

const HERRAMIENTAS = [
  { name: "declaraciones_pendientes", description: "Declaraciones que la Oficina ya preparó y que se pueden llevar al portal: pendientes, con el juez en verde o amarillo y cifras al día. Devuelve id, compañía, nombre exacto en el portal (nombreOvi, de la ficha), fuente (odoo o resumen subido), periodo, totales y las casillas (id, etiqueta, monto). Filtra por periodo (AAAA-MM), impuesto (150 por omisión) y compania (id): con 60 pendientes la respuesta es grande, pedir por compañía cuando se trabaja una a la vez.",
    inputSchema: { type: "object", properties: { periodo: { type: "string" }, impuesto: { type: "string", enum: ["150", "270", "102"] }, compania: { type: "integer" } } } },
  { name: "declaracion", description: "Una declaración completa por id: casillas con su rastro, juez, ajustes, estado y lo que ya se cargó en el portal.",
    inputSchema: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] } },
  { name: "registrar_carga", description: "Reporta a la Oficina lo que quedó en el portal después de llenar el borrador: campos = { casillaId: valor leído del portal }, prellenado = { casillaId: valor que Hacienda traía } (opcional), capturas = nombres de archivo, borradorGuardado = true solo si el portal confirmó el guardado, notas. La Oficina compara contra el paquete y baja el semáforo si algo no calza. Nunca presenta.",
    inputSchema: { type: "object", properties: { id: { type: "integer" }, campos: { type: "object" }, prellenado: { type: "object" }, capturas: { type: "array", items: { type: "string" } }, borradorGuardado: { type: "boolean" }, notas: { type: "string" }, portal: { type: "string", description: "URL o pantalla del portal donde quedó el borrador" } }, required: ["id", "campos", "borradorGuardado"] } },
  { name: "registrar_presentacion", description: "Después de que la PERSONA tocó Presentar en el portal: registra el número de la declaración que dio TRIBU-CR y lo que mostró el portal: impuestoPeriodo (impuesto determinado o saldo a favor del periodo), saldoCuentaTributaria (el saldo a favor que queda en la Cuenta Tributaria: es el control del saldo para el mes siguiente y pasa a la ficha del cliente), retenciones (de tarjeta, prellenadas por los bancos), montoPagar, montoPagado y pagadoEn. Lo que no calce con lo esperado queda avisado en la declaración. Solo funciona si la declaración está aprobada en la Oficina.",
    inputSchema: { type: "object", properties: { id: { type: "integer" }, numero: { type: "string" }, fecha: { type: "string", description: "ISO, opcional" }, impuestoPeriodo: { type: "number" }, saldoFavorPeriodo: { type: "number" }, saldoCuentaTributaria: { type: "number" }, retenciones: { type: "number" }, montoPagar: { type: "number" }, montoPagado: { type: "number" }, pagadoEn: { type: "string" }, acuse: { type: "string", description: "nombre del archivo del acuse" }, notas: { type: "string" } }, required: ["id", "numero"] } },
  { name: "ficha_iva", description: "La ficha de IVA de un cliente (o de todos, sin compania): nombre exacto en el portal, fuente (odoo o resumen), factor de crédito fijado por el contador con su tipo (prorrata, tarifa reducida, pleno) y año, cómo clasifica sus ventas sin IVA (exentas / no sujetas con o sin derecho a crédito), particularidades, saldo a favor vigente en la Cuenta Tributaria y cuándo se confirmó; más el factor que la Oficina calculó con las ventas del año anterior y, en diciembre, el del año siguiente. Leerla antes de cargar una declaración.",
    inputSchema: { type: "object", properties: { compania: { type: "integer" } } } },
  { name: "guardar_ficha_iva", description: "Guarda o actualiza la ficha de IVA de un cliente en la Oficina (no toca Odoo ni el portal): nombre_ovi, factor (0–100, vacío = se calcula), factor_tipo, factor_anio, ventas_sin_iva ({ex: con|sin, '0sd': con|sin}), saldo_favor con saldo_confirmado_en (AAAA-MM) y saldo_fuente, particularidades, notas. Solo con datos que la persona dictó o que se leyeron del portal; las declaraciones abiertas del cliente se recalculan.",
    inputSchema: { type: "object", properties: { compania: { type: "integer" }, nombre_ovi: { type: "string" }, factor: { type: ["number", "null"] }, factor_tipo: { type: "string", enum: ["prorrata", "tarifa reducida", "pleno", "prorrata y tarifa reducida"] }, factor_anio: { type: "string" }, ventas_sin_iva: { type: "object" }, saldo_favor: { type: "number" }, saldo_confirmado_en: { type: "string" }, saldo_fuente: { type: "string" }, particularidades: { type: "object" }, notas: { type: "string" } }, required: ["compania"] } },
  { name: "diagnostico_conexion", description: "Cuando estado_oficina no llega a la Oficina: dice de dónde se tomó la configuración, si hay proxy de la app de Claude (host y puerto, sin credenciales), si el DNS resuelve el servidor, qué responde el proxy al CONNECT (403 = dominio no permitido en Admin settings → Capabilities) y qué responde la Oficina directo y por el túnel. No muestra el token.", inputSchema: { type: "object", properties: {} } },
  { name: "estado_oficina", description: "Comprueba que la Oficina responde y con qué inquilino y periodo trabaja. Trae además la salud de Odoo, las conexiones (Odoo, API de Claude, correo, plugin), el último fallo del programador y el resumen de la última corrida de cada agente.", inputSchema: { type: "object", properties: {} } },
  { name: "hallazgos", description: "Lo que encontró la última corrida de un agente de la Oficina, sin volver a correrlo: diagnostico (por qué fallan los correos del buzón), recurrentes (servicios que faltaron, montos anormales, gasto registrado dos veces), bancos (conciliaciones atrasadas), documentos (notas de crédito sin ligar, consecutivos), cierre (cuentas puente, IVA del mes), estados (balance y resultados), cambiario, diferidos, depreciacion, cartera (antigüedad, morosos), datos (contactos), extractos, hacienda (declaraciones del periodo), controles (candados, asientos tardíos, salarios, ±15 %, ventas sin costo, capitalización). Devuelve alertas, totales y las listas principales recortadas; con compania (id) filtra las listas a esa compañía.",
    inputSchema: { type: "object", properties: { agente: { type: "string", enum: ["diagnostico", "recurrentes", "bancos", "documentos", "cierre", "estados", "cambiario", "diferidos", "depreciacion", "cartera", "datos", "extractos", "hacienda", "controles"] }, compania: { type: "integer" }, maximo: { type: "integer", description: "filas por lista (20 por omisión)" } }, required: ["agente"] } },
  { name: "cierre_de_mes", description: "La lista de cierre de mes de la Oficina: por compañía, cada ítem (buzón, periodos, recurrentes, bancos, cuentas puente, IVA, estados, Hacienda, controles…) en ok / pendiente / sin datos, con el detalle de lo que falta. Sin compania: todas las compañías del mes. mes AAAA-MM; vacío = el del último cierre.",
    inputSchema: { type: "object", properties: { mes: { type: "string" }, compania: { type: "integer" } } } },
  { name: "companias", description: "Las compañías de la Oficina (id y nombre), para pasar el id a las otras herramientas.", inputSchema: { type: "object", properties: { buscar: { type: "string" } } } },
  { name: "reglas_firma", description: "Las reglas duras de la firma contable (data/reglas-firma.md de la Oficina): criterio de clasificación, cuentas fijas, controles de cierre, vidas útiles, plan de cuentas, cómo hablar del estado. Leerlas antes de opinar sobre contabilidad de la firma; son las mismas que usa el Director.", inputSchema: { type: "object", properties: {} } },
  { name: "preguntar_director", description: "Le hace una pregunta al Director de la Oficina (el modelo de lenguaje de la app, con sus herramientas sobre Odoo y las reglas de la firma) y devuelve su respuesta y los pasos que dio. Es la vía para preguntas sobre Odoo o sobre una compañía que las otras herramientas no cubren. Solo lee; si la pregunta implica cambiar algo, el Director describe el cambio y pide aprobación en la app. nueva=true empieza una conversación limpia.",
    inputSchema: { type: "object", properties: { mensaje: { type: "string" }, nueva: { type: "boolean" } }, required: ["mensaje"] } }
];

// Recorta las listas grandes de un hallazgo para que quepan en una respuesta, y filtra por compañía.
// La última corrida de cada agente, en corto: cuándo, totales y las alertas sin su detalle (para eso está
// `hallazgos`). Sin esto, estado_oficina pesaba 50 000 caracteres.
function resumirCorridas(u) {
  if (!u) return null;
  const out = {};
  for (const [agente, c] of Object.entries(u)) {
    out[agente] = c ? { id: c.id, fin: c.fin, compania: c.compania ?? null, modo: c.modo ?? null, totales: c.totales || null,
      alertas: (c.alertas || []).slice(0, 6).map(a => ({ nivel: a.nivel, texto: a.texto, detalles: Array.isArray(a.detalle) ? a.detalle.length : undefined })),
      masAlertas: Math.max(0, (c.alertas || []).length - 6) || undefined } : null;
  }
  return out;
}
function recortar(r, { compania = null, maximo = 20 } = {}) {
  const out = {};
  for (const [k, v] of Object.entries(r)) {
    if (!Array.isArray(v) || !v.some(x => x && typeof x === "object")) { out[k] = v; continue; }   // solo listas de objetos
    let lista = v;
    if (compania && lista.some(x => x && typeof x === "object" && "companiaId" in x)) lista = lista.filter(x => Number(x.companiaId) === Number(compania));
    out[k] = lista.slice(0, maximo);
    if (lista.length > maximo) out[`${k}_total`] = lista.length;
  }
  return out;
}

async function ejecutar(nombre, args = {}) {
  switch (nombre) {
    case "declaraciones_pendientes": { const q = new URLSearchParams(); if (args.periodo) q.set("periodo", args.periodo); q.set("impuesto", args.impuesto || "150"); if (args.compania) q.set("compania", String(args.compania)); return oficina(`/api/hacienda/pendientes?${q}`); }
    case "declaracion": return oficina(`/api/hacienda/${Number(args.id)}`);
    case "registrar_carga": return oficina(`/api/hacienda/${Number(args.id)}/cargada`, { campos: args.campos || {}, prellenado: args.prellenado, capturas: args.capturas || [], borradorGuardado: args.borradorGuardado === true, notas: args.notas || "", portal: args.portal || null });
    case "registrar_presentacion": { const { id, ...resto } = args; return oficina(`/api/hacienda/${Number(id)}/presentada`, { ...resto, fecha: args.fecha || null }); }
    case "ficha_iva": return args.compania ? oficina(`/api/hacienda/fichas/${Number(args.compania)}`).catch(e => ({ ficha: null, nota: e.message })) : oficina("/api/hacienda/fichas");
    case "guardar_ficha_iva": { const { compania, ...datos } = args; return oficina(`/api/hacienda/fichas/${Number(compania)}`, datos); }
    case "diagnostico_conexion": {
      const u = new URL(URL_BASE);
      const out = { version: VERSION, node: process.version, url: URL_BASE, configuracion: FUENTE, token: TOKEN ? `${TOKEN.length} caracteres` : "ninguno", proxy: describirProxy(), noProxy: SIN_PROXY, usaProxy: Boolean(usaProxy(u.hostname)), ca: { ...CA, NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS || null, SSL_CERT_FILE: process.env.SSL_CERT_FILE || null, NODE_OPTIONS: process.env.NODE_OPTIONS || null } };
      // Qué certificado recibe el plugin (sin validarlo): si el emisor no es el de la Oficina (Let's Encrypt,
      // Google Trust Services…) sino un antivirus o un filtro de red, se ve aquí de inmediato.
      if (u.protocol === "https:") out.certificado = await certificadoDe(u).catch(e => ({ error: detalleError(e) }));
      try { out.dns = (await lookup(u.hostname)).address; } catch (e) { out.dns = `falla: ${detalleError(e)}${PROXY ? " (normal dentro del entorno de Claude: el DNS lo hace el proxy)" : ""}`; }
      const probar = async (nombre, f) => { const t0 = Date.now(); try { const r = await f(); out[nombre] = { ok: true, status: r.status, ms: Date.now() - t0, respuesta: r.status === 401 ? "401: el servidor existe y pide token (bien)" : r.status === 200 ? "200" : `HTTP ${r.status}` }; } catch (e) { out[nombre] = { ok: false, ms: Date.now() - t0, error: e.message }; } };
      await probar("directo", async () => { const ctrl = new AbortController(), t = setTimeout(() => ctrl.abort(), 10_000); try { const r = await fetch(URL_BASE + "/api/estado", { signal: ctrl.signal }); return { status: r.status }; } catch (e) { throw new Error(detalleError(e)); } finally { clearTimeout(t); } });
      if (PROXY && usaProxy(u.hostname)) await probar("porProxy", async () => { const socket = await tunel(u, 10_000); return new Promise((ok, no) => { const req = httpsRequest({ host: u.hostname, port: 443, method: "GET", path: u.pathname.replace(/\/+$/, "") + "/api/estado", headers: { Host: u.host }, createConnection: () => tlsConnect({ socket, servername: u.hostname }), timeout: 10_000 }, res => { res.resume(); ok({ status: res.statusCode }); }); req.on("error", no); req.on("timeout", () => req.destroy(new Error("sin respuesta a tiempo"))); req.end(); }); });
      await probar("conToken", async () => { const r = await pedir(URL_BASE + "/api/estado", { headers: { Authorization: `Bearer ${TOKEN}`, "X-Plugin": `oficina-hacienda/${VERSION}` } }); return { status: r.status }; });
      out.lectura = !out.conToken.ok ? (/CERT|certificate|SIGNATURE/i.test(out.conToken.error || "") ? `No se llega a la Oficina: Node no confía en el certificado que recibe (emisor: ${out.certificado?.emisor || "desconocido"}). Si no es el de la Oficina, un antivirus o filtro de red lo interpone: ${CA.modo}.` : "No se llega a la Oficina: vea el error de «directo» y «porProxy». Si porProxy dice 403, el dominio de la Oficina no está permitido en la red de Claude.") : out.conToken.status === 401 || out.conToken.status === 403 ? "Se llega a la Oficina pero el token no vale: revise el SERVICIO_TOKEN en el archivo de configuración." : "Todo bien: la Oficina responde con el token.";
      return out;
    }
    case "estado_oficina": {
      const e = await oficina("/api/estado"); const h = await oficina("/api/hacienda");
      const conexiones = await oficina("/api/conexiones").catch(() => null);
      return { inquilino: e.inquilino || e.marca || null, periodo: h.periodo, declaraciones: h.declaraciones.length, url: URL_BASE, quien: QUIEN, configuracion: FUENTE,
        salud: e.salud || null, conexiones, programador: e.programador || null, correoEnsayo: e.correoEnsayo || null, escrituraPermitida: e.escrituraPermitida,
        director: e.director || null, ultimasCorridas: resumirCorridas(e.ultimas) };
    }
    case "hallazgos": return recortar(await oficina(`/api/hallazgos/${encodeURIComponent(args.agente)}`), { compania: args.compania || null, maximo: Math.max(1, Math.min(200, Number(args.maximo) || 20)) });
    case "cierre_de_mes": { const q = new URLSearchParams(); if (args.mes) q.set("mes", args.mes); if (args.compania) q.set("compania", String(args.compania)); return oficina(`/api/cierre-mes?${q}`); }
    case "companias": {
      let l = (await oficina("/api/companias")).map(c => ({ id: c.id, nombre: c.name || c.nombre }));
      if (!l.length) l = ((await oficina("/api/cierre-mes")).companias || []).map(c => ({ id: c.companiaId, nombre: c.compania }));   // sin catálogo: las del cierre de mes
      const b = String(args.buscar || "").toLowerCase();
      return l.filter(c => !b || String(c.nombre || "").toLowerCase().includes(b));
    }
    case "reglas_firma": return oficina("/api/reglas-firma");
    case "preguntar_director": { const r = await oficina("/api/director", { mensaje: String(args.mensaje || ""), nueva: args.nueva === true }); return { respuesta: r.respuesta, modo: r.modo, pasos: (r.pasos || []).map(p => p.herramienta || p), conversacion: r.conversacion, truncado: r.truncado || false }; }
    default: throw new Error(`Herramienta desconocida: ${nombre}`);
  }
}

// --- JSON-RPC por stdin/stdout, una línea por mensaje ---
const escribir = m => process.stdout.write(JSON.stringify(m) + "\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", async linea => {
  if (!linea.trim()) return;
  let msj; try { msj = JSON.parse(linea); } catch { return; }
  const { id, method, params = {} } = msj;
  if (method === "notifications/initialized" || method === "notifications/cancelled") return;
  const responder = result => escribir({ jsonrpc: "2.0", id, result });
  const fallar = (code, message) => escribir({ jsonrpc: "2.0", id, error: { code, message } });
  try {
    if (method === "initialize") return responder({ protocolVersion: params.protocolVersion || "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "oficina-hacienda", version: VERSION } });
    if (method === "ping") return responder({});
    if (method === "tools/list") return responder({ tools: HERRAMIENTAS });
    if (method === "tools/call") {
      try { const r = await ejecutar(params.name, params.arguments || {}); return responder({ content: [{ type: "text", text: JSON.stringify(r, null, 2) }] }); }
      catch (e) { return responder({ content: [{ type: "text", text: `Error: ${e.message}` }], isError: true }); }
    }
    if (id !== undefined) fallar(-32601, `Método no soportado: ${method}`);
  } catch (e) { if (id !== undefined) fallar(-32603, e.message); }
});
