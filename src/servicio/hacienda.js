// Declaraciones de Hacienda: el ciclo de vida de cada una y lo que el plugin y las personas hacen con ella.
//
//   preparada → revisada (juez de IA, opcional) → cargada (el plugin la dejó como borrador en el
//   portal y releyó cada casilla) → aprobada (una persona, con su nombre) → presentada (número que
//   dio el portal; el clic de presentar lo da la persona). rechazada vuelve a preparada en la corrida
//   siguiente. Nada aquí escribe en Odoo ni entra al portal.
//
// El juez tiene dos capas: las reglas (src/lib/hacienda.js, siempre) y un modelo de lenguaje que lee
// el paquete y dice en palabras qué le parece raro. El modelo no cambia cifras: solo puede dejar el
// semáforo igual o ponerlo peor.
import { paquete150, paquete102, juezDeReglas, comparar, semaforoDe, FORMULARIOS, r2, fichaParaPaquete, TARIFAS, tipoDeFactor, tarifaAplicada, distribucionDeVentas } from "../lib/hacienda.js";
import { leerCSV, leerMonto } from "../lib/diferidos.js";

const API = "https://api.anthropic.com/v1/messages";
const PEOR = { verde: 0, amarillo: 1, rojo: 2 };
const peor = (a, b) => (PEOR[b] > PEOR[a] ? b : a);
const colones = x => Math.round(Number(x) || 0).toLocaleString("es-CR");
const esc = s => String(s ?? "").replace(/[<>&"]/g, c => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c]));

// Vuelve a armar el paquete con los ajustes guardados (sin Odoo) y lo vuelve a juzgar por reglas.
export function recalcular({ db, id }) {
  const d = db.declaracion(id);
  if (!d) return { error: "No existe esa declaración." };
  const aj = d.ajustes || {}, p = d.paquete;
  let nuevo;
  if (d.impuesto === "150") {
    const ficha = fichaParaPaquete(db.fichaIva ? db.fichaIva(d.compania_id) : null);   // la ficha pudo cambiar desde la corrida
    nuevo = paquete150({ compania: d.compania, companiaId: d.compania_id, periodo: d.periodo, agregados: p.fuentes || [], extra: { ...p.extra, ficha, proporcion: aj.proporcion ?? null, saldoAFavorAnterior: aj.saldoAnterior ?? p.extra?.saldoAFavorAnterior ?? 0, fuenteSaldoAnterior: aj.saldoAnterior != null ? "indicado a mano" : p.extra?.fuenteSaldoAnterior } });
  }
  else if (d.impuesto === "102") nuevo = paquete102({ compania: d.compania, companiaId: d.compania_id, periodo: d.periodo, saldos: p.fuentes || [], extra: { ...p.extra, tarifa: aj.tarifa ?? p.extra?.tarifa ?? 30, pagosParciales: aj.pagosParciales ?? p.extra?.pagosParciales ?? 0, retenciones: aj.retenciones ?? p.extra?.retenciones ?? 0 } });
  else return { ok: true, sinCambio: true };
  nuevo.fuentes = p.fuentes;
  const juez = juezDeReglas(nuevo);
  db.reemplazarPaqueteDeclaracion(id, nuevo, juez);
  return { ok: true, paquete: nuevo, juez };
}

export function ajustar({ db, id, ajustes, quien }) {
  const permitidos = ["proporcion", "saldoAnterior", "tarifa", "pagosParciales", "retenciones"];
  const limpio = {};
  for (const k of permitidos) if (k in (ajustes || {})) {
    const v = ajustes[k];
    if (v == null || v === "") { limpio[k] = null; continue; }
    const n = Number(String(v).replace(",", "."));
    if (!Number.isFinite(n) || n < 0) return { error: `${k}: tiene que ser un número.` };
    if ((k === "proporcion" || k === "tarifa") && n > 100) return { error: `${k}: es un porcentaje.` };
    limpio[k] = n;
  }
  if (!db.ajustarDeclaracion(id, limpio, quien)) return { error: "La declaración ya no se puede ajustar (está cargada, aprobada o presentada)." };
  return recalcular({ db, id });
}

// --- El juez de IA. Lee el paquete y las observaciones de las reglas; responde JSON. ---
const SISTEMA_JUEZ = `Sos el revisor de declaraciones de impuestos de un despacho contable en Costa Rica. Te dan el paquete de una declaración de TRIBU-CR (IVA formulario 150, renta 102 o informativa 270) armado desde la contabilidad en Odoo, con sus casillas, el rastro de cada cifra y lo que ya observó el juez de reglas.
Tu trabajo es SOLO revisar y marcar. No podés cambiar ninguna cifra ni proponer otra. Buscá: incoherencias entre casillas, proporciones raras entre ventas y compras, una tarifa con base pero sin impuesto (o al revés), meses con cambios bruscos, señales de documentos faltantes, y cualquier cosa que un contador querría ver antes de presentar.
Respondé ÚNICAMENTE un JSON con esta forma, sin texto alrededor:
{"semaforo":"verde|amarillo|rojo","resumen":"una o dos frases","observaciones":[{"nivel":"critico|alto|info","texto":"..."}]}
Reglas: "rojo" solo si creés que NO debe presentarse así; "amarillo" si alguien tiene que mirar algo antes; "verde" si no ves nada. No repitas lo que ya dijo el juez de reglas; agregá lo que falte. Escribí en español de Costa Rica, con cifras en colones.`;

export async function juezIA({ db, cfg, id, quien, fetchImpl = globalThis.fetch }) {
  if (!cfg.CLAUDE_API_KEY) return { error: "Sin CLAUDE_API_KEY: el juez de IA no está disponible; queda el de reglas." };
  const d = db.declaracion(id);
  if (!d) return { error: "No existe esa declaración." };
  const reglas = juezDeReglas(d.paquete);
  const entrada = { impuesto: d.impuesto, formulario: d.paquete.formulario, compania: d.compania, periodo: d.periodo,
    casillas: d.paquete.casillas.map(c => ({ id: c.id, etiqueta: c.etiqueta, monto: c.monto, ...(c.tasa ? { tasa: c.tasa } : {}), documentos: (c.rastro || []).reduce((t, r) => t + (r.documentos || 0), 0) || undefined })),
    totales: d.paquete.totales, contexto: { mesAnterior: d.paquete.extra?.anterior || null, borradores: d.paquete.extra?.borradores || 0, proporcionCalculada: d.paquete.extra?.proporcionCalculada, filas: d.paquete.filas?.slice(0, 30) },
    juezDeReglas: reglas.observaciones };
  const modelo = cfg.HACIENDA_JUEZ_MODELO || cfg.DIRECTOR_MODELO || "claude-sonnet-4-5";
  const res = await fetchImpl(API, { method: "POST", headers: { "Content-Type": "application/json", "x-api-key": cfg.CLAUDE_API_KEY, "anthropic-version": "2023-06-01", ...(cfg.CLAUDE_WORKSPACE_ID ? { "anthropic-workspace-id": cfg.CLAUDE_WORKSPACE_ID } : {}) },
    body: JSON.stringify({ model: modelo, max_tokens: 1500, system: SISTEMA_JUEZ, messages: [{ role: "user", content: JSON.stringify(entrada) }] }) });
  const j = await res.json();
  if (!res.ok) return { error: `API de Claude: ${j.error?.message || res.status}` };
  const texto = (j.content || []).filter(c => c.type === "text").map(c => c.text).join("");
  let ia;
  try { ia = JSON.parse(texto.replace(/^[\s\S]*?(\{[\s\S]*\})[\s\S]*$/, "$1")); } catch { return { error: "El juez de IA no respondió en el formato esperado.", texto: texto.slice(0, 500) }; }
  const semIA = ["verde", "amarillo", "rojo"].includes(ia.semaforo) ? ia.semaforo : "amarillo";
  const observaciones = [...reglas.observaciones, ...(Array.isArray(ia.observaciones) ? ia.observaciones : []).filter(o => o && o.texto).map(o => ({ regla: "ia", nivel: ["critico", "alto", "info"].includes(o.nivel) ? o.nivel : "info", texto: String(o.texto).slice(0, 400) }))];
  const juez = { semaforo: peor(reglas.semaforo, semIA), observaciones, ia: { modelo, fecha: new Date().toISOString(), resumen: String(ia.resumen || "").slice(0, 500), semaforo: semIA } };
  db.juzgarDeclaracion(id, juez, quien);
  return { ok: true, juez };
}

// --- La ficha de IVA de cada cliente (lo que no sale de Odoo y vale todo el año) ---
const TIPOS_FACTOR = ["prorrata", "tarifa reducida", "pleno", "prorrata y tarifa reducida"];
export function guardarFicha({ db, companiaId, datos, quien, companias = [] }) {
  const cia = Number(companiaId);
  const d = datos || {};
  const limpio = {};
  const conocida = companias.find(c => c.id === cia), prev = db.fichaIva(cia);
  limpio.compania = String(d.compania || prev?.compania || conocida?.name || conocida?.nombre || "").trim();
  if (!limpio.compania) return { error: "Falta el nombre de la compañía." };
  if ("nombre_ovi" in d) limpio.nombre_ovi = String(d.nombre_ovi || "").trim() || null;
  if ("fuente" in d) { if (!["odoo", "resumen"].includes(d.fuente)) return { error: "fuente: odoo o resumen." }; limpio.fuente = d.fuente; }
  if ("factor" in d) {
    if (d.factor == null || d.factor === "") limpio.factor = null;
    else { const n = Number(String(d.factor).replace(",", ".")); if (!Number.isFinite(n) || n < 0 || n > 100) return { error: "factor: porcentaje entre 0 y 100 (vacío = se calcula como el portal)." }; limpio.factor = n; }
  }
  if ("factor_tipo" in d) { if (d.factor_tipo && !TIPOS_FACTOR.includes(d.factor_tipo)) return { error: `factor_tipo: ${TIPOS_FACTOR.join(", ")}.` }; limpio.factor_tipo = d.factor_tipo || null; }
  if ("factor_anio" in d) { if (d.factor_anio && !/^\d{4}$/.test(String(d.factor_anio))) return { error: "factor_anio: AAAA." }; limpio.factor_anio = d.factor_anio ? String(d.factor_anio) : null; }
  if ("ventas_sin_iva" in d) {
    const v = d.ventas_sin_iva && typeof d.ventas_sin_iva === "object" ? d.ventas_sin_iva : {};
    for (const [k, val] of Object.entries(v)) { if (!["ex", "0sd", "0cd"].includes(k)) return { error: `ventas_sin_iva: clases ex, 0sd, 0cd.` }; if (val && !["con", "sin"].includes(val)) return { error: "ventas_sin_iva: con o sin (derecho a crédito)." }; }
    limpio.ventas_sin_iva = Object.fromEntries(Object.entries(v).filter(([, val]) => val));
  }
  if ("particularidades" in d) limpio.particularidades = d.particularidades && typeof d.particularidades === "object" ? d.particularidades : {};
  if ("saldo_favor" in d) { const n = Number(String(d.saldo_favor ?? 0).replace(/\./g, "").replace(",", ".")); if (!Number.isFinite(n) || n < 0) return { error: "saldo_favor: colones, cero o más." }; limpio.saldo_favor = n; if (!("saldo_confirmado_en" in d)) limpio.saldo_confirmado_en = prev?.saldo_confirmado_en || null; }
  if ("saldo_confirmado_en" in d) { if (d.saldo_confirmado_en && !/^\d{4}-\d{2}$/.test(String(d.saldo_confirmado_en))) return { error: "saldo_confirmado_en: periodo AAAA-MM." }; limpio.saldo_confirmado_en = d.saldo_confirmado_en || null; }
  if ("saldo_fuente" in d) limpio.saldo_fuente = String(d.saldo_fuente || "").slice(0, 200) || null;
  if ("notas" in d) limpio.notas = String(d.notas || "").slice(0, 2000) || null;
  const f = db.guardarFichaIva(cia, limpio, quien);
  // las declaraciones abiertas de ese cliente se recalculan con la ficha nueva
  const recalculadas = [];
  for (const dec of db.declaraciones({ companiaId: cia, impuesto: "150" }).filter(x => ["preparada", "revisada", "rechazada"].includes(x.estado))) { recalcular({ db, id: dec.id }); recalculadas.push(dec.id); }
  return { ok: true, ficha: f, recalculadas: recalculadas.length };
}
// El factor del año siguiente que la Oficina calculó en diciembre (viene en el paquete) y lo que dice la ficha.
export function fichasConFactor({ db, companias = [] }) {
  const fichas = new Map(db.fichasIva().map(f => [f.compania_id, f]));
  const ultimas = new Map();
  for (const d of db.declaraciones({ impuesto: "150" })) if (!ultimas.has(d.compania_id)) ultimas.set(d.compania_id, d);   // vienen por periodo DESC
  const ids = new Set([...fichas.keys(), ...ultimas.keys(), ...companias.map(c => c.id)]);
  return [...ids].map(id => {
    const f = fichas.get(id) || null, d = ultimas.get(id) || null, p = d?.paquete;
    return { companiaId: id, compania: f?.compania || d?.compania || companias.find(c => c.id === id)?.name || String(id), ficha: f, ultimaDeclaracion: d ? { periodo: d.periodo, estado: d.estado, semaforo: d.juez?.semaforo || null } : null,
      calculado: p ? { factor: p.totales.proporcion, tipo: p.totales.tipoFactor, fuente: p.extra?.fuenteDistribucion || null, periodo: d.periodo } : null,
      factorSiguiente: p?.extra?.factorSiguiente || null, saldoEsperado: p ? p.totales.favor : null };
  }).sort((a, b) => a.compania.localeCompare(b.compania));
}

// --- Carril alterno: un resumen por cliente (CSV) para los que no salen de Odoo ---
// Columnas (una fila por compañía y periodo): compania, periodo, y las casillas por tarifa:
//   ventas_13, ventas_4, ventas_2, ventas_1, ventas_05, ventas_0cd (con derecho), ventas_exentas, ventas_0sd (sin derecho), ventas_exoneradas,
//   compras_13, compras_4, compras_2, compras_1, compras_05, compras_exentas, compras_exoneradas; opcional iva_13… si el reporte trae el IVA (si no, base × tasa).
// El paquete que sale es el mismo que arma el agente desde Odoo: pasa por el juez, el plugin y la aprobación igual.
const COL = { ventas: { "13": ["ventas_13", "v13"], "4": ["ventas_4", "v4"], "2": ["ventas_2", "v2"], "1": ["ventas_1", "v1"], "05": ["ventas_05", "ventas_0_5", "v05"], "0cd": ["ventas_0cd", "ventas_0_con_derecho", "exportaciones", "v0cd"], "ex": ["ventas_exentas", "exentas", "vex"], "0sd": ["ventas_0sd", "ventas_no_sujetas", "no_sujetas", "v0sd"] },
  compras: { "13": ["compras_13", "c13"], "4": ["compras_4", "c4"], "2": ["compras_2", "c2"], "1": ["compras_1", "c1"], "05": ["compras_05", "compras_0_5", "c05"], "ex": ["compras_exentas", "compras_sin_iva", "cex"], "0cd": ["compras_0cd", "c0cd"] } };
const col = (fila, nombres) => { for (const n of nombres) if (fila[n] != null && String(fila[n]).trim() !== "") return leerMonto(fila[n]); return null; };
export function importarResumen({ db, texto, periodo = null, quien, companias = [], probar = false }) {
  const filas = leerCSV(texto);
  if (!filas.length) return { error: "El archivo no tiene filas (¿tiene la fila de encabezados?)." };
  const ok = [], errores = [];
  for (const f of filas) {
    const nombre = String(f.compania || f.compañia || f.cliente || f.empresa || "").trim();
    const per = String(f.periodo || periodo || "").trim();
    const e = [];
    if (!nombre) e.push("Falta la compañía.");
    if (!/^\d{4}-\d{2}$/.test(per)) e.push("Periodo: AAAA-MM (en la columna periodo o al importar).");
    const agregados = [];
    for (const [uso, mapa] of [["sale", COL.ventas], ["purchase", COL.compras]]) for (const [tarifa, nombres] of Object.entries(mapa)) {
      const base = col(f, nombres); if (base == null) continue;
      const t = Object.values(TARIFAS).find(x => x.id === tarifa);
      const ivaCol = col(f, nombres.map(n => n.replace(/^(ventas|compras)_/, "iva_$1_")));
      agregados.push({ impuestoId: null, nombre: `${uso === "sale" ? "ventas" : "compras"} ${t.etiqueta} (resumen subido)`, tarifa, tasa: t.tasa, derecho: t.derecho, noAcreditable: false, uso, base: r2(base), impuesto: r2(ivaCol != null ? ivaCol : base * t.tasa / 100), documentos: 0, exoBase: 0, exoImpuesto: 0, documentosExonerados: 0 });
    }
    const exoV = col(f, ["ventas_exoneradas", "vexo"]), exoC = col(f, ["compras_exoneradas", "cexo"]);
    if (exoV) agregados.push({ impuestoId: null, nombre: "ventas a clientes exonerados (resumen subido)", tarifa: "13", tasa: 13, derecho: true, noAcreditable: false, uso: "sale", base: r2(exoV), impuesto: 0, documentos: 0, exoBase: r2(exoV), exoImpuesto: r2(exoV * 0.13), documentosExonerados: 0 });
    if (exoC) agregados.push({ impuestoId: null, nombre: "compras con exoneración propia (resumen subido)", tarifa: "13", tasa: 13, derecho: true, noAcreditable: false, uso: "purchase", base: r2(exoC), impuesto: 0, documentos: 0, exoBase: r2(exoC), exoImpuesto: 0, documentosExonerados: 0 });
    if (!agregados.length) e.push("Sin cifras: hace falta al menos una columna de ventas o compras por tarifa.");
    if (e.length) { errores.push({ fila: f._fila, errores: e }); continue; }
    const norm = x => String(x).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
    const conocida = companias.find(c => norm(c.name || c.nombre) === norm(nombre)) || companias.filter(c => norm(c.name || c.nombre).includes(norm(nombre)));
    let companiaId, compania, fuente;
    if (conocida && !Array.isArray(conocida)) { companiaId = conocida.id; compania = conocida.name || conocida.nombre; fuente = "odoo"; }
    else if (Array.isArray(conocida) && conocida.length === 1) { companiaId = conocida[0].id; compania = conocida[0].name || conocida[0].nombre; fuente = "odoo"; }
    else if (Array.isArray(conocida) && conocida.length > 1) { errores.push({ fila: f._fila, errores: [`«${nombre}» calza con ${conocida.length} compañías de Odoo: escriba el nombre completo.`] }); continue; }
    else { companiaId = probar ? null : db.clienteExterno(nombre, quien); compania = nombre; fuente = "resumen"; }
    ok.push({ fila: f._fila, companiaId, compania, periodo: per, agregados, fuente, enOdoo: fuente === "odoo" });
  }
  const creadas = [];
  if (!probar) {
    const paquetes = ok.map(x => {
      const ficha = fichaParaPaquete(db.fichaIva(x.companiaId));
      const previa = db.declaracionAnterior(x.companiaId, "150", x.periodo);
      const saldoFicha = ficha && ficha.saldoConfirmadoEn && (!previa || ficha.saldoConfirmadoEn >= previa.periodo) ? ficha.saldoFavor : null;
      const p = paquete150({ compania: x.compania, companiaId: x.companiaId, periodo: x.periodo, agregados: x.agregados, extra: { fuente: "resumen", subidoPor: quien, fila: x.fila, ficha, saldoAFavorAnterior: saldoFicha ?? previa?.favor ?? 0, fuenteSaldoAnterior: saldoFicha != null ? "ficha del cliente" : previa ? `declaración ${previa.periodo} en la Oficina` : null } });
      p.fuentes = x.agregados; p.juez = juezDeReglas(p); return p;
    });
    // se guardan como si viniera del agente, pero con fuente «resumen»: la corrida de Odoo no las pisa
    const previas = new Map(paquetes.map(p => [p.companiaId + "|" + p.periodo, db.declaraciones({ companiaId: p.companiaId, periodo: p.periodo, impuesto: "150" })[0] || null]));
    for (const p of paquetes) {
      const prev = previas.get(p.companiaId + "|" + p.periodo);
      if (prev && !["preparada", "revisada", "rechazada"].includes(prev.estado)) { errores.push({ fila: p.extra.fila, errores: [`${p.compania} ${p.periodo} ya está ${prev.estado}: no se reemplaza.`] }); continue; }
      if (prev) { db.reemplazarPaqueteDeclaracion(prev.id, { ...p, juez: undefined }, p.juez); creadas.push(prev.id); }
      else { db.sincronizarDeclaraciones(null, [p]); creadas.push(db.declaraciones({ companiaId: p.companiaId, periodo: p.periodo, impuesto: "150" })[0].id); }
      if (p.extra.ficha?.fuente !== "resumen" && !db.fichaIva(p.companiaId)) db.guardarFichaIva(p.companiaId, { compania: p.compania, fuente: "resumen" }, quien);
    }
    db.auditar(quien, "importar", "declaracion", null, { filas: filas.length, creadas: creadas.length });
  }
  return { filas: filas.length, validas: ok.length, creadas: creadas.length, errores, vista: ok.slice(0, 100).map(x => ({ fila: x.fila, compania: x.compania, periodo: x.periodo, enOdoo: x.enOdoo, ventas: r2(x.agregados.filter(a => a.uso === "sale").reduce((t, a) => t + a.base, 0)), compras: r2(x.agregados.filter(a => a.uso === "purchase").reduce((t, a) => t + a.base, 0)) })) };
}

// --- Lo que el plugin reporta después de dejar el borrador en el portal ---
export function registrarCarga({ db, id, cuerpo, quien }) {
  const d = db.declaracion(id);
  if (!d) return { error: "No existe esa declaración.", codigo: 404 };
  if (!["preparada", "revisada", "cargada"].includes(d.estado)) return { error: `La declaración está ${d.estado}.`, codigo: 409 };
  if (d.desactualizada) return { error: "Las cifras cambiaron después de la última corrida: actualice la declaración antes de cargarla.", codigo: 409 };
  const campos = cuerpo.campos && typeof cuerpo.campos === "object" ? cuerpo.campos : {};
  const prellenado = cuerpo.prellenado && typeof cuerpo.prellenado === "object" ? cuerpo.prellenado : null;
  const toleranciaCredito = Number(cuerpo.toleranciaCredito) || 5;
  const diferencias = comparar(d.paquete, campos, { toleranciaCredito });
  const difPrellenado = prellenado ? comparar(d.paquete, prellenado, { toleranciaCredito }) : null;
  const faltan = d.paquete.casillas.filter(c => c.resultado || c.total).filter(c => !(c.id in campos)).map(c => c.id);
  const carga = { fecha: new Date().toISOString(), quien, campos, prellenado, diferencias, difPrellenado, faltan, capturas: Array.isArray(cuerpo.capturas) ? cuerpo.capturas.slice(0, 20) : [],
    borradorGuardado: cuerpo.borradorGuardado === true, notas: String(cuerpo.notas || "").slice(0, 1000), portal: cuerpo.portal || null };
  db.cargarDeclaracion(id, carga, quien);
  // la carga también es una revisión: lo que no calza baja el semáforo
  const j = d.juez || juezDeReglas(d.paquete);
  const obs = (j.observaciones || []).filter(o => o.regla !== "carga");
  if (diferencias.length) obs.push({ regla: "carga", nivel: "critico", texto: `${diferencias.length} casillas quedaron distintas en el portal: ${diferencias.slice(0, 3).map(x => `${x.etiqueta} (₡${colones(x.portal)} vs ₡${colones(x.paquete)})`).join("; ")}.` });
  if (!carga.borradorGuardado) obs.push({ regla: "carga", nivel: "alto", texto: "El plugin no confirmó que el borrador quedó guardado en el portal." });
  if (difPrellenado && difPrellenado.length) obs.push({ regla: "carga", nivel: "alto", texto: `${difPrellenado.length} casillas difieren del prellenado de Hacienda: ${difPrellenado.slice(0, 3).map(x => `${x.etiqueta} (Hacienda ₡${colones(x.portal)}, Odoo ₡${colones(x.paquete)})`).join("; ")}. Puede haber facturas que Hacienda tiene y Odoo no, o al revés.` });
  const nuevo = { ...j, observaciones: obs, semaforo: peor(semaforoDe(obs), j.ia ? j.ia.semaforo : "verde") };
  db.juzgarDeclaracion(id, nuevo, quien);
  return { ok: true, estado: "cargada", diferencias, difPrellenado, faltan, semaforo: nuevo.semaforo };
}

// --- Después de presentar: el número del acuse y lo que mostró el portal (saldo de la Cuenta Tributaria, retenciones, pago) ---
// El saldo a favor es un CONTROL, no una casilla: lo que diga la Cuenta Tributaria se anota en la ficha
// (libro de saldos) y se compara con lo que la Oficina esperaba; si no coincide, la declaración lo dice.
export function registrarPresentacion({ db, id, cuerpo, quien }) {
  const numero = String(cuerpo.numero || "").trim();
  if (!numero) return { error: "Falta el número de la declaración que dio el portal.", codigo: 400 };
  if (!db.presentarDeclaracion(id, { numero: numero.slice(0, 60), fecha: cuerpo.fecha || null }, quien)) return { error: "Solo se registra como presentada una declaración aprobada.", codigo: 409 };
  const d = db.declaracion(id);
  const num = k => (cuerpo[k] == null || cuerpo[k] === "" ? null : Number(String(cuerpo[k]).replace(/\./g, "").replace(",", ".")));
  const detalle = { numero, fecha: cuerpo.fecha || new Date().toISOString(), quien, impuestoPeriodo: num("impuestoPeriodo"), saldoFavorPeriodo: num("saldoFavorPeriodo"), saldoCuentaTributaria: num("saldoCuentaTributaria"), retenciones: num("retenciones"), montoPagar: num("montoPagar"), montoPagado: num("montoPagado"), pagadoEn: cuerpo.pagadoEn || null, acuse: cuerpo.acuse || null, notas: String(cuerpo.notas || "").slice(0, 1000) };
  const avisos = [];
  const esperado = d.paquete.totales;
  if (detalle.impuestoPeriodo != null && Math.abs(detalle.impuestoPeriodo - esperado.determinado) > 5) avisos.push(`El impuesto determinado del portal (₡${colones(detalle.impuestoPeriodo)}) no es el esperado (₡${colones(esperado.determinado)}).`);
  if (detalle.saldoCuentaTributaria != null && Math.abs(detalle.saldoCuentaTributaria - esperado.favor) > 5) avisos.push(`El saldo a favor que muestra la Cuenta Tributaria (₡${colones(detalle.saldoCuentaTributaria)}) no es el del libro de saldos de la Oficina (₡${colones(esperado.favor)}): revisar saldos migrados, retenciones o pagos parciales.`);
  if (detalle.retenciones) avisos.push(`Retenciones de tarjeta aplicadas por el portal: ₡${colones(detalle.retenciones)} (no están en Odoo; el pago final baja en ese monto).`);
  detalle.avisos = avisos;
  db.registrarPresentacionDetalle(id, detalle, quien);
  if (avisos.length) { const j = d.juez || juezDeReglas(d.paquete); db.juzgarDeclaracion(id, { ...j, observaciones: [...(j.observaciones || []).filter(o => o.regla !== "presentacion"), ...avisos.map(t => ({ regla: "presentacion", nivel: "alto", texto: t }))] }, quien); }
  return { ok: true, avisos, saldoRegistrado: detalle.saldoCuentaTributaria, siguiente: detalle.saldoCuentaTributaria == null ? "Anote también el saldo a favor que muestre la Cuenta Tributaria: es el control del saldo para el mes siguiente." : "El saldo quedó en la ficha del cliente para el periodo siguiente." };
}

// --- Notificación: un correo (borrador en Correos) con el resumen del periodo ---
export function notificar({ db, periodo, para, quien }) {
  const lista = db.declaraciones({ periodo, impuesto: "150" }).filter(d => d.periodo === periodo);
  if (!lista.length) return { error: `No hay declaraciones de IVA de ${periodo}.` };
  const fila = d => `<tr><td>${esc(d.compania)}</td><td style="text-align:right">${d.paquete.totales.pagar ? "₡" + colones(d.paquete.totales.pagar) : "—"}</td><td style="text-align:right">${d.paquete.totales.favor ? "₡" + colones(d.paquete.totales.favor) : "—"}</td><td>${esc(d.juez?.semaforo || "")}</td><td>${esc(d.estado)}${d.carga && d.carga.diferencias.length ? " · " + d.carga.diferencias.length + " dif." : ""}</td></tr>`;
  const total = r2(lista.reduce((t, d) => t + (d.paquete.totales.pagar || 0), 0));
  const observadas = lista.filter(d => d.juez && d.juez.semaforo !== "verde");
  const html = `<div style="font-family:sans-serif;font-size:14px;color:#222"><p>Las declaraciones de IVA de <b>${esc(periodo)}</b> están preparadas en la Oficina: ${lista.length} compañías, <b>₡${colones(total)}</b> a pagar en total.</p>
<table style="border-collapse:collapse;font-size:13px" border="1" cellpadding="5"><tr><th>Compañía</th><th>A pagar</th><th>A favor</th><th>Semáforo</th><th>Estado</th></tr>${lista.map(fila).join("")}</table>
${observadas.length ? `<p><b>Con observaciones (${observadas.length}):</b></p><ul>${observadas.map(d => `<li><b>${esc(d.compania)}</b>: ${(d.juez.observaciones || []).slice(0, 3).map(o => esc(o.texto)).join(" · ")}</li>`).join("")}</ul>` : "<p>Sin observaciones del juez.</p>"}
<p>Para aprobar entre a la Oficina → pestaña <b>Hacienda</b>. Presentar en TRIBU-CR sigue siendo un clic suyo por compañía.</p></div>`;
  const [id] = db.registrarCorreos(null, [{ frente: `hacienda:${periodo}`, para, asunto: `IVA ${periodo}: ${lista.length} declaraciones listas para revisar (₡${colones(total)})`, html, casos: lista.length, companias: lista.map(d => d.compania) }]);
  db.marcarNotificadas(lista.map(d => d.id));
  db.auditar(quien, "notificar", "declaracion", null, { periodo, para, declaraciones: lista.length });
  return { ok: true, correoId: id, declaraciones: lista.length, total };
}

// Resumen para la app, el Director y el plugin.
export function resumen(d) {
  return { id: d.id, impuesto: d.impuesto, formulario: FORMULARIOS[d.impuesto]?.nombre || d.impuesto, compania: d.compania, companiaId: d.compania_id, periodo: d.periodo, estado: d.estado,
    semaforo: d.juez?.semaforo || null, observaciones: (d.juez?.observaciones || []).length, ia: Boolean(d.juez?.ia), totales: d.paquete.totales, porValidar: Boolean(d.paquete.porValidar),
    desactualizada: Boolean(d.desactualizada), carga: d.carga ? { fecha: d.carga.fecha, diferencias: d.carga.diferencias.length, difPrellenado: d.carga.difPrellenado ? d.carga.difPrellenado.length : null, borradorGuardado: d.carga.borradorGuardado } : null,
    decidio: d.decidio, nota: d.nota, numero: d.numero_presentacion, presentadaEn: d.presentada_en, notificadaEn: d.notificada_en, actualizadaEn: d.actualizado_en || d.creado_en, decididoEn: d.decidido_en, creadoEn: d.creado_en,
    fuente: d.paquete.extra?.fuente || "odoo", nombreOvi: d.paquete.extra?.ficha?.nombreOvi || null, factor: d.paquete.totales.proporcion ?? null, tipoFactor: d.paquete.totales.tipoFactor || null, presentacion: d.presentacion || null };
}

// El flujo de un periodo, paso por paso y con quién lo hace: lo que la pestaña Hacienda muestra arriba
// para que se vea qué corre el agente, qué el juez, qué el plugin y qué queda en manos de una persona.
export function flujo(lista, { juezIA = false, plugin = null, ultimaCorrida = null } = {}) {
  const d150 = lista.filter(d => d.impuesto === "150");
  const n = f => d150.filter(f).length;
  const sem = s => n(d => d.juez?.semaforo === s);
  const conIA = n(d => d.juez?.ia), cargadas = n(d => d.carga), conDif = n(d => d.carga && d.carga.diferencias.length), aprobadas = n(d => ["aprobada", "presentada"].includes(d.estado)), presentadas = n(d => d.estado === "presentada"), rechazadas = n(d => d.estado === "rechazada"), notificadas = n(d => d.notificada_en);
  const pluginOk = plugin && plugin.cuando && Date.now() - new Date(plugin.cuando).getTime() < 15 * 60e3;
  const paso = (id, titulo, quien, estado, detalle) => ({ id, titulo, quien, estado, detalle });
  return [
    paso("preparar", "Preparar los paquetes desde Odoo", "agente Hacienda (automático, con los agentes del mes)", d150.length ? "hecho" : "pendiente", d150.length ? `${d150.length} declaraciones de IVA${ultimaCorrida ? ` · última corrida ${String(ultimaCorrida).slice(0, 16).replace("T", " ")}` : ""}` : "Pulse «Preparar ahora» o corra los agentes del mes"),
    paso("juez", "Juez de reglas", "automático, en cada corrida", d150.length ? "hecho" : "pendiente", d150.length ? `${sem("verde")} en verde, ${sem("amarillo")} en amarillo, ${sem("rojo")} en rojo (el rojo frena)` : "—"),
    paso("ia", "Juez de IA", juezIA ? "automático al pedirlo por declaración (botón «Juez de IA»)" : "no disponible: falta CLAUDE_API_KEY", !juezIA ? "no-disponible" : conIA ? (conIA === d150.length ? "hecho" : "parcial") : "pendiente", juezIA ? `${conIA} de ${d150.length} con lectura de IA` : "—"),
    paso("revisar", "Revisión de cifras y ajustes (proporción, saldo anterior)", "contador, en la Oficina", n(d => d.ajustes && Object.keys(d.ajustes).length) ? "parcial" : "pendiente", `${n(d => d.ajustes && Object.keys(d.ajustes).length)} con ajustes guardados`),
    paso("cargar", "Dejar el borrador en TRIBU-CR y releer cada casilla", "plugin «Oficina Hacienda», desde la computadora de quien declara", cargadas ? (cargadas === d150.length ? "hecho" : "parcial") : "pendiente", `${cargadas} cargadas${pluginOk ? " · plugin conectado" : plugin ? " · plugin sin conexión reciente" : " · plugin nunca conectado"}`),
    paso("comparar", "Comparar lo releído con el paquete y con el prellenado", "automático al registrar la carga", cargadas ? (conDif ? "atencion" : "hecho") : "pendiente", cargadas ? `${conDif} con diferencias (bajan a rojo)` : "—"),
    paso("aprobar", "Aprobar con nombre", "contador (sesión personal; en rojo exige nota)", aprobadas ? (aprobadas === d150.length ? "hecho" : "parcial") : "pendiente", `${aprobadas} aprobadas${rechazadas ? `, ${rechazadas} rechazadas` : ""}`),
    paso("presentar", "Presentar (y pagar) en el portal", "siempre una persona; el plugin nunca toca Presentar", presentadas ? (presentadas === d150.length ? "hecho" : "parcial") : "pendiente", `${presentadas} presentadas`),
    paso("registrar", "Registrar el número de presentación", "plugin o a mano («Registrar como presentada»)", presentadas ? "hecho" : "pendiente", `${presentadas} con número`),
    paso("notificar", "Notificar el resumen del periodo", "contador («Notificar el resumen»); sale por correo si hay SMTP", notificadas ? "hecho" : "pendiente", notificadas ? `${notificadas} notificadas` : "—")
  ];
}
// Lo que el plugin puede cargar: pendiente, sin rojo, con cifras al día.
export const cargable = d => ["preparada", "revisada"].includes(d.estado) && d.juez?.semaforo !== "rojo" && !d.desactualizada;
