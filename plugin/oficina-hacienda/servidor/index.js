#!/usr/bin/env node
// Servidor MCP (stdio) del plugin «Oficina Hacienda»: las manos del plugin hacia la Oficina.
// Habla con /api/hacienda de TheOffice (declaraciones) y, desde v0.4, con el resto de la Oficina en
// solo lectura: estado, hallazgos de cada agente, cierre de mes, reglas de la firma y el Director.
// Sin dependencias. No guarda credenciales de Hacienda: el portal lo abre la persona en su propio
// navegador. Nunca aprueba, aplica, envía ni presenta nada.
//
//   OFICINA_URL    https://…up.railway.app/t/iasima  o  http://127.0.0.1:4180
//   OFICINA_TOKEN  SERVICIO_TOKEN de la Oficina (o vacío si corre en la misma PC sin token)
//   OFICINA_QUIEN  nombre que queda en la auditoría (p. ej. «plugin (Victor)»)
// Se leen de las variables de entorno de la cuenta y, si no están (o la app no las pasa), del archivo
// oficina-hacienda.json en la carpeta personal: { "url": "…", "token": "…", "quien": "…" }.
import { createInterface } from "node:readline";
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const VERSION = "0.5.0";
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

async function oficina(ruta, cuerpo) {
  const op = { headers: { "X-Quien": QUIEN, "X-Plugin": `oficina-hacienda/${VERSION}`, ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}) } };
  if (cuerpo !== undefined) { op.method = "POST"; op.headers["Content-Type"] = "application/json"; op.body = JSON.stringify(cuerpo); }
  let r;
  try { r = await fetch(URL_BASE + ruta, op); }
  catch (e) { throw new Error(`No se pudo llegar a la Oficina en ${URL_BASE} (${FUENTE.url}): ${e.message}`); }
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 || r.status === 403) throw new Error(`La Oficina en ${URL_BASE} no aceptó el token (${TOKEN ? `${TOKEN.length} caracteres, tomado de ${FUENTE.token}` : "no hay token configurado"}): ${j.error || `HTTP ${r.status}`}. Tiene que ser exactamente el SERVICIO_TOKEN del servicio, sin espacios ni comillas.`);
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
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
    case "estado_oficina": {
      const e = await oficina("/api/estado"); const h = await oficina("/api/hacienda");
      const conexiones = await oficina("/api/conexiones").catch(() => null);
      return { inquilino: e.inquilino || e.marca || null, periodo: h.periodo, declaraciones: h.declaraciones.length, url: URL_BASE, quien: QUIEN, configuracion: FUENTE,
        salud: e.salud || null, conexiones, programador: e.programador || null, correoEnsayo: e.correoEnsayo || null, escrituraPermitida: e.escrituraPermitida, ultimasCorridas: e.ultimas || null };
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
