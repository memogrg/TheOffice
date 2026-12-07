// Tipo de cambio del BCCR, sin registro: el Ministerio de Hacienda lo republica en
// https://api.hacienda.go.cr/indicadores/tc → { dolar: { venta: { fecha, valor }, compra: {…} } } (el del día).
// La firma revalúa con el de VENTA del último día del mes, así que la Oficina:
//   1. captura el tipo del día cada vez que corre (programador y agente Cambiario) y lo guarda en
//      data/tipos-cambio.json, día por día; con eso, a fin de mes, el último día ya está guardado;
//   2. si un día falta, prueba el histórico (…/tc/dolar/historico?d=DD/MM/AAAA&h=DD/MM/AAAA);
//   3. si tampoco, usa el último día guardado del mismo mes y lo marca como aproximado;
//   4. CAMBIARIO_TASAS (a mano, por mes) manda sobre todo esto; sin nada, Cambiario usa Odoo y avisa.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";

export const API_POR_DEFECTO = "https://api.hacienda.go.cr/indicadores/tc";
const ARCHIVO = ["data", "tipos-cambio.json"];

export function leerGuardados(raiz) {
  const ruta = join(raiz, ...ARCHIVO);
  try { return existsSync(ruta) ? JSON.parse(readFileSync(ruta, "utf8")) : {}; } catch { return {}; }
}
function guardar(raiz, datos) {
  const ruta = join(raiz, ...ARCHIVO);
  mkdirSync(dirname(ruta), { recursive: true });
  writeFileSync(ruta, JSON.stringify(datos, null, 1));
}
const num = v => { const n = Number(typeof v === "object" && v ? v.valor : v); return Number.isFinite(n) && n > 0 ? n : null; };
// «2026-09-30» o «30/09/2026» → «2026-09-30»
const fechaISO = f => { const s = String(f || "").trim(); const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/); return m ? `${m[3]}-${m[2]}-${m[1]}` : s.slice(0, 10); };
const ddmmaaaa = f => { const [a, m, d] = f.split("-"); return `${d}/${m}/${a}`; };

async function pedirJSON(url, fetchImpl, timeoutMs = 10_000) {
  const ctrl = new AbortController(), t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetchImpl(url, { signal: ctrl.signal, headers: { Accept: "application/json" } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally { clearTimeout(t); }
}

// El tipo del día, guardado. Devuelve { fecha, venta, compra } o null (sin red, sin romper nada).
export async function capturarTipoCambio({ raiz, api = API_POR_DEFECTO, fetchImpl = fetch, log = () => {} } = {}) {
  if (!api) return null;                               // sin red (Odoo simulado, pruebas)
  try {
    const j = await pedirJSON(api, fetchImpl);
    const venta = num(j?.dolar?.venta), compra = num(j?.dolar?.compra), fecha = fechaISO(j?.dolar?.venta?.fecha);
    if (!venta || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) throw new Error("respuesta sin dolar.venta.valor/fecha");
    const datos = leerGuardados(raiz);
    if (!datos[fecha] || datos[fecha].venta !== venta) { datos[fecha] = { venta, compra }; guardar(raiz, datos); log(`Tipo de cambio ${fecha}: venta ${venta}, compra ${compra} (Hacienda/BCCR), guardado`); }
    return { fecha, venta, compra };
  } catch (e) { log(`Tipo de cambio del día: no se pudo leer (${e.message})`); return null; }
}

// El tipo de VENTA de una fecha: guardado → histórico → último guardado del mismo mes (aproximado) → null.
// Devuelve { venta, fecha, fuente, aproximado } o null.
export async function tasaVentaDe(fecha, { raiz, api = API_POR_DEFECTO, fetchImpl = fetch, log = () => {} } = {}) {
  const datos = leerGuardados(raiz);
  if (datos[fecha]?.venta) return { venta: datos[fecha].venta, fecha, fuente: "BCCR venta (Hacienda, guardado)", aproximado: false };
  if (api) try {
    const j = await pedirJSON(`${api}/dolar/historico?d=${ddmmaaaa(fecha)}&h=${ddmmaaaa(fecha)}`, fetchImpl);
    const filas = Array.isArray(j) ? j : Array.isArray(j?.dolar) ? j.dolar : Array.isArray(j?.datos) ? j.datos : [];
    const fila = filas.find(x => fechaISO(x.fecha) === fecha) || (filas.length === 1 ? filas[0] : null);
    const venta = fila ? num(fila.venta ?? fila.Venta) : null;
    if (venta) { datos[fecha] = { venta, compra: num(fila.compra ?? fila.Compra) }; guardar(raiz, datos); return { venta, fecha, fuente: "BCCR venta (Hacienda, histórico)", aproximado: false }; }
  } catch (e) { log(`Tipo de cambio histórico ${fecha}: no disponible (${e.message})`); }
  const mes = fecha.slice(0, 7);
  const previo = Object.keys(datos).filter(d => d.startsWith(mes) && d <= fecha && datos[d]?.venta).sort().pop();
  if (previo) return { venta: datos[previo].venta, fecha: previo, fuente: `BCCR venta (Hacienda, último día guardado: ${previo})`, aproximado: true };
  return null;
}

// CAMBIARIO_TASAS («2026-09=458.43;2026-10=…») → { "2026-09": 458.43, … }
export function tasasFijas(texto) {
  return Object.fromEntries(String(texto || "").split(/[;,\n]/).map(x => x.trim()).filter(Boolean)
    .map(x => { const [m, v] = x.split("="); return [String(m || "").trim(), Number(String(v || "").replace(",", "."))]; })
    .filter(([m, v]) => /^\d{4}-\d{2}$/.test(m) && v > 0));
}
