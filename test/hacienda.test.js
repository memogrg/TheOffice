// Declaraciones de Hacienda (TRIBU-CR): paquete del IVA (150) por tarifa, 270 e informativo de renta,
// juez de reglas y de IA, ciclo preparada → cargada → aprobada → presentada, notificación.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { OdooSimulado } from "../src/odoo-simulado.js";
import { BaseDeDatos } from "../src/servicio/db.js";
import { Corridas } from "../src/servicio/corridas.js";
import { crearApi } from "../src/servicio/api.js";
import * as agente from "../src/agents/hacienda.js";
import * as hacienda from "../src/servicio/hacienda.js";
import * as cierreMes from "../src/servicio/cierreMes.js";
import { clasificarImpuesto, paquete150, juezDeReglas, comparar } from "../src/lib/hacienda.js";
import { DirectorCore } from "../src/director.js";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const C1 = [1, "Ceiba"];
const T13V = [1, "IVA 13% ventas"], T13C = [2, "IVA 13% compras"], TEX = [3, "IVA con tarifa 10 - Exento"], TNA = [4, "IVA 13% no acreditable"], TRARO = [5, "Impuesto raro"];
function instancia() {
  let id = 0;
  const mv = (tipo, fecha, extra = {}) => ({ id: ++id, company_id: C1, move_type: tipo, state: "posted", date: fecha, invoice_date: fecha, partner_id: [10, "Proveedor Uno"], e_key: "5" + String(id).padStart(49, "0"), amount_untaxed: 0, reversed_entry_id: false, ...extra });
  const ln = (move, tax_ids, balance, extra = {}) => ({ id: 100 + id++, company_id: C1, move_id: [move.id, `M${move.id}`], move_type: move.move_type, date: move.date, parent_state: move.state, tax_ids, balance, tax_line_id: false, account_id: [700, "4-01 Ventas"], ...extra });
  const tl = (move, tax, balance) => ({ id: 100 + id++, company_id: C1, move_id: [move.id, `M${move.id}`], move_type: move.move_type, date: move.date, parent_state: move.state, tax_ids: [], balance, tax_line_id: tax, account_id: [210, "2-01 IVA por pagar"] });
  const v1 = mv("out_invoice", "2026-02-05"), v2 = mv("out_invoice", "2026-02-10"), nc = mv("out_refund", "2026-02-20", { reversed_entry_id: [v1.id, "x"] }), c1 = mv("in_invoice", "2026-02-12"), c2 = mv("in_invoice", "2026-02-15"), c3 = mv("in_invoice", "2026-02-18", { e_key: false, amount_untaxed: 50000 });
  const vEne = mv("out_invoice", "2026-01-10");
  const borr = mv("in_invoice", "2026-02-25", { state: "draft" });
  return {
    "res.company": [{ id: 1, name: "Ceiba", vat: "3101000001" }],
    "account.tax": [{ id: 1, name: "IVA 13% ventas", amount: 13, amount_type: "percent", type_tax_use: "sale", company_id: C1 }, { id: 2, name: "IVA 13% compras", amount: 13, amount_type: "percent", type_tax_use: "purchase", company_id: C1 },
      { id: 3, name: "IVA con tarifa 10 - Exento", amount: 0, amount_type: "percent", type_tax_use: "sale", company_id: C1 }, { id: 4, name: "IVA 13% no acreditable", amount: 13, amount_type: "percent", type_tax_use: "purchase", company_id: C1 },
      { id: 5, name: "Impuesto raro", amount: 7, amount_type: "percent", type_tax_use: "sale", company_id: C1 }],
    "account.account": [{ id: 700, name: "Ventas", account_type: "income" }, { id: 600, name: "Gastos generales", account_type: "expense" }, { id: 601, name: "Multas no deducibles", account_type: "expense" }, { id: 210, name: "IVA por pagar", account_type: "liability_current" }],
    "account.move": [v1, v2, nc, c1, c2, c3, vEne, borr],
    "account.move.line": [
      ln(v1, [1], -1000000), tl(v1, T13V, -130000),                 // venta 13%
      ln(v2, [3], -200000),                                           // venta exenta
      ln(nc, [1], 100000), tl(nc, T13V, 13000),                       // nota de crédito: resta
      ln(c1, [2], 400000, { account_id: [600, "Gastos"] }), tl(c1, T13C, 52000),   // compra 13%
      ln(c2, [4], 100000, { account_id: [600, "Gastos"] }), tl(c2, TNA, 13000),    // no acreditable
      ln(vEne, [1], -100000), tl(vEne, T13V, -13000),                 // enero (mes anterior)
      { id: 900, company_id: C1, move_id: [c1.id, "x"], move_type: "in_invoice", date: "2026-02-12", parent_state: "posted", tax_ids: [], balance: 30000, tax_line_id: false, account_id: [601, "Multas no deducibles"] }
    ],
    "res.partner": [{ id: 10, name: "Proveedor Uno", vat: "3102000002" }]
  };
}

test("Tarifas: por el código del nombre o por el porcentaje; el no acreditable se marca", () => {
  assert.equal(clasificarImpuesto({ name: "IVA con tarifa 08 - 13%", amount: 13, type_tax_use: "sale" }).tarifa, "13");
  assert.deepEqual([clasificarImpuesto({ name: "IVA 4%", amount: 4 }).tarifa, clasificarImpuesto({ name: "IVA con tarifa 11", amount: 0 }).derecho, clasificarImpuesto({ name: "Exento", amount: 0 }).tarifa], ["4", false, "ex"]);
  assert.equal(clasificarImpuesto({ name: "IVA 13% no acreditable", amount: 13, type_tax_use: "purchase" }).noAcreditable, true);
  assert.equal(clasificarImpuesto({ name: "Impuesto raro", amount: 7 }), null);
  // la localización de TecnoDEM: el código de tarifa manda sobre el nombre y el porcentaje
  assert.equal(clasificarImpuesto({ name: "8% Compras", amount: 8, type_tax_use: "purchase", tax_rate_code: "07", code: "01" }).tarifa, "t8");
  assert.equal(clasificarImpuesto({ name: "13%", amount: 13, tax_rate_code: "00", code: "01" }).tarifa, "13", "sin código de tarifa, por el porcentaje");
  assert.equal(clasificarImpuesto({ name: "IVA 0 % (codigo 11) Compras", amount: 0, type_tax_use: "purchase" }).derecho, false);
  assert.deepEqual(clasificarImpuesto({ name: "Selectivo de Consumo", amount: 10, code: "02" }), { excluido: "selectivo de consumo" });
  assert.equal(clasificarImpuesto({ name: "Exento", amount: 0, tax_rate_code: "01", code: "01" }).exentoComo01, true);
  assert.equal(clasificarImpuesto({ name: "08-IVA Régimen de Bienes Usados (Factor) 13,0%", amount: 13, tax_rate_code: "08", code: "08", type_tax_use: "purchase" }).especial, "bienes usados");
});

test("Paquete 150: ventas y compras por tarifa, notas que restan, proporción, saldo anterior y determinación", () => {
  const p = paquete150({ compania: "Ceiba", companiaId: 1, periodo: "2026-02", agregados: [
    { impuestoId: 1, nombre: "13% v", tarifa: "13", tasa: 13, derecho: true, uso: "sale", base: 900000, impuesto: 117000, documentos: 2 },
    { impuestoId: 3, nombre: "exento", tarifa: "ex", tasa: 0, derecho: false, uso: "sale", base: 100000, impuesto: 0, documentos: 1 },
    { impuestoId: 2, nombre: "13% c", tarifa: "13", tasa: 13, derecho: true, uso: "purchase", base: 400000, impuesto: 52000, documentos: 1 },
    { impuestoId: 4, nombre: "13% na", tarifa: "13", tasa: 13, derecho: true, noAcreditable: true, uso: "purchase", base: 100000, impuesto: 13000, documentos: 1 }
  ], extra: { saldoAFavorAnterior: 2000 } });
  const c = Object.fromEntries(p.casillas.map(x => [x.id, x.monto]));
  assert.equal(c.v13, 900000); assert.equal(c.vex, 100000); assert.equal(c.vtot, 1000000); assert.equal(c.dtot, 117000);
  assert.equal(c.s13, 52000, "el no acreditable no entra al crédito"); assert.equal(c.sna, 13000);
  assert.equal(c.prop, 90, "10% de ventas sin derecho → proporción 90%");
  assert.equal(c.cf, 46800); assert.equal(c.saf, 2000); assert.equal(c.pagar, 68200); assert.equal(c.favor, 0);
  const j = juezDeReglas(p);
  assert.equal(j.semaforo, "amarillo", "la proporción calculada y no confirmada pide revisión");
  assert.ok(j.observaciones.some(o => o.regla === "prorrata"));
  const p2 = paquete150({ compania: "Ceiba", companiaId: 1, periodo: "2026-02", agregados: p.fuentes || [], extra: { proporcion: 100 } });
  assert.equal(juezDeReglas(p2).semaforo, "verde");
  assert.deepEqual(comparar(p, { v13: 900000, dtot: 117001, pagar: 70000 }).map(d => d.casilla), ["pagar"], "1 colón de diferencia se tolera; 1 800 no");
});

test("El agente arma las tres declaraciones desde Odoo y el juez marca lo que hay que mirar", async () => {
  const odoo = new OdooSimulado(instancia());
  const r = await agente.ejecutar({ odoo, cfg: { HACIENDA_MES: "2026-02" }, log: () => {} });
  assert.equal(odoo.escrituras, 0);
  const p150 = r.paquetes.find(p => p.impuesto === "150"), p270 = r.paquetes.find(p => p.impuesto === "270"), p102 = r.paquetes.find(p => p.impuesto === "102");
  const c = Object.fromEntries(p150.casillas.map(x => [x.id, x.monto]));
  assert.equal(c.v13, 900000, "1 000 000 menos la nota de 100 000"); assert.equal(c.d13, 117000); assert.equal(c.vex, 200000);
  assert.equal(c.c13, 500000); assert.equal(c.s13, 52000); assert.equal(c.sna, 13000);
  assert.equal(p150.extra.borradores, 1);
  assert.deepEqual(p150.extra.anterior, { debito: 13000, credito: 0 });
  assert.equal(p150.juez.semaforo, "amarillo");
  assert.ok(p150.juez.observaciones.some(o => o.regla === "borradores"));
  assert.ok(p150.juez.observaciones.some(o => o.regla === "variacion"), "117 000 contra 13 000 es más de 50 %");
  assert.equal(p270.totales.total, 50000); assert.equal(p270.filas[0].cedula, "3102000002");
  const c102 = Object.fromEntries(p102.casillas.map(x => [x.id, x.monto]));
  assert.equal(c102.ing, 1200000, "acumulado del año: incluye enero"); assert.equal(c102.nd, 30000, "la cuenta «no deducible» se separa"); assert.equal(c102.gas, 500000);
  assert.equal(p102.porValidar, true);
  assert.equal(r.totales.declaraciones150, 1);
});

test("Exoneraciones (TecnoDEM): la venta a zona franca sale de la tarifa y va a «autorizadas sin impuesto»; el débito cuadra; la exoneración vencida frena", async () => {
  const datos = instancia();
  const C2 = [2, "Lirio"];
  datos["res.company"].push({ id: 2, name: "Lirio", vat: "3101000002" });
  datos["account.tax"].push({ id: 6, name: "Ventas gravadas LE", amount: 13, amount_type: "percent", type_tax_use: "sale", company_id: C2, tax_rate_code: "08", code: "01" },
    { id: 7, name: "13% Compras", amount: 13, amount_type: "percent", type_tax_use: "purchase", company_id: C2, tax_rate_code: "08", code: "01" });
  datos["bdt.account.exoneration"] = [{ id: 1, name: "Zona Franca 4.4", document_number: "9635", date_expirate: false, average: 13 }, { id: 2, name: "Exoneración vencida", document_number: "AL-1", date_expirate: "2026-01-31 00:00:00", average: 13 },
    { id: 3, name: "Exo parcial 9 de 13", document_number: "9518", date_expirate: false, average: 9 }];
  const mv = (id, tipo, fecha) => ({ id, company_id: C2, move_type: tipo, state: "posted", date: fecha, invoice_date: fecha, partner_id: [11, "Cliente ZF"], e_key: "5" + String(id).padStart(49, "0"), amount_untaxed: 0, reversed_entry_id: false });
  const base = (id, m, tax, balance, extra = {}) => ({ id, company_id: C2, move_id: [m.id, `M${m.id}`], move_type: m.move_type, date: m.date, parent_state: "posted", tax_ids: [tax], balance, tax_line_id: false, account_id: [700, "Ventas"], total_exonerate_cc: 0, exoneration_id: false, ...extra });
  const imp = (id, m, tax, balance, display_type = "tax") => ({ id, company_id: C2, move_id: [m.id, `M${m.id}`], move_type: m.move_type, date: m.date, parent_state: "posted", tax_ids: [], balance, tax_line_id: [tax, "t"], account_id: [210, "IVA"], display_type });
  const vZF = mv(50, "out_invoice", "2026-02-03"), vNormal = mv(51, "out_invoice", "2026-02-04"), vVencida = mv(52, "out_invoice", "2026-02-20"), cParcial = mv(53, "in_invoice", "2026-02-10");
  datos["account.move"].push(vZF, vNormal, vVencida, cParcial);
  datos["account.move.line"].push(
    base(500, vZF, 6, -2000000, { total_exonerate_cc: 260000, exoneration_id: [1, "Zona Franca 4.4"] }), imp(501, vZF, 6, -260000), imp(502, vZF, 6, 260000, "exo"),   // exonerada al 100 %
    base(503, vNormal, 6, -1000000), imp(504, vNormal, 6, -130000),                                                                                             // gravada normal
    base(505, vVencida, 6, -100000, { total_exonerate_cc: 13000, exoneration_id: [2, "Exoneración vencida"] }), imp(506, vVencida, 6, -13000), imp(507, vVencida, 6, 13000, "exo"),
    base(508, cParcial, 7, 400000, { account_id: [600, "Gastos"], total_exonerate_cc: 36000, exoneration_id: [3, "Exo parcial"] }), imp(509, cParcial, 7, 52000), imp(510, cParcial, 7, -36000, "exo")   // paga 4 de 13 puntos
  );
  const r = await agente.ejecutar({ odoo: new OdooSimulado(datos), cfg: { HACIENDA_MES: "2026-02" }, log: () => {} });
  const p = r.paquetes.find(x => x.impuesto === "150" && x.companiaId === 2);
  const c = Object.fromEntries(p.casillas.map(x => [x.id, x.monto]));
  assert.equal(c.v13, 1000000, "la base exonerada (2 000 000 + 100 000) sale de la tarifa 13 %");
  assert.equal(c.vexo, 2100000); assert.equal(c.dexo, 273000);
  assert.equal(c.d13, 130000, "el débito es el neto de las líneas: solo la venta normal");
  assert.equal(c.vtot, 3100000);
  assert.equal(c.c13, Math.round(400000 - 36000 / 0.13), "la compra con exoneración parcial: la parte exonerada (9 de 13 puntos) sale de la base gravada");
  assert.equal(c.s13, 16000); assert.equal(c.cexo, Math.round(36000 / 0.13));
  assert.ok(!p.juez.observaciones.some(o => o.regla === "cuadre"), "base × 13 % cuadra con el débito una vez separado lo exonerado");
  assert.ok(p.juez.observaciones.some(o => o.regla === "exoneracion" && /Zona Franca 4\.4 \(9635\)/.test(o.texto)));
  const vencida = p.juez.observaciones.find(o => o.regla === "exoneracion-vencida");
  assert.ok(vencida && /venció el 2026-01-31/.test(vencida.texto)); assert.equal(p.juez.semaforo, "rojo");
  assert.equal(p.totales.ventasExoneradas, 2100000);
  // la compañía sin exoneraciones no se entera
  const p1 = r.paquetes.find(x => x.impuesto === "150" && x.companiaId === 1);
  assert.ok(!p1.casillas.some(x => x.id === "vexo"));
  assert.ok(!p1.juez.observaciones.some(o => /exoneracion/.test(o.regla)));
});

function servicio(extraCfg = {}) {
  const raiz = mkdtempSync(join(tmpdir(), "hacienda-"));
  const inst = instancia();
  writeFileSync(join(raiz, "sim.json"), JSON.stringify(inst));
  mkdirSync(join(raiz, "data"), { recursive: true });
  writeFileSync(join(raiz, "data", "companias.json"), JSON.stringify((inst["res.company"] || []).map(c => ({ id: c.id, name: c.name }))));
  const db = new BaseDeDatos(":memory:");
  const cfg = { ODOO_SIMULADO: "sim.json", HACIENDA_MES: "2026-02", ...extraCfg };
  return { raiz, db, cfg, corridas: new Corridas({ db, cfg, raiz, raizProyecto: RAIZ }) };
}

test("Ciclo: corrida → ajuste de proporción → carga del plugin con diferencias → aprobar → presentar; la corrida siguiente respeta lo decidido", async () => {
  const { db, corridas, cfg } = servicio();
  const { resumen, resultado } = await corridas.correr("hacienda");
  assert.deepEqual(resumen.declaraciones, { nuevas: 3, actualizadas: 0, desactualizadas: 0 });
  assert.equal(resultado.paquetes, undefined, "los paquetes viven en la tabla, no en la corrida");
  const d = db.declaraciones({ impuesto: "150" })[0];
  assert.equal(d.estado, "preparada");
  // la persona confirma la prorrata: 100 %
  const aj = hacienda.ajustar({ db, id: d.id, ajustes: { proporcion: "100" }, quien: "victor" });
  assert.equal(aj.paquete.totales.credito, 52000);
  assert.ok(!aj.juez.observaciones.some(o => o.regla === "prorrata"));
  // la corrida siguiente vuelve a armar con el ajuste guardado
  await corridas.correr("hacienda");
  const d2 = db.declaracion(d.id);
  assert.equal(d2.paquete.totales.proporcion, 100);
  assert.equal(d2.estado, "preparada");
  // el plugin carga: una casilla quedó distinta
  const carga = hacienda.registrarCarga({ db, id: d.id, cuerpo: { campos: { v13: 900000, dtot: 117000, pagar: 60000 }, prellenado: { v13: 950000 }, capturas: ["150-ceiba-2026-02.png"], borradorGuardado: true }, quien: "plugin" });
  assert.equal(carga.diferencias.length, 1);
  assert.equal(carga.difPrellenado.length, 1);
  assert.equal(carga.semaforo, "rojo", "una casilla distinta en el portal frena");
  assert.equal(db.declaracion(d.id).estado, "cargada");
  // corregida: segunda carga limpia
  const carga2 = hacienda.registrarCarga({ db, id: d.id, cuerpo: { campos: { v13: 900000, dtot: 117000, pagar: 65000 }, borradorGuardado: true }, quien: "plugin" });
  assert.equal(carga2.diferencias.length, 0);
  assert.notEqual(db.declaracion(d.id).juez.semaforo, "rojo");
  assert.ok(db.decidirDeclaracion(d.id, "aprobada", "victor", null));
  assert.ok(!db.presentarDeclaracion(999, { numero: "x" }, "victor"));
  assert.ok(db.presentarDeclaracion(d.id, { numero: "1502026000123" }, "victor"));
  assert.equal(db.declaracion(d.id).estado, "presentada");
  // la corrida siguiente no toca lo presentado, pero si las cifras cambian lo marca
  await corridas.correr("hacienda");
  assert.equal(db.declaracion(d.id).estado, "presentada");
  assert.equal(db.declaracion(d.id).desactualizada, 0);
  // cierre de mes
  const item = cierreMes.lista(db, { mes: "2026-02", companias: [{ id: 1, name: "Ceiba" }] }).companias[0].items.find(i => i.id === "hacienda");
  assert.equal(item.estado, "ok");
  // el mes siguiente arrastra el saldo a favor de una declaración aprobada
  db.correr("UPDATE declaraciones SET paquete=json_set(paquete,'$.totales.favor',5000) WHERE id=?", d.id);
  assert.deepEqual(db.declaracionAnterior(1, "150", "2026-03"), { periodo: "2026-02", favor: 5000 });
  // notificación: queda como borrador en Correos
  const n = hacienda.notificar({ db, periodo: "2026-02", para: "victor@contadores.example", quien: "memo" });
  assert.equal(n.declaraciones, 1);
  const [correo] = db.correos({ estado: "borrador" });
  assert.equal(correo.frente, "hacienda:2026-02");
  assert.match(db.correo(correo.id).html, /Ceiba/);
  assert.ok(db.declaracion(d.id).notificada_en);
});

test("El flujo del periodo dice qué hace el agente, qué el juez, qué el plugin y qué una persona, y en qué va cada paso", async () => {
  const { db, corridas } = servicio();
  await corridas.correr("hacienda");
  const lista = db.declaraciones({ periodo: "2026-02" });
  let f = hacienda.flujo(lista, { juezIA: false, plugin: null });
  const de = id => f.find(p => p.id === id);
  assert.equal(de("preparar").estado, "hecho"); assert.match(de("preparar").detalle, /1 declaraciones de IVA/);
  assert.equal(de("juez").estado, "hecho"); assert.match(de("juez").detalle, /1 en amarillo/);
  assert.equal(de("ia").estado, "no-disponible"); assert.equal(de("cargar").estado, "pendiente"); assert.match(de("cargar").detalle, /plugin nunca conectado/);
  assert.equal(de("presentar").quien.includes("siempre una persona"), true);
  const d = lista.find(x => x.impuesto === "150");
  hacienda.registrarCarga({ db, id: d.id, cuerpo: { campos: { pagar: 0 }, borradorGuardado: true }, quien: "plugin" });
  db.decidirDeclaracion(d.id, "aprobada", "victor", null); db.presentarDeclaracion(d.id, { numero: "1" }, "victor");
  f = hacienda.flujo(db.declaraciones({ periodo: "2026-02" }), { juezIA: true, plugin: { cuando: new Date().toISOString(), quien: "plugin (Victor)" } });
  assert.equal(de("cargar").estado, "hecho"); assert.match(de("cargar").detalle, /plugin conectado/);
  assert.equal(de("comparar").estado, "atencion", "la carga tuvo diferencias");
  assert.equal(de("aprobar").estado, "hecho"); assert.equal(de("presentar").estado, "hecho"); assert.equal(de("registrar").estado, "hecho");
  assert.equal(de("ia").estado, "pendiente");
});

test("El juez de IA no cambia cifras: agrega observaciones y solo puede empeorar el semáforo", async () => {
  const { db, corridas } = servicio({ CLAUDE_API_KEY: "sk-prueba" });
  await corridas.correr("hacienda");
  const d = db.declaraciones({ impuesto: "150" })[0];
  const fetchFalso = async (url, op) => {
    const cuerpo = JSON.parse(op.body);
    assert.equal(cuerpo.messages[0].role, "user");
    assert.ok(JSON.parse(cuerpo.messages[0].content).casillas.length > 5);
    return { ok: true, json: async () => ({ content: [{ type: "text", text: 'Aquí va: {"semaforo":"rojo","resumen":"Las compras son la mitad de las ventas sin IVA de servicios: raro.","observaciones":[{"nivel":"critico","texto":"Sin compras de servicios en un mes con ventas altas."}]}' }] }) };
  };
  const r = await hacienda.juezIA({ db, cfg: { CLAUDE_API_KEY: "sk-prueba" }, id: d.id, quien: "memo", fetchImpl: fetchFalso });
  assert.equal(r.juez.semaforo, "rojo");
  assert.ok(r.juez.observaciones.some(o => o.regla === "ia"));
  assert.equal(db.declaracion(d.id).estado, "revisada");
  assert.equal(db.declaracion(d.id).paquete.totales.pagar, d.paquete.totales.pagar, "las cifras no cambian");
  const sin = await hacienda.juezIA({ db, cfg: {}, id: d.id, quien: "memo" });
  assert.match(sin.error, /CLAUDE_API_KEY/);
});

test("API: pendientes para el plugin, aprobar en rojo exige nota, presentar solo aprobadas, rutas con sesión", async () => {
  const { db, corridas, cfg, raiz } = servicio({ SERVICIO_TOKEN: "secreto" });
  await corridas.correr("hacienda");
  const api = crearApi({ db, corridas, programador: null, cfg, raiz, raizProyecto: RAIZ });
  await new Promise(ok => api.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${api.address().port}`;
  const get = p => fetch(base + p, { headers: { Authorization: "Bearer secreto" } }).then(r => r.json());
  const post = (p, cuerpo) => fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer secreto", "X-Quien": "memo" }, body: JSON.stringify(cuerpo) });
  try {
    const lista = await get("/api/hacienda");
    assert.equal(lista.periodo, "2026-02");
    assert.equal(lista.declaraciones.length, 3);
    const pend = await get("/api/hacienda/pendientes");
    assert.equal(pend.declaraciones.length, 1, "solo el 150 (amarillo, no rojo) está para cargar");
    assert.ok(pend.declaraciones[0].casillas.every(c => c.rastro === undefined));
    const id = pend.declaraciones[0].id;
    const det = await get(`/api/hacienda/${id}`);
    assert.ok(det.paquete.casillas.some(c => c.rastro && c.rastro.length));
    // rojo → no se aprueba sin nota
    const r1 = await post(`/api/hacienda/${id}/cargada`, { campos: { pagar: 1 }, borradorGuardado: true });
    assert.equal((await r1.json()).semaforo, "rojo");
    assert.equal((await post(`/api/hacienda/${id}/aprobar`, {})).status, 400);
    assert.equal((await post(`/api/hacienda/${id}/presentada`, { numero: "1" })).status, 409);
    assert.equal((await post(`/api/hacienda/${id}/aprobar`, { aunEnRojo: true, nota: "revisado a mano con Victor" })).status, 200);
    assert.equal((await post(`/api/hacienda/${id}/presentada`, { numero: "1502026000123" })).status, 200);
    assert.equal((await get(`/api/hacienda/${id}`)).estado, "presentada");
    const n = await post("/api/hacienda/notificar", { periodo: "2026-02", para: "victor@contadores.example" });
    assert.equal(n.status, 200);
    const { RUTAS_CON_SESION } = await import("../src/servicio/seguridad.js");
    assert.ok(RUTAS_CON_SESION.some(re => re.test("/api/hacienda/5/aprobar")) && RUTAS_CON_SESION.some(re => re.test("/api/hacienda/5/presentada")));
  } finally { api.close(); }
});

test("El Director lleva las preguntas de declaraciones al agente Hacienda", () => {
  const roster = JSON.parse(readFileSync(join(RAIZ, "data", "roster.json"), "utf8"));
  assert.equal(DirectorCore.decidir("prepará las declaraciones de IVA de febrero", roster, []).agente.id, "hacienda");
  assert.equal(DirectorCore.decidir("qué declaraciones están en rojo", roster, []).agente.id, "hacienda");
});

test("El servidor MCP del plugin habla con la Oficina: lista pendientes, registra la carga y la presentación", async () => {
  const { spawn } = await import("node:child_process");
  const { db, corridas, cfg, raiz } = servicio({ SERVICIO_TOKEN: "secreto" });
  await corridas.correr("hacienda");
  const api = crearApi({ db, corridas, programador: null, cfg, raiz, raizProyecto: RAIZ });
  await new Promise(ok => api.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${api.address().port}`;
  const hijo = spawn(process.execPath, [join(RAIZ, "plugin", "oficina-hacienda", "servidor", "index.js")], { env: { ...process.env, OFICINA_URL: url, OFICINA_TOKEN: "secreto", OFICINA_QUIEN: "plugin (prueba)" } });
  const respuestas = []; let buf = "";
  hijo.stdout.on("data", d => { buf += d; const partes = buf.split("\n"); buf = partes.pop(); for (const l of partes) if (l.trim()) respuestas.push(JSON.parse(l)); });
  const pedir = (id, method, params) => { hijo.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); return new Promise(ok => { const t = setInterval(() => { const r = respuestas.find(x => x.id === id); if (r) { clearInterval(t); ok(r); } }, 20); }); };
  try {
    const ini = await pedir(1, "initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "prueba" } });
    assert.equal(ini.result.serverInfo.name, "oficina-hacienda");
    hijo.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    const lista = await pedir(2, "tools/list", {});
    assert.deepEqual(lista.result.tools.map(t => t.name), ["declaraciones_pendientes", "declaracion", "registrar_carga", "registrar_presentacion", "ficha_iva", "guardar_ficha_iva", "diagnostico_conexion", "estado_oficina", "hallazgos", "cierre_de_mes", "companias", "reglas_firma", "preguntar_director"]);
    // v0.4: la Oficina en solo lectura desde el Claude de quien declara
    const est = JSON.parse((await pedir(20, "tools/call", { name: "estado_oficina", arguments: {} })).result.content[0].text);
    assert.ok(est.conexiones && est.conexiones.odoo && est.ultimasCorridas && est.ultimasCorridas.hacienda, JSON.stringify(est).slice(0, 300));
    const dg = JSON.parse((await pedir(40, "tools/call", { name: "diagnostico_conexion", arguments: {} })).result.content[0].text);
    assert.ok(dg.ca && typeof dg.ca.modo === "string" && dg.conToken && dg.conToken.ok, "diagnóstico: certificados cargados y la Oficina responde: " + JSON.stringify(dg));
    assert.equal(dg.certificado, undefined, "sin https no hay certificado que leer");
    const hzc = est.ultimasCorridas.hacienda;
    assert.ok(hzc.totales && Array.isArray(hzc.alertas) && hzc.alertas.every(a => a.texto && !("detalle" in a)), "las corridas van resumidas: alertas sin detalle");
    assert.ok(JSON.stringify(est).length < 8000, "estado_oficina es corto: " + JSON.stringify(est).length);
    const hz = JSON.parse((await pedir(21, "tools/call", { name: "hallazgos", arguments: { agente: "hacienda", maximo: 1 } })).result.content[0].text);
    assert.ok(Array.isArray(hz.alertas) && hz.resumen.length === 1 && hz.resumen_total >= 1 && hz.totales, "listas recortadas con su total: " + Object.keys(hz).join(","));
    const cias = JSON.parse((await pedir(22, "tools/call", { name: "companias", arguments: { buscar: "ceiba" } })).result.content[0].text);
    assert.equal(cias.length, 1); assert.equal(cias[0].nombre, "Ceiba");
    const cm = JSON.parse((await pedir(23, "tools/call", { name: "cierre_de_mes", arguments: { compania: cias[0].id } })).result.content[0].text);
    assert.ok(cm.companias && cm.companias.length === 1 && cm.companias[0].items.length > 10, JSON.stringify(cm).slice(0, 200));
    const gf = JSON.parse((await pedir(26, "tools/call", { name: "guardar_ficha_iva", arguments: { compania: 1, nombre_ovi: "CEIBA S.A.", factor: 90, factor_tipo: "prorrata", factor_anio: "2025", saldo_favor: 1000, saldo_confirmado_en: "2026-01" } })).result.content[0].text);
    assert.equal(gf.ok, true); assert.equal(gf.ficha.nombre_ovi, "CEIBA S.A.");
    const fi = JSON.parse((await pedir(27, "tools/call", { name: "ficha_iva", arguments: { compania: 1 } })).result.content[0].text);
    assert.equal(fi.factor, 90); assert.equal(fi.saldo_favor, 1000);
    const pend2 = JSON.parse((await pedir(28, "tools/call", { name: "declaraciones_pendientes", arguments: { compania: 1 } })).result.content[0].text);
    assert.ok(pend2.declaraciones.every(x => x.companiaId === 1) && pend2.declaraciones.every(x => x.nombreOvi === "CEIBA S.A."), "filtra por compañía y trae el nombre del portal");
    const reglas = JSON.parse((await pedir(24, "tools/call", { name: "reglas_firma", arguments: {} })).result.content[0].text);
    assert.match(reglas.texto, /5\.04\.02\.04/); assert.equal(reglas.fuente, "repo");
    const dir = await pedir(25, "tools/call", { name: "preguntar_director", arguments: { mensaje: "¿cómo va?" } });
    assert.equal(dir.result.isError, true, "sin Director configurado la Oficina responde 503 y el plugin lo dice");
    assert.match(dir.result.content[0].text, /Director no está configurado/);
    assert.ok(lista.result.tools.find(t => t.name === "preguntar_director").description.includes("Solo lee"));
    const pend = JSON.parse((await pedir(3, "tools/call", { name: "declaraciones_pendientes", arguments: {} })).result.content[0].text);
    assert.equal(pend.declaraciones.length, 1);
    const id = pend.declaraciones[0].id;
    const carga = JSON.parse((await pedir(4, "tools/call", { name: "registrar_carga", arguments: { id, campos: { pagar: pend.declaraciones[0].totales.pagar }, borradorGuardado: true, capturas: ["150-ceiba-2026-02.png"] } })).result.content[0].text);
    assert.equal(carga.estado, "cargada"); assert.equal(carga.diferencias.length, 0);
    const noAprobada = await pedir(5, "tools/call", { name: "registrar_presentacion", arguments: { id, numero: "1" } });
    assert.equal(noAprobada.result.isError, true, "sin aprobación no se registra presentación");
    db.decidirDeclaracion(id, "aprobada", "victor");
    const ok = JSON.parse((await pedir(6, "tools/call", { name: "registrar_presentacion", arguments: { id, numero: "1502026000123" } })).result.content[0].text);
    assert.equal(ok.ok, true);
    assert.equal(db.declaracion(id).estado, "presentada");
    assert.equal(db.auditoria(5).find(a => a.accion === "cargar").quien, "plugin (prueba)");
    // La Oficina sabe que el plugin se conectó (chip verde en la pestaña Hacienda) y ofrece su descarga empaquetada
    const estado = await (await fetch(`${url}/api/estado`, { headers: { Authorization: "Bearer secreto" } })).json();
    assert.equal(estado.plugin.visto.quien, "plugin (prueba)"); assert.match(estado.plugin.visto.version, /^oficina-hacienda\/\d+\.\d+\.\d+$/); assert.equal(estado.plugin.version, JSON.parse(readFileSync(join(RAIZ, "plugin", "oficina-hacienda", ".claude-plugin", "plugin.json"), "utf8")).version);
    const descarga = await fetch(`${url}${estado.plugin.descarga}`, { headers: { Authorization: "Bearer secreto" } });
    assert.equal(descarga.status, 200); assert.equal(descarga.headers.get("content-type"), "application/zip"); assert.match(descarga.headers.get("content-disposition"), /oficina-hacienda\.plugin/);
    const { leerZip } = await import("../src/lib/archivos.js");
    const nombres = leerZip(Buffer.from(await descarga.arrayBuffer())).map(a => a.nombre).sort();
    assert.ok(nombres.includes(".claude-plugin/plugin.json") && nombres.includes(".mcp.json") && nombres.includes("servidor/index.js") && nombres.includes("skills/declarar-iva/SKILL.md") && nombres.includes("skills/oficina/SKILL.md"), nombres.join(", "));
    assert.equal((await fetch(`${url}${estado.plugin.descarga}`)).status, 401, "sin entrar no se descarga");
  } finally { hijo.kill(); api.close(); }
});

test("El servidor MCP toma la dirección de la Oficina del archivo oficina-hacienda.json cuando la app no le pasa las variables", async () => {
  const { spawn } = await import("node:child_process");
  const { db, corridas, cfg, raiz } = servicio({ SERVICIO_TOKEN: "secreto" });
  await corridas.correr("hacienda");
  const api = crearApi({ db, corridas, programador: null, cfg, raiz, raizProyecto: RAIZ });
  await new Promise(ok => api.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${api.address().port}`;
  const casa = mkdtempSync(join(tmpdir(), "casa-"));
  writeFileSync(join(casa, "oficina-hacienda.json"), JSON.stringify({ url, token: "secreto", quien: "plugin (archivo)" }));
  // Variables sin expandir, como las deja Cowork cuando no las conoce: se ignoran y manda el archivo
  const hijo = spawn(process.execPath, [join(RAIZ, "plugin", "oficina-hacienda", "servidor", "index.js")], { env: { ...process.env, HOME: casa, USERPROFILE: casa, OFICINA_URL: "${OFICINA_URL}", OFICINA_TOKEN: "${OFICINA_TOKEN}", OFICINA_QUIEN: "${OFICINA_QUIEN}" } });
  const respuestas = []; let buf = "";
  hijo.stdout.on("data", d => { buf += d; const partes = buf.split("\n"); buf = partes.pop(); for (const l of partes) if (l.trim()) respuestas.push(JSON.parse(l)); });
  const pedir = (id, method, params) => { hijo.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); return new Promise(ok => { const t = setInterval(() => { const r = respuestas.find(x => x.id === id); if (r) { clearInterval(t); ok(r); } }, 20); }); };
  try {
    await pedir(1, "initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "prueba" } });
    const e = JSON.parse((await pedir(2, "tools/call", { name: "estado_oficina", arguments: {} })).result.content[0].text);
    assert.equal(e.url, url); assert.equal(e.quien, "plugin (archivo)"); assert.match(e.configuracion.url, /oficina-hacienda\.json$/); assert.match(e.configuracion.token, /oficina-hacienda\.json$/);
    assert.equal(e.declaraciones, 3);
  } finally { hijo.kill(); api.close(); }
});

// --- Lo que aportó la propuesta de Victor (30 nov 2026): el crédito como lo calcula el portal, la ficha por cliente, el saldo como control y el carril alterno ---
test("El crédito esperado se calcula como el portal: prorrata, tarifa reducida (2/13) y ventas con derecho pleno; la ficha lo sobreescribe", () => {
  const compras13 = { impuestoId: 2, nombre: "13% c", tarifa: "13", tasa: 13, derecho: true, uso: "purchase", base: 1000000, impuesto: 130000, documentos: 3 };
  // Aurora: vende solo al 2 %; el portal acredita 2 % de las compras al 13 % (factor 2/13 = 15,38 %)
  const aurora = paquete150({ compania: "Aurora", companiaId: 11, periodo: "2026-09", agregados: [{ impuestoId: 9, nombre: "2% v", tarifa: "2", tasa: 2, derecho: true, uso: "sale", base: 5000000, impuesto: 100000, documentos: 10 }, compras13], extra: {} });
  const ca = Object.fromEntries(aurora.casillas.map(x => [x.id, x]));
  assert.equal(ca.cf.monto, 20000); assert.equal(ca.prop.monto, 15.38); assert.equal(ca.prop.tipo, "tarifa reducida"); assert.equal(ca.gu.monto, 110000, "lo que no se acredita es gasto para utilidades");
  assert.equal(ca.det.monto, 80000, "débito 100 000 − crédito 20 000, como lo muestra el portal");
  // prorrata con las ventas del año anterior (60 % al 13 %, 40 % exentas sin derecho) aunque este mes solo venda al 13 %
  const dist = { anio: "2025", total: 10000000, partes: [{ tipo: "tarifa", tasa: 13, monto: 6000000, share: 0.6 }, { tipo: "sin", tasa: 0, monto: 4000000, share: 0.4 }] };
  const pro = paquete150({ compania: "FTD", companiaId: 12, periodo: "2026-09", agregados: [{ impuestoId: 1, nombre: "13% v", tarifa: "13", tasa: 13, derecho: true, uso: "sale", base: 2000000, impuesto: 260000, documentos: 2 }, compras13], extra: { distribucion: dist } });
  const cp = Object.fromEntries(pro.casillas.map(x => [x.id, x]));
  assert.equal(cp.cf.monto, 78000, "1 000 000 × 13 % × 60 %"); assert.equal(cp.prop.monto, 60); assert.equal(cp.prop.tipo, "prorrata"); assert.match(cp.prop.fuente, /ventas de 2025/);
  // exportador: ventas al 0 % con derecho pleno → crédito pleno
  const exp = paquete150({ compania: "IDS", companiaId: 13, periodo: "2026-09", agregados: [{ impuestoId: 7, nombre: "0% exportación", tarifa: "0cd", tasa: 0, derecho: true, uso: "sale", base: 3000000, impuesto: 0, documentos: 4 }, compras13], extra: {} });
  assert.equal(exp.totales.credito, 130000); assert.equal(exp.totales.proporcion, 100); assert.equal(exp.totales.tipoFactor, "pleno");
  // derecho pleno con IVA soportado redondeado línea por línea en Odoo (129 985 por 1 000 000 al 13 %): el
  // crédito «como el portal» es 130 000 y el factor daba 100,01 %; es 100 y el juez no lo frena
  const redondeo = paquete150({ compania: "IDS", companiaId: 13, periodo: "2026-09", agregados: [{ impuestoId: 1, nombre: "13% v", tarifa: "13", tasa: 13, derecho: true, uso: "sale", base: 2000000, impuesto: 260000, documentos: 2 }, { ...compras13, impuesto: 129985 }], extra: {} });
  assert.equal(redondeo.totales.proporcion, 100); assert.ok(!juezDeReglas(redondeo).observaciones.some(o => o.regla === "factor"));
  const fichaMal = paquete150({ compania: "IDS", companiaId: 13, periodo: "2026-09", agregados: [compras13], extra: { ficha: { factor: 100.3, factorAnio: "2025" } } });
  assert.ok(juezDeReglas(fichaMal).observaciones.some(o => o.regla === "factor" && /fuera de 0–100/.test(o.texto)), "un factor de ficha mayor a 100 sí se frena");
  // la ficha dice que las exentas de este cliente SÍ dan derecho a crédito → deja de ser prorrata
  const conFicha = paquete150({ compania: "X", companiaId: 14, periodo: "2026-09", agregados: [{ impuestoId: 1, nombre: "13% v", tarifa: "13", tasa: 13, derecho: true, uso: "sale", base: 600000, impuesto: 78000, documentos: 1 }, { impuestoId: 3, nombre: "exento", tarifa: "ex", tasa: 0, derecho: false, uso: "sale", base: 400000, impuesto: 0, documentos: 1 }, compras13],
    extra: { ficha: { ventasSinIva: { ex: "con" } } } });
  assert.equal(conFicha.totales.credito, 130000); assert.ok(conFicha.casillas.find(c => c.id === "vex").derecho === true && conFicha.casillas.find(c => c.id === "vex").segunFicha);
  // factor fijado en la ficha (33,5 %, con año) manda sobre el cálculo
  const fijo = paquete150({ compania: "FTD", companiaId: 12, periodo: "2026-09", agregados: [compras13], extra: { ficha: { factor: 33.5, factorTipo: "prorrata", factorAnio: "2025" } } });
  assert.equal(fijo.totales.credito, 43550); assert.match(fijo.casillas.find(c => c.id === "prop").fuente, /ficha del cliente \(2025\)/);
  assert.ok(!juezDeReglas(fijo).observaciones.some(o => o.regla === "prorrata"), "con factor de ficha no pide confirmar");
  const sinAnio = paquete150({ compania: "FTD", companiaId: 12, periodo: "2026-09", agregados: [compras13], extra: { ficha: { factor: 33.5 } } });
  assert.ok(juezDeReglas(sinAnio).observaciones.some(o => o.regla === "factor" && /sin el año/.test(o.texto)));
  // sin ventas de ningún lado y con compras: el portal mandaría todo a gasto; se avisa
  const sinVentas = paquete150({ compania: "Y", companiaId: 15, periodo: "2026-09", agregados: [compras13], extra: {} });
  assert.ok(juezDeReglas(sinVentas).observaciones.some(o => o.regla === "sin-ventas"));
  // ventas negativas (notas mayores que las ventas): alto
  const neg = paquete150({ compania: "IDS", companiaId: 13, periodo: "2026-10", agregados: [{ impuestoId: 1, nombre: "13% v", tarifa: "13", tasa: 13, derecho: true, uso: "sale", base: -200000, impuesto: -26000, documentos: 3 }], extra: {} });
  assert.ok(juezDeReglas(neg).observaciones.some(o => o.regla === "ventas-negativas"));
});

test("El saldo a favor es control, no casilla: det es el del portal, pagar/favor son lo esperado tras compensar, y comparar tolera ₡5 en lo que el portal calcula", () => {
  const p = paquete150({ compania: "Ceiba", companiaId: 1, periodo: "2026-02", agregados: [
    { impuestoId: 1, nombre: "13% v", tarifa: "13", tasa: 13, derecho: true, uso: "sale", base: 1000000, impuesto: 130000, documentos: 2 },
    { impuestoId: 2, nombre: "13% c", tarifa: "13", tasa: 13, derecho: true, uso: "purchase", base: 400000, impuesto: 52000, documentos: 1 }
  ], extra: { saldoAFavorAnterior: 100000, fuenteSaldoAnterior: "ficha del cliente" } });
  const c = Object.fromEntries(p.casillas.map(x => [x.id, x]));
  assert.equal(c.det.monto, 78000, "débito − crédito: lo que muestra el portal, sin el saldo");
  assert.equal(c.saf.informativo, true); assert.equal(c.pagar.monto, 0); assert.equal(c.favor.monto, 22000, "100 000 de saldo menos 78 000 del periodo");
  assert.equal(c.favorPeriodo.monto, 0);
  assert.ok(juezDeReglas(p).observaciones.some(o => o.regla === "saldo" && /no se digita/.test(o.texto)));
  // el portal calculó el crédito con 4 colones de diferencia: se tolera; 40 no
  assert.deepEqual(comparar(p, { cf: 51996, det: 78004 }).map(d => d.casilla), []);
  assert.deepEqual(comparar(p, { cf: 51960 }).map(d => d.casilla), ["cf"]);
});

test("Ficha de IVA por cliente, carril alterno (resumen CSV) y presentación con el saldo de la Cuenta Tributaria", async () => {
  const { db, corridas, cfg, raiz } = servicio();
  const companias = [{ id: 1, name: "Ceiba" }];
  // la ficha: factor fijo, exentas con derecho, nombre en el portal, saldo confirmado
  const f = hacienda.guardarFicha({ db, companiaId: 1, datos: { nombre_ovi: "CEIBA SOCIEDAD ANONIMA", factor: 90, factor_tipo: "prorrata", factor_anio: "2025", ventas_sin_iva: { ex: "con" }, saldo_favor: 5000, saldo_confirmado_en: "2026-01", saldo_fuente: "Cuenta Tributaria" }, quien: "victor", companias });
  assert.equal(f.error, undefined, f.error); assert.equal(f.ficha.factor, 90);
  assert.match((hacienda.guardarFicha({ db, companiaId: 1, datos: { factor: 150 }, quien: "v", companias }) || {}).error, /0 y 100/);
  // la corrida toma la ficha: factor 90 y saldo 5 000 (confirmado después de cualquier declaración previa)
  await corridas.correr("hacienda");
  const d = db.declaraciones({ periodo: "2026-02", impuesto: "150" })[0];
  assert.equal(d.paquete.totales.proporcion, 90); assert.equal(d.paquete.totales.credito, 46800); assert.equal(d.paquete.totales.saldoAnterior, 5000); assert.match(d.paquete.extra.fuenteSaldoAnterior, /ficha del cliente/);
  assert.equal(d.paquete.extra.ficha.nombreOvi, "CEIBA SOCIEDAD ANONIMA");
  assert.equal(hacienda.resumen(d).nombreOvi, "CEIBA SOCIEDAD ANONIMA");
  // cambiar la ficha recalcula la declaración abierta sin volver a Odoo
  const g = hacienda.guardarFicha({ db, companiaId: 1, datos: { factor: null }, quien: "victor", companias });
  assert.equal(g.recalculadas, 1); assert.notEqual(db.declaracion(d.id).paquete.totales.proporcion, 90);
  // carril alterno: un cliente de Odoo sin movimiento en el mes y otro que no está en Odoo
  const csv = "Compañía;Periodo;Ventas 13;Ventas exentas;Compras 13;Compras 2\nCondominio Belén;2026-02;1.500.000;200.000;600.000;100.000\nCeiba;2026-03;100.000;;50.000;\n";
  const prueba = hacienda.importarResumen({ db, texto: csv, quien: "asistente", companias, probar: true });
  assert.equal(prueba.validas, 2); assert.equal(prueba.creadas, 0); assert.deepEqual(prueba.vista.map(v => [v.compania, v.enOdoo, v.ventas, v.compras]), [["Condominio Belén", false, 1700000, 700000], ["Ceiba", true, 100000, 50000]]);
  const imp = hacienda.importarResumen({ db, texto: csv, quien: "asistente", companias });
  assert.equal(imp.creadas, 2, JSON.stringify(imp.errores));
  const belen = db.declaraciones({ periodo: "2026-02", impuesto: "150" }).find(x => x.compania === "Condominio Belén");
  assert.ok(belen.compania_id >= 900000, "cliente externo con id propio"); assert.equal(belen.paquete.extra.fuente, "resumen");
  const cb = Object.fromEntries(belen.paquete.casillas.map(x => [x.id, x.monto]));
  assert.equal(cb.v13, 1500000); assert.equal(cb.d13, 195000); assert.equal(cb.c2, 100000); assert.equal(cb.s2, 2000); assert.equal(cb.vex, 200000);
  assert.equal(db.fichaIva(belen.compania_id).fuente, "resumen");
  // la corrida de Odoo no pisa lo subido a mano
  await corridas.correr("hacienda");
  assert.equal(db.declaraciones({ periodo: "2026-02", impuesto: "150" }).find(x => x.compania === "Condominio Belén").paquete.extra.fuente, "resumen");
  // presentar con lo que dijo el portal: el saldo de la Cuenta Tributaria pasa al libro de saldos (la ficha) y lo que no calza se avisa
  db.decidirDeclaracion(belen.id, "aprobada", "victor", null);
  const pres = hacienda.registrarPresentacion({ db, id: belen.id, cuerpo: { numero: "IVA012026020100…", saldoCuentaTributaria: 0, retenciones: 12000, impuestoPeriodo: belen.paquete.totales.determinado }, quien: "victor" });
  assert.equal(pres.ok, true); assert.ok(pres.avisos.some(a => /Retenciones/.test(a)));
  assert.equal(db.fichaIva(belen.compania_id).saldo_favor, 0); assert.equal(db.fichaIva(belen.compania_id).saldo_confirmado_en, "2026-02");
  assert.equal(db.declaracion(belen.id).presentacion.retenciones, 12000);
  const noAprobada = hacienda.registrarPresentacion({ db, id: d.id, cuerpo: { numero: "x" }, quien: "v" });
  assert.equal(noAprobada.codigo, 409);
  // el listado de fichas junta ficha, último paquete y factor calculado
  const lista = hacienda.fichasConFactor({ db, companias });
  const ceiba = lista.find(x => x.companiaId === 1);
  assert.equal(ceiba.ficha.nombre_ovi, "CEIBA SOCIEDAD ANONIMA"); assert.ok(ceiba.calculado && ceiba.calculado.periodo);
  assert.ok(lista.find(x => x.compania === "Condominio Belén"));
});

test("En diciembre el agente calcula el factor del año siguiente con las ventas del año que cierra", async () => {
  const datos = instancia();
  const dic = { id: 5001, company_id: C1, move_type: "out_invoice", state: "posted", date: "2026-12-05", invoice_date: "2026-12-05", partner_id: [10, "P"], e_key: "5".padEnd(50, "1"), amount_untaxed: 0, reversed_entry_id: false };
  datos["account.move"].push(dic);
  datos["account.move.line"].push({ id: 5002, company_id: C1, move_id: [dic.id, "M"], move_type: "out_invoice", date: dic.date, parent_state: "posted", tax_ids: [1], balance: -100000, tax_line_id: false, account_id: [700, "Ventas"] },
    { id: 5003, company_id: C1, move_id: [dic.id, "M"], move_type: "out_invoice", date: dic.date, parent_state: "posted", tax_ids: [], balance: -13000, tax_line_id: T13V, account_id: [210, "IVA"] });
  const r = await agente.ejecutar({ odoo: new OdooSimulado(datos), cfg: { HACIENDA_MES: "2026-12" }, log: () => {} });
  const p = r.paquetes.find(x => x.impuesto === "150");
  const fs = p.extra.factorSiguiente;
  // ventas 2026: 13 % → 1 000 000 (feb, neto de la nota) + 100 000 (ene) + 100 000 (dic) = 1 100 000… y exentas 200 000 → prorrata ≈ 84,6 %
  assert.equal(fs.anio, "2027"); assert.equal(fs.conVentasDe, "2026"); assert.equal(fs.tipo, "prorrata");
  assert.ok(fs.factor > 80 && fs.factor < 90, String(fs.factor));
  assert.ok(!p.extra.distribucion || p.extra.distribucion.anio === "2025", "la del año anterior (2025) no tiene ventas en el simulado");
});
