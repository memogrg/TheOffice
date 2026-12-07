// Seguridad del servicio: lo remoto sin token no entra; con token, escribir en Odoo desde afuera
// pide sesión personal; límite de intentos; JSON y mismo origen en los POST; cabeceras.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { BaseDeDatos } from "../src/servicio/db.js";
import { crearApi } from "../src/servicio/api.js";
import { avisosDeArranque, Limitador, cabeceras } from "../src/servicio/seguridad.js";

const TOKEN = "un-token-largo-y-al-azar-de-prueba-123456";
async function levantar(cfg) {
  const raiz = mkdtempSync(join(tmpdir(), "seg-"));
  mkdirSync(join(raiz, "data")); mkdirSync(join(raiz, "ui", "app"), { recursive: true });
  writeFileSync(join(raiz, "ui", "app", "index.html"), "<!doctype html><title>x</title>");
  const db = new BaseDeDatos(":memory:");
  const corridas = { enCurso: null, cfg, crearCliente: () => { throw new Error("sin Odoo en esta prueba"); } };
  const srv = crearApi({ db, corridas, cfg, raiz, raizProyecto: raiz, log: () => {} });
  await new Promise(ok => srv.listen(0, "127.0.0.1", ok));
  return { db, srv, url: `http://127.0.0.1:${srv.address().port}` };
}
const REMOTO = { "X-Forwarded-For": "200.1.2.3", "CF-Connecting-IP": "200.1.2.3" };
const json = { "Content-Type": "application/json" };

test("Sin SERVICIO_TOKEN: local entra, remoto (túnel) no", async () => {
  const { srv, url } = await levantar({});
  try {
    assert.equal((await fetch(url + "/api/auditoria")).status, 200);
    const r = await fetch(url + "/api/auditoria", { headers: REMOTO });
    assert.equal(r.status, 403);
    assert.match((await r.json()).error, /SERVICIO_TOKEN/);
    assert.equal((await fetch(url + "/", { headers: REMOTO })).status, 403, "ni la página");
  } finally { srv.close(); }
});

test("Con token: remoto necesita token; escribir en Odoo desde afuera pide sesión personal", async () => {
  const { db, srv, url } = await levantar({ SERVICIO_TOKEN: TOKEN, PERMITIR_ESCRITURA_ASIENTOS: "si" });
  try {
    assert.equal((await fetch(url + "/api/auditoria", { headers: REMOTO })).status, 401);
    const conToken = { ...REMOTO, ...json, Authorization: `Bearer ${TOKEN}` };
    assert.equal((await fetch(url + "/api/auditoria", { headers: conToken })).status, 200);
    // aplicar un asiento desde afuera solo con el token: no
    let r = await fetch(url + "/api/asientos/1/aplicar", { method: "POST", headers: conToken, body: "{}" });
    assert.equal(r.status, 403);
    assert.match((await r.json()).error, /enlace personal/);
    assert.ok(db.auditoria(10).some(a => a.accion === "rechazado"), "queda en la auditoría");
    // con sesión de un contable: pasa el control (y responde que no existe el asiento)
    const u = db.crearUsuario({ correo: "victor@ejemplo.cr", nombre: "Victor", rol: "contable" });
    const id = "sesion-de-prueba";
    db.crearSesion(createHash("sha256").update(id).digest("hex"), u.id);
    r = await fetch(url + "/api/asientos/1/aplicar", { method: "POST", headers: { ...REMOTO, ...json, Cookie: `sesion_iasima=${id}` }, body: "{}" });
    assert.equal(r.status, 404);
    // localmente (en la PC del servicio) el token alcanza
    r = await fetch(url + "/api/asientos/1/aplicar", { method: "POST", headers: { ...json, Authorization: `Bearer ${TOKEN}` }, body: "{}" });
    assert.equal(r.status, 404);
  } finally { srv.close(); }
});

test("Intentos, JSON, origen y cabeceras", async () => {
  const { srv, url } = await levantar({ SERVICIO_TOKEN: TOKEN });
  try {
    for (let i = 0; i < 10; i++) assert.equal((await fetch(url + "/api/entrar", { method: "POST", headers: { ...REMOTO, ...json }, body: JSON.stringify({ token: "malo" + i }) })).status, 401);
    const bloqueado = await fetch(url + "/api/entrar", { method: "POST", headers: { ...REMOTO, ...json }, body: JSON.stringify({ token: TOKEN }) });
    assert.equal(bloqueado.status, 429, "ni con el token correcto mientras dure el bloqueo");
    assert.equal((await fetch(url + "/api/entrar", { method: "POST", headers: json, body: JSON.stringify({ token: TOKEN }) })).status, 200, "otra IP (esta PC) no está bloqueada");

    const formulario = await fetch(url + "/api/salir", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: `Bearer ${TOKEN}` }, body: "a=1" });
    assert.equal(formulario.status, 415);
    const ajeno = await fetch(url + "/api/salir", { method: "POST", headers: { ...json, Origin: "https://malo.example", Cookie: "oficina_iasima=x" }, body: "{}" });
    assert.equal(ajeno.status, 403);

    const r = await fetch(url + "/");
    assert.equal(r.headers.get("x-frame-options"), "DENY");
    assert.equal(r.headers.get("referrer-policy"), "no-referrer");
    assert.match(r.headers.get("content-security-policy"), /frame-ancestors 'none'/);
    const entrar = await fetch(url + "/api/entrar", { method: "POST", headers: json, body: JSON.stringify({ token: TOKEN }) });
    assert.match(entrar.headers.get("set-cookie"), /HttpOnly; SameSite=Strict/);
  } finally { srv.close(); }
});

test("Avisos al arrancar y limitador", () => {
  assert.match(avisosDeArranque({}).join(), /SERVICIO_TOKEN/);
  assert.match(avisosDeArranque({ SERVICIO_TOKEN: "corto" }).join(), /menos de 24/);
  assert.match(avisosDeArranque({ SERVICIO_TOKEN: TOKEN, ODOO_USER: "admin", PERMITIR_ESCRITURA_ASIENTOS: "si" }).join(), /usuario admin/);
  assert.deepEqual(avisosDeArranque({ SERVICIO_TOKEN: TOKEN, ODOO_USER: "oficina@iasima.cr", PERMITIR_ESCRITURA_ASIENTOS: "si" }), []);
  const l = new Limitador({ maximo: 2, ventanaMs: 1000 });
  l.fallo("a", 0); l.fallo("a", 10);
  assert.equal(l.bloqueado("a", 20), true);
  assert.equal(l.bloqueado("a", 2000), false, "la ventana vence");
});

test("la oficina 2D solo se puede enmarcar desde la propia app", () => {
  const normal = cabeceras({}, { html: true });
  assert.equal(normal["X-Frame-Options"], "DENY");
  assert.match(normal["Content-Security-Policy"], /frame-ancestors 'none'/);
  const oficina = cabeceras({}, { html: true, marcoPropio: true });
  assert.equal(oficina["X-Frame-Options"], "SAMEORIGIN");
  assert.match(oficina["Content-Security-Policy"], /frame-ancestors 'self'/);
  assert.doesNotMatch(oficina["Content-Security-Policy"], /frame-ancestors 'none'/);
});

test("Primera vez: con el token se crea el primer contable con su contraseña y queda dentro; después el token ya no sirve para personas", async () => {
  const { db, srv, url } = await levantar({ SERVICIO_TOKEN: TOKEN });
  try {
    // sin usuarios, la pantalla de entrada dice que no hay contables con clave
    const sin = await fetch(url + "/api/auditoria", { headers: REMOTO });
    assert.equal(sin.status, 401); assert.equal((await sin.json()).conClaves, false);
    const malo = await fetch(url + "/api/acceso/primero", { method: "POST", headers: { ...REMOTO, ...json }, body: JSON.stringify({ token: "otro", correo: "ana@firma.cr", nombre: "Ana", clave: "una-clave-larga" }) });
    assert.equal(malo.status, 401);
    const corta = await fetch(url + "/api/acceso/primero", { method: "POST", headers: { ...REMOTO, ...json }, body: JSON.stringify({ token: TOKEN, correo: "ana@firma.cr", nombre: "Ana", clave: "corta" }) });
    assert.equal(corta.status, 400); assert.match((await corta.json()).error, /10 caracteres/);
    assert.equal(db.usuarios().length, 0, "nada se creó con token malo ni clave corta");
    const ok = await fetch(url + "/api/acceso/primero", { method: "POST", headers: { ...REMOTO, ...json }, body: JSON.stringify({ token: TOKEN, correo: "ana@firma.cr", nombre: "Ana", clave: "una-clave-larga" }) });
    assert.equal(ok.status, 200);
    const j = await ok.json(); assert.equal(j.usuario.rol, "contable");
    const cookie = String(ok.headers.get("set-cookie")).split(";")[0];
    assert.match(cookie, /^sesion_/);
    const est = await (await fetch(url + "/api/estado", { headers: { ...REMOTO, Cookie: cookie } })).json();
    assert.equal(est.usuario.correo, "ana@firma.cr"); assert.equal(est.usuario.claveTemporal, false, "la contraseña es la suya, no temporal");
    // ya hay contable con clave: el primer alta se cierra, y la pantalla de entrada lo sabe
    const otra = await fetch(url + "/api/acceso/primero", { method: "POST", headers: { ...REMOTO, ...json }, body: JSON.stringify({ token: TOKEN, correo: "x@firma.cr", nombre: "X", clave: "una-clave-larga" }) });
    assert.equal(otra.status, 409);
    assert.equal((await (await fetch(url + "/api/auditoria", { headers: REMOTO })).json()).conClaves, true);
    // y con contraseña entra
    const conClave = await fetch(url + "/api/acceso/clave", { method: "POST", headers: { ...REMOTO, ...json }, body: JSON.stringify({ correo: "ana@firma.cr", clave: "una-clave-larga" }) });
    assert.equal(conClave.status, 200);
  } finally { srv.close(); }
});

test("Token personal: cada contable crea el suyo con su sesión, el plugin entra con él a su nombre, no escribe en Odoo, se revoca; sin SERVICIO_TOKEN lo remoto funciona con usuarios", async () => {
  const { db, srv, url } = await levantar({ SERVICIO_TOKEN: TOKEN, PERMITIR_ESCRITURA_ASIENTOS: "si" });
  try {
    const ana = db.crearUsuario({ correo: "ana@firma.cr", nombre: "Ana", rol: "contable", quien: "prueba" }); db.ponerClave(ana.id, "una-clave-larga");
    const entrar = await fetch(url + "/api/acceso/clave", { method: "POST", headers: { ...REMOTO, ...json }, body: JSON.stringify({ correo: "ana@firma.cr", clave: "una-clave-larga" }) });
    const sesion = String(entrar.headers.get("set-cookie")).split(";")[0];
    // con el token del servicio no se crean tokens personales
    const conServicio = await fetch(url + "/api/acceso/tokens", { method: "POST", headers: { ...REMOTO, ...json, Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ nombre: "x" }) });
    assert.equal(conServicio.status, 400);
    const creado = await fetch(url + "/api/acceso/tokens", { method: "POST", headers: { ...REMOTO, ...json, Cookie: sesion }, body: JSON.stringify({ nombre: "plugin en mi PC" }) });
    assert.equal(creado.status, 200);
    const { token, id } = await creado.json();
    assert.match(token, /^ofi_[A-Za-z0-9_-]{30,}$/);
    // el plugin entra con él: es Ana, no «anónimo», y queda visto a su nombre
    const est = await fetch(url + "/api/estado", { headers: { ...REMOTO, Authorization: `Bearer ${token}`, "X-Plugin": "oficina-hacienda/9.9.9", "X-Quien": "otro nombre" } });
    assert.equal(est.status, 200);
    const e = await est.json(); assert.equal(e.usuario.correo, "ana@firma.cr");
    const e2 = await (await fetch(url + "/api/estado", { headers: { ...REMOTO, Authorization: `Bearer ${token}`, "X-Plugin": "oficina-hacienda/9.9.9", "X-Quien": "otro nombre" } })).json();
    assert.match(e2.plugin.visto.quien, /Ana <ana@firma.cr>/, "el plugin queda visto con el nombre verificado, no con X-Quien");
    // con token personal no se crean más tokens ni se escribe en Odoo desde afuera
    assert.equal((await fetch(url + "/api/acceso/tokens", { method: "POST", headers: { ...REMOTO, ...json, Authorization: `Bearer ${token}` }, body: "{}" })).status, 400);
    const escribir = await fetch(url + "/api/asientos/1/aplicar", { method: "POST", headers: { ...REMOTO, ...json, Authorization: `Bearer ${token}` }, body: "{}" });
    assert.equal(escribir.status, 403); assert.match((await escribir.json()).error, /enlace personal|sesión|navegador/i);
    // token inventado: 401 y cuenta como intento fallido
    assert.equal((await fetch(url + "/api/estado", { headers: { ...REMOTO, Authorization: "Bearer ofi_inventado" } })).status, 401);
    // la lista y la revocación
    const lista = await (await fetch(url + "/api/acceso/tokens", { headers: { ...REMOTO, Cookie: sesion } })).json();
    assert.equal(lista.length, 1); assert.equal(lista[0].nombre, "plugin en mi PC"); assert.ok(lista[0].ultimo_uso);
    assert.equal((await fetch(url + `/api/acceso/tokens/${id}/revocar`, { method: "POST", headers: { ...REMOTO, ...json, Cookie: sesion }, body: "{}" })).status, 200);
    assert.equal((await fetch(url + "/api/estado", { headers: { ...REMOTO, Authorization: `Bearer ${token}` } })).status, 401, "revocado no entra");
  } finally { srv.close(); }
  // Sin SERVICIO_TOKEN pero con usuarios: lo remoto pide entrar (401), no se rechaza (403); con contraseña entra
  const dos = await levantar({});
  try {
    const u = dos.db.crearUsuario({ correo: "ana@firma.cr", nombre: "Ana", rol: "contable", quien: "prueba" }); dos.db.ponerClave(u.id, "una-clave-larga");
    const r = await fetch(dos.url + "/api/estado", { headers: REMOTO });
    assert.equal(r.status, 401); assert.equal((await r.json()).entrar, true);
    const entrar = await fetch(dos.url + "/api/acceso/clave", { method: "POST", headers: { ...REMOTO, ...json }, body: JSON.stringify({ correo: "ana@firma.cr", clave: "una-clave-larga" }) });
    assert.equal(entrar.status, 200);
    const sesion = String(entrar.headers.get("set-cookie")).split(";")[0];
    assert.equal((await fetch(dos.url + "/api/estado", { headers: { ...REMOTO, Cookie: sesion } })).status, 200);
    // en esta PC, sin token y con usuarios, también hay que entrar
    assert.equal((await fetch(dos.url + "/api/estado")).status, 401);
  } finally { dos.srv.close(); }
});

test("Contable de arranque: ADMIN_CORREO crea el contable con contraseña temporal; con contraseña ya puesta no se toca", () => {
  const db = new BaseDeDatos(":memory:");
  const a = db.asegurarContable({ correo: "Admin@Firma.cr", nombre: "Admin", clave: "corta" });
  assert.equal(a.creado, true); assert.equal(a.claveDeVariable, false); assert.match(a.claveTemporal, /^.{12,}$/, "clave corta: se genera una temporal");
  assert.ok(db.verificarClave("admin@firma.cr", a.claveTemporal)); assert.equal(db.usuarioPorCorreo("admin@firma.cr").clave_temporal, 1);
  db.cambiarClave(db.usuarioPorCorreo("admin@firma.cr").id, a.claveTemporal, "mi-clave-definitiva", "admin");
  const b = db.asegurarContable({ correo: "admin@firma.cr", clave: "otra-clave-larga" });
  assert.equal(b.creado, false); assert.ok(db.verificarClave("admin@firma.cr", "mi-clave-definitiva"), "no pisa la contraseña que la persona ya se puso");
  const c = db.asegurarContable({ correo: "otro@firma.cr", clave: "clave-de-variable" });
  assert.equal(c.claveDeVariable, true); assert.equal(c.claveTemporal, null); assert.ok(db.verificarClave("otro@firma.cr", "clave-de-variable"));
  assert.equal(db.usuarioPorCorreo("otro@firma.cr").clave_temporal, 1, "la de la variable también es temporal: se cambia al entrar");
});
