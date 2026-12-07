// La API del servicio. node:http, sin framework: una tabla de rutas y JSON.
//
// Seguridad en esta fase: si SERVICIO_TOKEN está configurado (global o por inquilino), TODA
// petición a ese inquilino —lectura incluida— tiene que traer el token: como cabecera
// Authorization: Bearer <token>, o como cookie puesta por POST /api/entrar {token}. La app web
// pide el token una vez y lo guarda en cookie; la oficina 2D funciona con esa misma cookie.
// Quién decide se toma de la cabecera X-Quien (o del cuerpo, campo "quien"). El login por
// enlace mágico para receptores viene después; la API ya deja todo auditado con nombre.
import { createHmac, createHash, timingSafeEqual, randomBytes } from "node:crypto";
import { enviarCorreo } from "../mailer.js";
import { createServer } from "node:http";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, extname, normalize, sep } from "node:path";

const TIPOS = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png" };

import { resolverInquilino, marcaDe, validarAmbiente, leerAmbientes, guardarAmbientes, inquilinoDeAmbiente } from "./inquilinos.js";
import { Odoo } from "../odoo.js";
import { empaquetarPlugin, versionPlugin, NOMBRE_ARCHIVO } from "./plugin.js";
import { generarOficina } from "../oficina.js";
import { proponerRegla } from "./reglas.js";
import * as asientos from "./asientos.js";
import { saludOdoo } from "./salud.js";
import { conexiones } from "./conexiones.js";
import { esRemota, ipDe, Limitador, cabeceras, origenAjeno, esJSON, RUTAS_CON_SESION } from "./seguridad.js";
import * as cambios from "./cambios.js";
import * as diferidosSrv from "./diferidos.js";
import * as extractosSrv from "./extractos.js";
import * as comprobantesSrv from "./comprobantes.js";
import * as autonomia from "./autonomia.js";
import * as hacienda from "./hacienda.js";
import * as activosSrv from "./activos.js";
import * as cierreMes from "./cierreMes.js";
import { avance, calendario } from "../lib/diferidos.js";
import { canonizarCorreo, dominiosEquivalentes } from "../lib/correo.js";

// Un contexto por inquilino: { inquilino, db, corridas, programador, director, cfg, raiz }.
// Por compatibilidad también se acepta un solo contexto suelto (un inquilino "iasima").
export function crearApi(opciones) {
  const { contextos, raizProyecto, log = () => {}, agregarAmbiente = null } = normalizar(opciones);
  // La lista viva: un ambiente agregado desde la app entra sin reiniciar.
  const inquilinos = () => contextos.map(c => c.inquilino);
  const rutas = [];
  // Cada manejador recibe (q, params, cuerpo, quien, ctx) donde ctx es el contexto del inquilino.
  const ruta = (metodo, patron, fn, roles = ["contable"]) => rutas.push({ metodo, re: new RegExp("^" + patron.replace(/:(\w+)/g, "(?<$1>[^/]+)") + "$"), fn, roles });
  const AMBOS = ["contable", "receptor"];
  // Un receptor solo ve lo suyo: sus casos (por su correo) y los correos dirigidos a él.
  const esReceptor = ctx => ctx.usuario?.rol === "receptor";
  // El buzón del receptor, con el dominio canónico si hubo cambio de dominio (RECEPTORES_DOMINIOS):
  // quien entra con su correo nuevo ve también lo que llegó a la dirección vieja, y al revés.
  const buzon = ctx => canonizarCorreo(ctx.usuario?.correo, dominiosEquivalentes(ctx.cfg.RECEPTORES_DOMINIOS));

  // --- estado general
  ruta("GET", "/api/estado", (q, p, c, quien, ctx) => esReceptor(ctx) ? estadoReceptor(ctx) : ({
    ahora: new Date().toISOString(),
    usuario: ctx.usuario ? { correo: ctx.usuario.correo, nombre: ctx.usuario.nombre, rol: ctx.usuario.rol, claveTemporal: Boolean(ctx.usuario.clave_temporal) } : { rol: "contable", porToken: true },
    inquilino: marcaDe(ctx.inquilino), prefijo: ctx.prefijo || "", inquilinos: inquilinos().length,
    odoo: ctx.cfg.ODOO_SIMULADO ? { simulado: ctx.cfg.ODOO_SIMULADO } : { url: ctx.cfg.ODOO_URL, db: ctx.cfg.ODOO_DB },
    escrituraPermitida: String(ctx.cfg.PERMITIR_ESCRITURA || "").toLowerCase() === "si",
    acceso: { remota: ctx.remota === true, token: Boolean(ctx.cfg.SERVICIO_TOKEN), sesion: Boolean(ctx.usuario) },
    escrituraAsientos: asientos.escrituraAsientos(ctx.cfg), escrituraCuentas: cambios.escrituraCuentas(ctx.cfg), publicarAsientos: String(ctx.cfg.ASIENTOS_PUBLICAR || "").toLowerCase() === "si",
    smtp: Boolean(ctx.cfg.SMTP_HOST && ctx.cfg.SMTP_USER),
    correoEnsayo: String(ctx.cfg.CORREO_PRUEBA || "").trim() || null,
    enCurso: ctx.corridas.enCurso,
    salud: saludOdoo(ctx.db),
    plugin: { version: versionPlugin(raizProyecto), descarga: `${ctx.prefijo || ""}/api/plugin/${NOMBRE_ARCHIVO}`, visto: ctx.pluginVisto || null },
    programador: ctx.programador ? { plan: ctx.programador.describir(), ultimoTick: ctx.programador.ultimoTick, ultimoFallo: ctx.programador.ultimoFallo } : null,
    director: ctx.director ? { modo: ctx.director.disponible ? "llm" : "palabras", modelo: ctx.director.disponible ? ctx.director.modelo : null, avisoModelo: ctx.director.avisoModelo || null } : null,
    ultimas: Object.fromEntries(["recepcion", "comunicacion", "conciliacion", "cuentas", "diagnostico", "recurrentes", "bancos", "documentos", "cierre", "estados", "cambiario", "diferidos", "depreciacion", "cartera", "datos", "extractos", "hacienda", "controles"].map(a => {
      const u = ctx.db.ultimaCorridaResumen(a);
      return [a, u ? { id: u.id, inicio: u.inicio, fin: u.fin, totales: u.totales, alertas: u.alertas, compania: u.compania, modo: u.modo } : null];
    })),
    casos: ctx.db.resumenCasos(),
    pendientes: {
      propuestas: ctx.db.propuestas({ estado: "propuesta" }).length,
      aprobadas: ctx.db.propuestas({ estado: "aprobada" }).length,
      correos: ctx.db.correos({ estado: "borrador" }).length,
      correosAprobados: ctx.db.correos({ estado: "aprobado" }).length,
      reglas: ctx.db.reglas().length,
      asientos: ctx.db.asientos({ estado: "propuesta" }).length,
      asientosAprobados: ctx.db.asientos({ estado: "aprobada" }).length,
      cambios: ctx.db.cambios({ estado: "propuesta" }).length,
      consultas: ctx.db.consultas().length
    }
  }), AMBOS);
  function estadoReceptor(ctx) {
    const u = ctx.usuario;
    const abiertos = ctx.db.casos({ receptor: buzon(ctx), seguimiento: "abierto", limite: 5000 });
    const porCia = {};
    for (const c of abiertos) { const k = c.compania_id; porCia[k] = porCia[k] || { compania_id: k, compania: c.compania, afuera: 0, adentro: 0, total: 0 }; porCia[k][c.frente]++; porCia[k].total++; }
    const rec = ctx.db.ultimaCorridaResumen("recepcion");
    return {
      ahora: new Date().toISOString(), usuario: { correo: u.correo, nombre: u.nombre, rol: u.rol },
      inquilino: marcaDe(ctx.inquilino), prefijo: ctx.prefijo || "", inquilinos: inquilinos().length,
      ultimaRecepcion: rec ? rec.fin : null,
      casos: { afuera: abiertos.filter(c => c.frente === "afuera").length, adentro: abiertos.filter(c => c.frente === "adentro").length,
        resueltos: ctx.db.casos({ receptor: buzon(ctx), seguimiento: "resuelto", limite: 5000 }).length, porCompania: Object.values(porCia).sort((a, b) => b.total - a.total) },
      correos: ctx.db.correos({ estado: "todos" }).filter(c => c.para === buzon(ctx) && ["aprobado", "enviado"].includes(c.estado)).length
    };
  }

  // --- corridas
  ruta("GET", "/api/corridas", (q, p, c, quien, ctx) => ctx.db.corridas({ agente: q.agente || null, limite: Number(q.limite || 50) }));
  ruta("GET", "/api/corridas/:id", (q, p, c, quien, ctx) => ctx.db.corrida(Number(p.id)) || error(404, "No existe esa corrida."));
  ruta("POST", "/api/corridas/:agente", async (q, p, cuerpo, quien, ctx) => {
    const args = [];
    if (cuerpo.empresa) args.push(`--empresa=${cuerpo.empresa}`);
    if (cuerpo.revisarTodo) args.push("--revisar-todo");
    // Nunca --aplicar ni --enviar por aquí: eso pasa por la cola de aprobaciones.
    const { corridaId, resumen, resultado } = await ctx.corridas.correr(p.agente, args, { quienPide: quien });
    return { corridaId, resumen, totales: resultado.totales, alertas: resultado.alertas };
  });

  // --- casos (lo que Recepción encontró, por receptor y compañía)
  ruta("GET", "/api/casos", (q, p, c, quien, ctx) => ctx.db.casos({ receptor: esReceptor(ctx) ? buzon(ctx) : (q.receptor || null), companiaId: q.compania ? Number(q.compania) : null,
    frente: q.frente || null, seguimiento: q.seguimiento || "abierto", limite: Number(q.limite || 500) }), AMBOS);
  const casoPropio = (ctx, id) => !esReceptor(ctx) || ctx.db.casos({ receptor: buzon(ctx), seguimiento: "todos", limite: 10000 }).some(c => c.id === id);
  ruta("POST", "/api/casos/:id/resolver", (q, p, cuerpo, quien, ctx) => casoPropio(ctx, Number(p.id)) ? ({ ok: ctx.db.resolverCaso(Number(p.id), quien, cuerpo.nota || null) }) : error(403, "Ese caso no es suyo."), AMBOS);
  ruta("POST", "/api/casos/:id/reabrir", (q, p, cuerpo, quien, ctx) => casoPropio(ctx, Number(p.id)) ? ({ ok: ctx.db.reabrirCaso(Number(p.id), quien) }) : error(403, "Ese caso no es suyo."), AMBOS);

  // --- propuestas de Cuentas
  ruta("GET", "/api/propuestas", (q, p, c, quien, ctx) => ctx.db.propuestas({ estado: q.estado || "propuesta", companiaId: q.compania ? Number(q.compania) : null }));
  ruta("POST", "/api/propuestas/:id/aprobar", (q, p, cuerpo, quien, ctx) => ({ ok: ctx.db.decidirPropuesta(Number(p.id), "aprobada", quien, cuerpo.motivo || null) }));
  ruta("POST", "/api/propuestas/:id/rechazar", (q, p, cuerpo, quien, ctx) => ({ ok: ctx.db.decidirPropuesta(Number(p.id), "rechazada", quien, cuerpo.motivo || null) }));
  ruta("POST", "/api/propuestas/aplicar", async (q, p, cuerpo, quien, ctx) => {
    if (!cuerpo.compania) return error(400, "Falta la compañía (compania).");
    return ctx.corridas.aplicarAprobadas(Number(cuerpo.compania), { quienPide: quien });
  });

  // --- hallazgos de la fase 3A: el resultado completo de la última corrida de cada agente de lectura
  ruta("GET", "/api/hallazgos/:agente", (q, p, c, quien, ctx) => {
    if (!["diagnostico", "recurrentes", "bancos", "documentos", "cierre", "estados", "cambiario", "diferidos", "depreciacion", "cartera", "datos", "extractos", "hacienda", "controles"].includes(p.agente)) return error(404, "No existe ese agente.");
    const u = ctx.db.ultimaCorrida(p.agente), fallo = ctx.db.ultimoFallo(p.agente);   // el fallo solo si es más nuevo que la última buena
    return { ...(u ? { corrida: u.id, inicio: u.inicio, fin: u.fin, ...u.resultado } : { corrida: null }), ultimoFallo: fallo };
  });

  // --- consultas al contador (lo que Cuentas no cierra solo, según la guía de clasificación)
  ruta("GET", "/api/consultas", (q, p, c, quien, ctx) => ctx.db.consultas({ estado: q.estado || "abierta", companiaId: q.compania ? Number(q.compania) : null }));
  ruta("POST", "/api/consultas/:id/descartar", (q, p, cuerpo, quien, ctx) => ({ ok: ctx.db.cerrarConsulta(Number(p.id), "descartada", quien, cuerpo.nota || null) }));
  // Resolver una consulta = dejar el criterio como regla propia del cliente (principio 7 de la guía).
  // La consulta sigue abierta hasta que la regla se aprueba y Cuentas deja de levantarla.
  ruta("POST", "/api/consultas/:id/regla", async (q, p, cuerpo, quien, ctx) => {
    const k = ctx.db.consulta(Number(p.id));
    if (!k) return error(404, "No existe esa consulta.");
    const porProveedor = cuerpo.alcance === "proveedor", porNaturaleza = cuerpo.alcance === "naturaleza";
    if (porProveedor && !k.proveedor_id) return error(400, "Esa línea no tiene proveedor identificado; use una regla por artículo.");
    if (porNaturaleza && !k.naturaleza) return error(400, "Esa línea no tiene una naturaleza reconocida; use una regla por artículo o por proveedor.");
    const codigo = String(cuerpo.codigo || "").trim() || String(k.sugerida || "").split(" ")[0];
    if (!codigo) return error(400, "Falta la cuenta (codigo).");
    const r = await proponerRegla({ corridas: ctx.corridas, db: ctx.db, compania: k.compania_id, codigo,
      proveedorId: porProveedor ? k.proveedor_id : null, articulos: porProveedor || porNaturaleza ? [] : [k.articulo], naturaleza: porNaturaleza ? k.naturaleza : null,
      motivo: cuerpo.motivo || `Consulta #${k.id}: ${k.motivo || ""}`.slice(0, 300), factura: k.factura_id, propuso: quien });
    if (r.error) return error(400, r.error + (r.parecidas?.length ? ` Parecidas: ${r.parecidas.join(", ")}` : ""));
    ctx.db.anotarConsulta(k.id, `regla #${r.propuestas.map(x => x.id).join(", #")} propuesta por ${quien}`);
    return r;
  });

  // --- reglas contables dictadas en el chat (propuestas por el Director, aprobadas por un contable)
  ruta("GET", "/api/reglas", (q, p, c, quien, ctx) => ctx.db.reglas({ estado: q.estado || "propuesta" }));
  // Las reglas duras de la firma (data/reglas-firma.md): la copia del inquilino si la editaron, si no la del repo.
  // Las lee el Director en cada turno y el plugin se las lleva al Claude de quien declara.
  ruta("GET", "/api/reglas-firma", (q, p, c, quien, ctx) => {
    for (const r of [join(ctx.raiz, "data", "reglas-firma.md"), join(raizProyecto, "data", "reglas-firma.md")]) {
      if (existsSync(r)) return { fuente: r === join(ctx.raiz, "data", "reglas-firma.md") ? "inquilino" : "repo", texto: readFileSync(r, "utf8").slice(0, 16_000) };
    }
    return { fuente: null, texto: "" };
  });
  ruta("POST", "/api/reglas/:id/rechazar", (q, p, cuerpo, quien, ctx) => ({ ok: ctx.db.decidirRegla(Number(p.id), "rechazada", quien) }));
  ruta("POST", "/api/reglas/:id/aprobar", async (q, p, cuerpo, quien, ctx) => {
    const r = ctx.db.regla(Number(p.id));
    if (!r) return error(404, "No existe esa regla.");
    if (r.estado !== "propuesta") return error(409, `La regla ya está ${r.estado}.`);
    // 1) se escribe en data/reglas.json del inquilino: desde aquí manda sobre el catálogo
    const rutaReglas = join(ctx.raiz, "data", "reglas.json");
    const archivo = existsSync(rutaReglas) ? JSON.parse(readFileSync(rutaReglas, "utf8")) : { reglas: [] };
    archivo.reglas = archivo.reglas || [];
    archivo.reglas.push({ ...(r.articulo ? { articulo: r.articulo } : r.naturaleza ? { naturaleza: r.naturaleza } : { proveedorId: r.proveedor_id, proveedor: r.proveedor }),
      codigo: r.codigo, cuenta: r.cuenta, alcance: r.compania || "todas", decidio: quien, fecha: new Date().toISOString().slice(0, 10),
      motivo: r.motivo || "", origen: `regla propuesta #${r.id} (${r.propuso})` });
    writeFileSync(rutaReglas, JSON.stringify(archivo, null, 2) + "\n");
    ctx.db.decidirRegla(r.id, "aprobada", quien);
    // 2) Cuentas revisa de nuevo esa compañía (todas sus facturas, no solo las nuevas) y deja las
    //    líneas afectadas como propuestas. Si falla, la regla queda igual guardada.
    if (!r.compania_id) return { ok: true, regla: r.id, mensaje: "Regla guardada para todas las compañías. Corra Cuentas en cada una para ver las líneas afectadas." };
    try {
      const { corridaId, resultado } = await ctx.corridas.correr("cuentas", [`--empresa=${r.compania_id}`, "--revisar-todo"], { quienPide: quien });
      ctx.db.marcarCorridaRegla(r.id, corridaId);
      const afectadas = (resultado.propuestas || []).filter(x => String(x.cuentaNueva || "").startsWith(r.codigo)).length;
      return { ok: true, regla: r.id, corridaId, propuestas: afectadas, mensaje: `Regla guardada. Cuentas propuso ${afectadas} líneas a ${r.codigo}; están en Aprobaciones para decidir.` };
    } catch (e) {
      return { ok: true, regla: r.id, mensaje: `Regla guardada, pero Cuentas no pudo correr ahora: ${e.message}. Córralo desde el Tablero.` };
    }
  });

  // --- asientos propuestos (fase 3B): Cierre o el Director los proponen; un contable decide
  ruta("GET", "/api/asientos", (q, p, c, quien, ctx) => ctx.db.asientos({ estado: q.estado || "abiertos", companiaId: q.compania ? Number(q.compania) : null }));
  ruta("GET", "/api/asientos/:id/opciones", async (q, p, c, quien, ctx) => {
    const a = ctx.db.asiento(Number(p.id));
    if (!a) return error(404, "No existe ese asiento.");
    return asientos.opciones({ corridas: ctx.corridas, companiaId: a.compania_id });
  });
  // Elegir el banco de la contrapartida (y con él, el diario) o cambiar la fecha.
  ruta("POST", "/api/asientos/:id/editar", async (q, p, cuerpo, quien, ctx) => {
    const a = ctx.db.asiento(Number(p.id));
    if (!a) return error(404, "No existe ese asiento.");
    if (a.estado !== "propuesta") return error(409, `El asiento ya está ${a.estado}.`);
    const cambios = {};
    if (cuerpo.fecha) { if (!/^\d{4}-\d{2}-\d{2}$/.test(cuerpo.fecha)) return error(400, "Fecha inválida (AAAA-MM-DD)."); cambios.fecha = cuerpo.fecha; }
    if (cuerpo.diarioId) {
      const d = (await asientos.opciones({ corridas: ctx.corridas, companiaId: a.compania_id })).find(x => x.id === Number(cuerpo.diarioId));
      if (!d) return error(400, "Ese diario no es de la compañía.");
      cambios.diarioId = d.id; cambios.diario = d.nombre;
      // un pago: el banco del diario elegido pasa a la contrapartida
      if (d.cuentaId && ["bank", "cash"].includes(d.tipo) && a.lineas.some(l => l.rol === "contrapartida"))
        cambios.lineas = a.lineas.map(l => l.rol === "contrapartida" ? { ...l, cuentaId: d.cuentaId, cuenta: d.cuenta, editada: true, fuente: `elegido por ${quien}` } : l);
    }
    // cuentas por código para las líneas que no la tienen (o las de contrapartida), en el plan de esa compañía
    if (Array.isArray(cuerpo.cuentas) && cuerpo.cuentas.length) {
      const r = await asientos.cuentasPorCodigo({ corridas: ctx.corridas, companiaId: a.compania_id, codigos: cuerpo.cuentas.map(c => c.codigo) });
      const lineas = (cambios.lineas || a.lineas).map(l => ({ ...l }));
      for (const c of cuerpo.cuentas) {
        const l = lineas[Number(c.indice)];
        if (!l || (l.cuentaId && !/^contrapartida/.test(l.rol || ""))) return error(400, `La línea ${Number(c.indice) + 1} no se puede cambiar aquí.`);
        const cta = r.get(String(c.codigo).trim());
        if (!cta) return error(400, `La cuenta ${c.codigo} no existe (o está obsoleta) en el plan de ${a.compania}.`);
        Object.assign(l, { cuentaId: cta.id, cuenta: `${cta.code} ${cta.name}`, editada: true, fuente: `elegida por ${quien}` });
      }
      cambios.lineas = lineas;
    }
    if (!Object.keys(cambios).length) return error(400, "Nada que cambiar (fecha, diarioId o cuentas).");
    ctx.db.editarAsiento(a.id, cambios, quien);
    return ctx.db.asiento(a.id);
  });
  ruta("POST", "/api/asientos/:id/aprobar", async (q, p, cuerpo, quien, ctx) => {
    const a = ctx.db.asiento(Number(p.id));
    if (!a) return error(404, "No existe ese asiento.");
    if (a.estado !== "propuesta") return error(409, `El asiento ya está ${a.estado}.`);
    const forma = asientos.revisarForma(a);
    if (forma.errores.length) return error(400, forma.errores.join(" "));
    let v = { ok: true, errores: [], avisos: [] };
    try { v = await asientos.validar(ctx.corridas.crearCliente({ meta: { escribe: false } }), a, { db: ctx.db }); }
    catch (e) { v.avisos.push(`No se pudo validar contra Odoo ahora: ${e.message}`); }
    if (!v.ok) return error(400, "No se puede aprobar: " + v.errores.join(" "));
    ctx.db.decidirAsiento(a.id, "aprobada", quien, cuerpo.nota || null);
    return { ok: true, avisos: v.avisos, mensaje: asientos.escrituraAsientos(ctx.cfg) ? "Aprobado. Ya se puede crear en Odoo." : "Aprobado. Crearlo en Odoo requiere PERMITIR_ESCRITURA_ASIENTOS=si." };
  });
  ruta("POST", "/api/asientos/:id/rechazar", (q, p, cuerpo, quien, ctx) => ({ ok: ctx.db.decidirAsiento(Number(p.id), "rechazada", quien, cuerpo.motivo || null) }));
  ruta("POST", "/api/asientos/:id/aplicar", async (q, p, cuerpo, quien, ctx) => {
    const r = await asientos.aplicar({ corridas: ctx.corridas, db: ctx.db, id: p.id, quien });
    return r.error ? error(r.codigo || 400, r.error) : r;
  });

  // --- cambios masivos al plan de cuentas (objetivo 5)
  ruta("GET", "/api/cambios", (q, p, c, quien, ctx) => ctx.db.cambios({ estado: q.estado || "abiertos" }));
  ruta("POST", "/api/cambios", async (q, p, cuerpo, quien, ctx) => {
    const r = await cambios.proponer({ corridas: ctx.corridas, db: ctx.db, instruccion: cuerpo, propuso: quien });
    return r.error ? error(400, r.error) : r;
  });
  ruta("POST", "/api/cambios/:id/incluir", (q, p, cuerpo, quien, ctx) => ({ ok: ctx.db.incluirEnCambio(Number(p.id), Number(cuerpo.compania), cuerpo.incluido !== false, quien) }));
  ruta("POST", "/api/cambios/:id/aprobar", (q, p, cuerpo, quien, ctx) => {
    const c = ctx.db.cambio(Number(p.id));
    if (!c) return error(404, "No existe ese cambio.");
    if (!c.items.some(i => i.incluido)) return error(400, "No hay ninguna compañía incluida.");
    return { ok: ctx.db.decidirCambio(c.id, "aprobada", quien, cuerpo.nota || null),
      mensaje: cambios.escrituraCuentas(ctx.cfg) ? "Aprobado. Ya se puede ejecutar en Odoo." : "Aprobado. Ejecutarlo en Odoo requiere PERMITIR_ESCRITURA_CUENTAS=si." };
  });
  ruta("POST", "/api/cambios/:id/rechazar", (q, p, cuerpo, quien, ctx) => ({ ok: ctx.db.decidirCambio(Number(p.id), "rechazada", quien, cuerpo.motivo || null) }));
  ruta("POST", "/api/cambios/:id/aplicar", async (q, p, cuerpo, quien, ctx) => {
    const r = await cambios.aplicar({ corridas: ctx.corridas, db: ctx.db, id: p.id, quien });
    return r.error ? error(r.codigo || 400, r.error) : r;
  });

  // --- gastos diferidos (ítem 15): registro en la app; las cuotas van a la cola de asientos
  ruta("GET", "/api/diferidos", (q, p, c, quien, ctx) => {
    const aplicados = ctx.db.mesesAplicadosDiferidos();
    return ctx.db.diferidos({ estado: q.estado || "activo", companiaId: q.compania ? Number(q.compania) : null })
      .map(d => ({ ...d, ...avance(d, aplicados.get(d.id) || new Set()), cuota: calendario(d)[0].cuota }));
  });
  ruta("POST", "/api/diferidos", async (q, p, cuerpo, quien, ctx) => {
    const r = await diferidosSrv.registrar({ corridas: ctx.corridas, db: ctx.db, d: cuerpo, quien });
    return r.error ? error(400, r.error) : r;
  });
  ruta("POST", "/api/diferidos/importar", async (q, p, cuerpo, quien, ctx) => {
    const r = await diferidosSrv.importar({ corridas: ctx.corridas, db: ctx.db, texto: cuerpo.texto, quien, probar: cuerpo.probar === true, companiaPorDefecto: cuerpo.compania || null });
    return r.error ? error(400, r.error) : r;
  });
  ruta("POST", "/api/diferidos/:id/anular", (q, p, cuerpo, quien, ctx) => ({ ok: ctx.db.anularDiferido(Number(p.id), quien, cuerpo.nota || null) }));

  // --- activos fijos (ítem 16): registro en la app; la depreciación va a la cola de asientos
  ruta("GET", "/api/activos", (q, p, c, quien, ctx) => {
    const ap = ctx.db.mesesAplicadosActivos();
    return ctx.db.activos({ estado: q.estado || "activo", companiaId: q.compania ? Number(q.compania) : null }).map(a => {
      const s = { monto: Number(a.costo) - Number(a.residual || 0), meses: a.vida_meses, inicio: a.inicio }, av = avance(s, ap.get(a.id) || new Set(), { hechoHasta: a.hecho_hasta });
      return { ...a, ...av, cuota: calendario(s)[0].cuota, valorEnLibros: Math.round((Number(a.costo) - av.amortizado) * 100) / 100 };
    });
  });
  ruta("POST", "/api/activos", async (q, p, cuerpo, quien, ctx) => {
    const r = await activosSrv.registrar({ corridas: ctx.corridas, db: ctx.db, d: cuerpo, quien });
    return r.error ? error(400, r.error) : r;
  });
  ruta("POST", "/api/activos/importar", async (q, p, cuerpo, quien, ctx) => {
    const r = await activosSrv.importar({ corridas: ctx.corridas, db: ctx.db, texto: cuerpo.texto, quien, probar: cuerpo.probar === true, companiaPorDefecto: cuerpo.compania || null });
    return r.error ? error(400, r.error) : r;
  });
  ruta("POST", "/api/activos/:id/baja", (q, p, cuerpo, quien, ctx) => {
    if (!/^\d{4}-\d{2}$/.test(String(cuerpo.mes || ""))) return error(400, "Indique el mes de la baja (AAAA-MM).");
    return { ok: ctx.db.darDeBajaActivo(Number(p.id), cuerpo.mes, quien, cuerpo.nota || null) };
  });

  // --- extractos bancarios (fase 3C): subir, ver cómo se leyó, importar; el agente Extractos empareja
  ruta("GET", "/api/extractos", (q, p, c, quien, ctx) => ctx.db.extractos({ estado: q.estado || "activo", companiaId: q.compania ? Number(q.compania) : null }));
  ruta("GET", "/api/extractos/diarios", (q, p, c, quien, ctx) => extractosSrv.diarios({ corridas: ctx.corridas }));
  ruta("POST", "/api/extractos/vista-previa", async (q, p, cuerpo, quien, ctx) => extractosSrv.vistaPrevia({ corridas: ctx.corridas, db: ctx.db, cuerpo }));
  ruta("POST", "/api/extractos", async (q, p, cuerpo, quien, ctx) => {
    const r = await extractosSrv.importar({ corridas: ctx.corridas, db: ctx.db, cuerpo, quien });
    if (r.error) return error(400, r.error);
    // Empareja enseguida si no hay otra corrida en curso; si la hay, queda para la próxima.
    let emparejado = null;
    if (r.nuevos && !ctx.corridas.enCurso) {
      try { const c = await ctx.corridas.correr("extractos", [], { quienPide: quien }); emparejado = { corridaId: c.corridaId, resumen: c.resumen, totales: c.resultado.totales }; }
      catch (e) { emparejado = { error: e.message }; }
    }
    return { ...r, emparejado };
  });
  ruta("GET", "/api/extractos/:id/lineas", (q, p, c, quien, ctx) => {
    const e = ctx.db.extracto(Number(p.id));
    if (!e) return error(404, "No existe ese extracto.");
    return { extracto: e, lineas: ctx.db.lineasExtracto({ extractoId: e.id }) };
  });
  ruta("POST", "/api/extractos/lineas/:id/ignorar", (q, p, cuerpo, quien, ctx) => {
    if (cuerpo.ignorar !== false && !String(cuerpo.nota || "").trim()) return error(400, "Diga por qué se ignora (por ejemplo: ya registrado en otra cuenta).");
    return { ok: ctx.db.ignorarLineaExtracto(Number(p.id), quien, cuerpo.nota || null, cuerpo.ignorar !== false) };
  });
  ruta("POST", "/api/extractos/:id/anular", (q, p, cuerpo, quien, ctx) => ({ ok: ctx.db.anularExtracto(Number(p.id), quien, cuerpo.nota || null) }));
  // comprobantes en zip (PDF + XML): qué son y si ya están en Odoo; no se guardan
  ruta("POST", "/api/comprobantes/revisar", async (q, p, cuerpo, quien, ctx) => {
    const r = await comprobantesSrv.revisar({ corridas: ctx.corridas, archivo: cuerpo.archivo });
    if (r.error) return error(400, r.error);
    ctx.db.auditar(quien, "revisar", "comprobantes", null, { archivo: String(cuerpo.archivo?.nombre || "").slice(0, 120), ...r.totales });
    return r;
  });

  // --- autonomía (fase 4): historial por tipo × compañía, otorgar y revocar
  ruta("GET", "/api/autonomia", (q, p, c, quien, ctx) => ({
    filas: autonomia.historial(ctx.db, ctx.cfg), tipos: autonomia.TIPOS, revocadas: ctx.db.autonomias({ estado: "revocada" }).slice(0, 50),
    parametros: { minimo: Math.max(1, Number(ctx.cfg.AUTONOMIA_MINIMO) || 1), aplicar: String(ctx.cfg.AUTONOMIA_APLICAR || "").toLowerCase() === "si", escrituraAsientos: asientos.escrituraAsientos(ctx.cfg) } }));
  ruta("POST", "/api/autonomia/otorgar", (q, p, cuerpo, quien, ctx) => {
    const r = autonomia.otorgar({ db: ctx.db, cfg: ctx.cfg, tipo: cuerpo.tipo, companiaId: Number(cuerpo.compania), nota: cuerpo.nota, quien });
    return r.error ? error(400, r.error) : r;
  });
  ruta("POST", "/api/autonomia/:id/revocar", (q, p, cuerpo, quien, ctx) => {
    if (!String(cuerpo.motivo || "").trim()) return error(400, "Diga por qué se revoca.");
    return { ok: ctx.db.revocarAutonomia(Number(p.id), quien, String(cuerpo.motivo).slice(0, 300)) };
  });

  // --- Hacienda (TRIBU-CR): declaraciones preparadas, juez, carga del plugin, aprobación, presentación
  ruta("GET", "/api/hacienda", (q, p, c, quien, ctx) => {
    const periodos = ctx.db.periodosDeclaraciones();
    const periodo = q.periodo || periodos[0] || null;
    const lista = ctx.db.declaraciones({ periodo, impuesto: q.impuesto || null, estado: q.estado || null, companiaId: q.compania ? Number(q.compania) : null });
    const todas = q.impuesto || q.estado || q.compania ? ctx.db.declaraciones({ periodo }) : lista;
    return { periodo, periodos, declaraciones: lista.map(hacienda.resumen),
      flujo: hacienda.flujo(todas, { juezIA: Boolean(ctx.cfg.CLAUDE_API_KEY), plugin: ctx.pluginVisto || null, ultimaCorrida: ctx.db.ultimaCorridaResumen("hacienda")?.fin || null }),
      parametros: { juezIA: Boolean(ctx.cfg.CLAUDE_API_KEY), notificarA: ctx.cfg.HACIENDA_NOTIFICAR || null, smtp: Boolean(ctx.cfg.SMTP_HOST && ctx.cfg.SMTP_USER && ctx.cfg.SMTP_PASS) } };
  });
  // lo que el plugin puede cargar en el portal: pendiente, sin rojo y con cifras al día
  ruta("GET", "/api/hacienda/pendientes", (q, p, c, quien, ctx) => {
    const lista = ctx.db.declaraciones({ periodo: q.periodo || null, impuesto: q.impuesto || "150", estado: "pendientes", companiaId: q.compania ? Number(q.compania) : null }).filter(hacienda.cargable);
    return { declaraciones: lista.map(d => ({ ...hacienda.resumen(d), casillas: d.paquete.casillas.map(({ rastro, ...x }) => x) })) };
  });
  // La ficha de IVA de cada cliente y el libro de saldos; y el carril alterno (resumen subido) para los que no salen de Odoo
  ruta("GET", "/api/hacienda/fichas", (q, p, c, quien, ctx) => hacienda.fichasConFactor({ db: ctx.db, companias: companiasDe(ctx) }));
  ruta("GET", "/api/hacienda/fichas/:compania", (q, p, c, quien, ctx) => ctx.db.fichaIva(Number(p.compania)) || error(404, "Sin ficha para esa compañía."));
  ruta("POST", "/api/hacienda/fichas/:compania", (q, p, cuerpo, quien, ctx) => { const r = hacienda.guardarFicha({ db: ctx.db, companiaId: Number(p.compania), datos: cuerpo, quien, companias: companiasDe(ctx) }); return r.error ? error(400, r.error) : r; });
  ruta("POST", "/api/hacienda/importar", (q, p, cuerpo, quien, ctx) => { const r = hacienda.importarResumen({ db: ctx.db, texto: cuerpo.texto, periodo: cuerpo.periodo || null, quien, companias: companiasDe(ctx), probar: cuerpo.probar === true }); return r.error ? error(400, r.error) : r; });
  ruta("GET", "/api/hacienda/:id", (q, p, c, quien, ctx) => { const d = ctx.db.declaracion(Number(p.id)); return d ? { ...hacienda.resumen(d), paquete: d.paquete, juez: d.juez, ajustes: d.ajustes, cargaDetalle: d.carga, paqueteNuevo: d.paquete_nuevo ? { totales: d.paquete_nuevo.totales } : null } : error(404, "No existe esa declaración."); });
  ruta("POST", "/api/hacienda/:id/ajustar", (q, p, cuerpo, quien, ctx) => { const r = hacienda.ajustar({ db: ctx.db, id: Number(p.id), ajustes: cuerpo, quien }); return r.error ? error(400, r.error) : { ok: true, totales: r.paquete?.totales, semaforo: r.juez?.semaforo }; });
  ruta("POST", "/api/hacienda/:id/juez", async (q, p, cuerpo, quien, ctx) => { const r = await hacienda.juezIA({ db: ctx.db, cfg: ctx.cfg, id: Number(p.id), quien }); return r.error ? error(400, r.error) : r; });
  ruta("POST", "/api/hacienda/:id/cargada", (q, p, cuerpo, quien, ctx) => { const r = hacienda.registrarCarga({ db: ctx.db, id: Number(p.id), cuerpo, quien }); return r.error ? error(r.codigo || 400, r.error) : r; });
  ruta("POST", "/api/hacienda/:id/aprobar", (q, p, cuerpo, quien, ctx) => {
    const d = ctx.db.declaracion(Number(p.id));
    if (!d) return error(404, "No existe esa declaración.");
    if (d.juez?.semaforo === "rojo" && cuerpo.aunEnRojo !== true) return error(400, "Está en rojo: resuelva lo que marca el juez, o apruebe indicando aunEnRojo con una nota.");
    if (d.juez?.semaforo === "rojo" && !String(cuerpo.nota || "").trim()) return error(400, "Para aprobar en rojo hace falta una nota.");
    if (d.desactualizada) return error(409, "Las cifras cambiaron en la última corrida: actualice la declaración primero.");
    return ctx.db.decidirDeclaracion(d.id, "aprobada", quien, cuerpo.nota || null) ? { ok: true, mensaje: "Aprobada. Presentar en TRIBU-CR sigue siendo un clic de una persona; después registre el número." } : error(409, `La declaración está ${d.estado}.`);
  });
  ruta("POST", "/api/hacienda/:id/rechazar", (q, p, cuerpo, quien, ctx) => { if (!String(cuerpo.motivo || "").trim()) return error(400, "Diga por qué."); return { ok: ctx.db.decidirDeclaracion(Number(p.id), "rechazada", quien, cuerpo.motivo) }; });
  ruta("POST", "/api/hacienda/:id/presentada", (q, p, cuerpo, quien, ctx) => { const r = hacienda.registrarPresentacion({ db: ctx.db, id: Number(p.id), cuerpo, quien }); return r.error ? error(r.codigo || 400, r.error) : r; });
  ruta("POST", "/api/hacienda/:id/actualizar", (q, p, cuerpo, quien, ctx) => ({ ok: ctx.db.tomarPaqueteNuevo(Number(p.id), quien) }));
  ruta("POST", "/api/hacienda/notificar", (q, p, cuerpo, quien, ctx) => {
    const para = String(cuerpo.para || ctx.cfg.HACIENDA_NOTIFICAR || "").trim();
    if (!para) return error(400, "Indique a quién va el resumen (o HACIENDA_NOTIFICAR en .env).");
    if (!cuerpo.periodo) return error(400, "Indique el periodo (AAAA-MM).");
    const r = hacienda.notificar({ db: ctx.db, periodo: cuerpo.periodo, para, quien });
    return r.error ? error(400, r.error) : { ...r, mensaje: "El resumen quedó como borrador en Correos: apruébelo y envíelo desde ahí." };
  });

  // --- cierre de mes por compañía (junta lo de todos los agentes y la cola)
  const companiasDe = ctx => { const r = join(ctx.raiz, "data", "companias.json"); return existsSync(r) ? JSON.parse(readFileSync(r, "utf8")) : []; };
  const mesValido = m => /^\d{4}-\d{2}$/.test(String(m || ""));
  ruta("GET", "/api/cierre-mes", (q, p, c, quien, ctx) => {
    const mes = q.mes || cierreMes.mesPorOmision(ctx.db);
    if (!mesValido(mes)) return error(400, "Mes inválido (AAAA-MM).");
    return cierreMes.lista(ctx.db, { mes, companias: companiasDe(ctx), companiaId: q.compania || null });
  });
  ruta("POST", "/api/cierre-mes/:compania/:mes/revisar", (q, p, cuerpo, quien, ctx) => {
    if (!mesValido(p.mes)) return error(400, "Mes inválido.");
    if (!cierreMes.ITEMS.some(i => i.id === cuerpo.item)) return error(400, "Ítem inválido.");
    if (cuerpo.nota != null && !String(cuerpo.nota).trim()) return error(400, "Escriba por qué se da por bueno.");
    const cia = companiasDe(ctx).find(c => c.id === Number(p.compania));
    return { ok: ctx.db.revisarItemCierre(Number(p.compania), cia?.name, p.mes, cuerpo.item, quien, cuerpo.nota ?? null) };
  });
  ruta("POST", "/api/cierre-mes/:compania/:mes/cerrar", (q, p, cuerpo, quien, ctx) => {
    if (!mesValido(p.mes)) return error(400, "Mes inválido.");
    const l = cierreMes.lista(ctx.db, { mes: p.mes, companias: companiasDe(ctx), companiaId: Number(p.compania) });
    const fila = l.companias[0];
    if (!fila) return error(404, "No existe esa compañía.");
    if (fila.pendientes) return error(409, `Quedan ${fila.pendientes} ítems pendientes: resuélvalos o dé por bueno cada uno con una nota.`);
    return { ok: ctx.db.cerrarMes(fila.companiaId, fila.compania, p.mes, quien, cuerpo.nota || null, fila.items) };
  });
  ruta("POST", "/api/cierre-mes/:compania/:mes/reabrir", (q, p, cuerpo, quien, ctx) => {
    if (!String(cuerpo.nota || "").trim()) return error(400, "Diga por qué se reabre.");
    return { ok: ctx.db.reabrirMes(Number(p.compania), p.mes, quien, cuerpo.nota) };
  });

  // --- correos de Victor
  ruta("GET", "/api/correos", (q, p, c, quien, ctx) => esReceptor(ctx)
    ? ctx.db.correos({ estado: "todos" }).filter(x => x.para === buzon(ctx) && ["aprobado", "enviado"].includes(x.estado))
    : ctx.db.correos({ estado: q.estado || "borrador" }), AMBOS);
  ruta("GET", "/api/correos/:id", (q, p, c, quien, ctx) => {
    const x = ctx.db.correo(Number(p.id));
    if (!x) return error(404, "No existe ese correo.");
    if (esReceptor(ctx) && (x.para !== buzon(ctx) || !["aprobado", "enviado"].includes(x.estado))) return error(403, "Ese correo no es suyo.");
    return x;
  }, AMBOS);
  ruta("POST", "/api/correos/:id/aprobar", (q, p, cuerpo, quien, ctx) => ({ ok: ctx.db.decidirCorreo(Number(p.id), "aprobado", quien) }));
  ruta("POST", "/api/correos/:id/rechazar", (q, p, cuerpo, quien, ctx) => ({ ok: ctx.db.decidirCorreo(Number(p.id), "rechazado", quien) }));
  ruta("POST", "/api/correos/enviar", (q, p, cuerpo, quien, ctx) =>
    ctx.corridas.enviarAprobados({ quienPide: quien, prueba: cuerpo.real !== true, ids: Array.isArray(cuerpo.ids) ? cuerpo.ids.map(Number) : null }));

  // --- el Director (modelo de lenguaje con los agentes como herramientas; solo lee y propone)
  // Cada persona tiene una conversación abierta que sigue entre visitas (app y oficina 2D comparten
  // la misma); el historial se guarda DIRECTOR_RETENCION_DIAS días (30). Lo que se devuelve al
  // navegador es el "resumen" (pregunta, respuesta, pasos), nunca los mensajes crudos del modelo.
  const retencion = ctx => Number(ctx.cfg.DIRECTOR_RETENCION_DIAS || 30);
  const vista = c => c && ({ id: c.id, quien: c.quien, inicio: c.inicio, ultimo: c.ultimo, modo: c.modo, abierta: c.abierta, titulo: c.titulo, resumen: c.resumen || [] });
  ruta("GET", "/api/director", (q, p, c, quien, ctx) => ({ disponible: Boolean(ctx.director?.disponible), modelo: ctx.director?.modelo || null, avisoModelo: ctx.director?.avisoModelo || null, modo: ctx.director?.disponible ? "llm" : "palabras",
    retencionDias: retencion(ctx), actual: vista(ctx.db.conversacionActual(quien)), conversaciones: ctx.db.conversaciones({ quien, limite: 30, dias: retencion(ctx) }).map(c => ({ ...vista(c), resumen: undefined, turnos: (c.resumen || []).length })) }));
  ruta("GET", "/api/director/actual", (q, p, c, quien, ctx) => vista(ctx.db.conversacionActual(quien)) || { id: null, resumen: [] });
  ruta("GET", "/api/director/:id", (q, p, c, quien, ctx) => {
    const x = ctx.db.conversacion(Number(p.id));
    if (!x) return error(404, "No existe esa conversación.");
    if (x.quien !== quien) return error(403, "Esa conversación es de otra persona.");
    return vista(x);
  });
  ruta("POST", "/api/director/:id/cerrar", (q, p, c, quien, ctx) => {
    const x = ctx.db.conversacion(Number(p.id));
    if (!x || x.quien !== quien) return error(404, "No existe esa conversación.");
    return { ok: ctx.db.cerrarConversacion(x.id) };
  });
  ruta("POST", "/api/director/:id/reabrir", (q, p, c, quien, ctx) => ctx.db.reabrirConversacion(Number(p.id), quien) ? vista(ctx.db.conversacion(Number(p.id))) : error(404, "No existe esa conversación."));
  ruta("POST", "/api/director", async (q, p, cuerpo, quien, ctx) => {
    if (!ctx.director) return error(503, "El Director no está configurado.");
    const texto = String(cuerpo.mensaje || "").trim();
    if (!texto) return error(400, "Falta el mensaje.");
    // Sin id: sigue la conversación abierta de esta persona (salvo nueva:true). Con id: esa, si es suya.
    let previa = null;
    if (cuerpo.conversacion) { previa = ctx.db.conversacion(Number(cuerpo.conversacion)); if (previa && previa.quien !== quien) previa = null; }
    else if (!cuerpo.nueva) previa = ctx.db.conversacionActual(quien);
    const r = await ctx.director.responder(texto, { conversacion: previa?.mensajes || [], conversacionId: previa?.id || null, quien });
    const id = ctx.db.guardarConversacion(previa?.id || null, { quien, modo: r.modo, mensajes: r.conversacion, turno: { pregunta: texto, respuesta: r.respuesta, pasos: r.pasos, cuando: new Date().toISOString(), truncado: r.truncado || undefined } });
    if (!previa) ctx.db.purgarConversaciones(retencion(ctx));
    ctx.db.auditar(quien, "preguntar", "conversacion", id, { pregunta: texto.slice(0, 200), pasos: r.pasos.map(x => x.herramienta) });
    return { conversacion: id, respuesta: r.respuesta, pasos: r.pasos, modo: r.modo, truncado: r.truncado || false };
  });

  ruta("GET", "/api/auditoria", (q, p, c, quien, ctx) => ctx.db.auditoria(Number(q.limite || 100)));
  ruta("GET", "/api/companias", (q, p, c, quien, ctx) => {
    const r = join(ctx.raiz, "data", "companias.json");
    const todas = existsSync(r) ? JSON.parse(readFileSync(r, "utf8")) : [];
    if (!esReceptor(ctx)) return todas;
    const mias = new Set(ctx.db.casos({ receptor: buzon(ctx), seguimiento: "todos", limite: 10000 }).map(x => x.compania_id));
    return todas.filter(x => mias.has(x.id));
  }, AMBOS);

  // --- usuarios (solo contable): alta, baja, invitación por enlace (correo si hay SMTP, y siempre copiable)
  ruta("GET", "/api/usuarios", (q, p, c, quien, ctx) => ctx.db.usuarios());
  // Alta: por omisión con contraseña temporal (se devuelve UNA vez; la persona la cambia al entrar). conClave:false = solo enlace.
  // Con el token compartido y desde afuera solo se pueden dar contraseñas mientras no exista ningún contable con
  // contraseña (el primer alta). Después, crear contables o reiniciar contraseñas pide sesión personal.
  const soloConSesion = ctx => ctx.remota && !ctx.usuario && ctx.db.hayContableConClave();
  ruta("POST", "/api/usuarios", (q, p, cuerpo, quien, ctx) => {
    const rol = cuerpo.rol || "receptor";
    if (rol === "contable" && soloConSesion(ctx)) return error(403, "Para crear contables entre con su propio usuario y contraseña, no con el token.");
    const u = ctx.db.crearUsuario({ correo: cuerpo.correo, nombre: cuerpo.nombre || null, rol, quien });
    const claveTemporal = cuerpo.conClave === false ? null : ctx.db.claveTemporal(u.id, quien);
    return { ...ctx.db.usuarios().find(x => x.id === u.id), claveTemporal };
  });
  // Reiniciar la contraseña de alguien: nueva temporal, se devuelve una vez, sus sesiones se cierran.
  ruta("POST", "/api/usuarios/:id/clave", (q, p, cuerpo, quien, ctx) => {
    const u = ctx.db.usuario(Number(p.id));
    if (!u || !u.activo) return error(404, "No existe ese usuario o está inactivo.");
    if (soloConSesion(ctx)) return error(403, "Para reiniciar contraseñas entre con su propio usuario y contraseña, no con el token.");
    return { id: u.id, correo: u.correo, claveTemporal: ctx.db.claveTemporal(u.id, quien) };
  });
  // Tokens personales para el plugin y la API: los crea y revoca cada persona con su sesión (no con el token
  // del servicio ni con otro token personal: un token no fabrica tokens).
  const soloSesion = ctx => ctx.usuario && ctx.sesionHash ? null : error(400, "Entre con su correo y contraseña para administrar sus tokens.");
  ruta("GET", "/api/acceso/tokens", (q, p, c, quien, ctx) => soloSesion(ctx) || ctx.db.tokensApi(ctx.usuario.id));
  ruta("POST", "/api/acceso/tokens", (q, p, cuerpo, quien, ctx) => {
    if (soloSesion(ctx)) return soloSesion(ctx);
    if (ctx.usuario.rol !== "contable") return error(403, "Solo los contables usan el plugin.");
    try { return ctx.db.crearTokenApi(ctx.usuario.id, cuerpo.nombre, quien); } catch (e) { return error(400, e.message); }
  });
  ruta("POST", "/api/acceso/tokens/:id/revocar", (q, p, cuerpo, quien, ctx) => {
    if (soloSesion(ctx)) return soloSesion(ctx);
    try { ctx.db.revocarTokenApi(Number(p.id), ctx.usuario.id, quien); return { ok: true }; } catch (e) { return error(404, e.message); }
  });
  // La propia: con sesión personal (token no: no hay «propia»). Cierra las otras sesiones de la persona.
  ruta("POST", "/api/acceso/cambiar-clave", (q, p, cuerpo, quien, ctx) => {
    if (!ctx.usuario) return error(400, "Entre con su correo y contraseña para cambiarla.");
    try { ctx.db.cambiarClave(ctx.usuario.id, cuerpo.actual, cuerpo.nueva, quien); } catch (e) { return error(400, e.message); }
    ctx.db.cerrarSesionesDe(ctx.usuario.id, { excepto: ctx.sesionHash || null });
    return { ok: true };
  }, AMBOS);
  ruta("POST", "/api/usuarios/:id/desactivar", (q, p, cuerpo, quien, ctx) => { ctx.db.desactivarUsuario(Number(p.id), quien); return { ok: true }; });
  ruta("POST", "/api/usuarios/:id/invitar", async (q, p, cuerpo, quien, ctx) => {
    const u = ctx.db.usuario(Number(p.id));
    if (!u || !u.activo) return error(404, "No existe ese usuario o está desactivado.");
    const token = randomBytes(24).toString("base64url");
    const vence = ctx.db.crearInvitacion(u.id, hash(token), { quien });
    const base = String(cuerpo.base || "").replace(/\/+$/, "");
    const enlace = `${base}${ctx.prefijo || ""}/?t=${token}`;
    let enviado = false, errorCorreo = null;
    if (cuerpo.enviar !== false && ctx.cfg.SMTP_HOST && ctx.cfg.SMTP_USER && ctx.cfg.SMTP_PASS) {
      try {
        await enviarCorreo({ cfg: ctx.cfg, para: u.correo, asunto: `Su acceso a la Oficina ${ctx.inquilino.nombre}`,
          html: `<p>Hola${u.nombre ? " " + esc(u.nombre) : ""}. Entre a la Oficina ${esc(ctx.inquilino.nombre)} con este enlace (vale una sola vez, hasta ${esc(vence.slice(0, 16).replace("T", " "))} UTC):</p><p><a href="${esc(enlace)}">${esc(enlace)}</a></p>`,
          texto: `Entre a la Oficina ${ctx.inquilino.nombre} con este enlace (una sola vez): ${enlace}` });
        enviado = true;
      } catch (e) { errorCorreo = e.message; }
    }
    return { enlace, vence, enviado, errorCorreo };
  });
  // --- conexiones probadas de verdad (Odoo, API de Claude, correo, plugin); ?probar=si fuerza la prueba
  ruta("GET", "/api/conexiones", (q, p, c, quien, ctx) => conexiones(ctx, { probar: q.probar === "si" }));

  // --- ambientes: la misma Oficina conectada a varios Odoo (iasima, sima, otros clientes). Pestaña Ambientes.
  const describirAmbiente = (i, ctx) => ({ id: i.id, nombre: i.nombre, color: i.color, prefijo: `/t/${i.id}`, actual: i.id === ctx.inquilino.id, origen: i.origen || "entorno",
    odoo: { url: i.cfg.ODOO_SIMULADO ? `simulado: ${i.cfg.ODOO_SIMULADO}` : (i.cfg.ODOO_URL || null), db: i.cfg.ODOO_DB || null, usuario: i.cfg.ODOO_USER || null }, creadoPor: i.creadoPor || null, creadoEn: i.creadoEn || null });
  ruta("GET", "/api/ambientes", (q, p, c, quien, ctx) => ({ ambientes: inquilinos().map(i => describirAmbiente(i, ctx)), sePuedenAgregar: Boolean(agregarAmbiente) }));
  // Probar una conexión antes de guardarla: entra a Odoo y cuenta compañías. Nunca guarda nada.
  const probarOdoo = async a => {
    const odoo = new Odoo({ url: a.odooUrl, db: a.odooDb, user: a.odooUser, password: a.odooPassword, timeoutMs: 30_000, reintentos: 0 });
    await odoo.conectar();
    const companias = await odoo.leer("res.company", "search_count", [[]], {});
    const [info] = await odoo.leer("res.users", "search_read", [[["login", "=", a.odooUser]], ["name", "login"]], { limit: 1 }).catch(() => [null]);
    return { ok: true, companias, usuario: info?.name || a.odooUser };
  };
  ruta("POST", "/api/ambientes/probar", async (q, p, cuerpo, quien, ctx) => {
    let a; try { a = validarAmbiente(cuerpo); } catch (e) { return error(400, e.message); }
    try { return await probarOdoo(a); } catch (e) { return error(502, `No se pudo entrar a ${a.odooUrl} (base ${a.odooDb}, usuario ${a.odooUser}): ${e.message}`); }
  });
  ruta("POST", "/api/ambientes", async (q, p, cuerpo, quien, ctx) => {
    if (!agregarAmbiente) return error(501, "Este servicio no permite agregar ambientes en caliente.");
    let a; try { a = validarAmbiente(cuerpo); } catch (e) { return error(400, e.message); }
    if (inquilinos().some(i => i.id === a.id)) return error(409, `Ya existe un ambiente con el identificador «${a.id}».`);
    let prueba; try { prueba = await probarOdoo(a); } catch (e) { return error(502, `No se guardó: no se pudo entrar a ${a.odooUrl} (base ${a.odooDb}, usuario ${a.odooUser}): ${e.message}`); }
    const guardado = { ...a, creadoPor: quien, creadoEn: new Date().toISOString() };
    guardarAmbientes(raizProyecto, [...leerAmbientes(raizProyecto).filter(x => x.id !== a.id), guardado]);
    const globales = Object.fromEntries(Object.entries(ctx.cfg).filter(([k]) => !/^(ODOO_|BASE_DE_DATOS)/.test(k)));
    const nuevo = agregarAmbiente(inquilinoDeAmbiente(guardado, globales, raizProyecto));
    // Los contables de este ambiente entran igual en el nuevo (misma contraseña); los receptores no (son de un buzón).
    const copiados = nuevo.db.importarUsuarios(ctx.db.exportarUsuarios().filter(u => u.rol === "contable"));
    ctx.db.auditar(quien, "agregar-ambiente", "ambiente", null, { id: a.id, nombre: a.nombre, odooUrl: a.odooUrl, odooDb: a.odooDb, companias: prueba.companias, usuariosCopiados: copiados });
    return { ...describirAmbiente(nuevo.inquilino, ctx), companias: prueba.companias, usuariosCopiados: copiados };
  });
  // Cambiar de ambiente sin volver a entrar: la sesión (o el token) de este ambiente se traslada al otro.
  // Devuelve a dónde ir; la cookie del otro ambiente va en la respuesta (ver más abajo, en el servidor).
  ruta("POST", "/api/ambientes/:id/cambiar", (q, p, cuerpo, quien, ctx) => {
    const destino = contextos.find(c => c.inquilino.id === String(p.id).toLowerCase());
    if (!destino) return error(404, "No existe ese ambiente.");
    if (destino.inquilino.id === ctx.inquilino.id) return { prefijo: ctx.prefijo || "" };
    let traslado = null;
    if (ctx.usuario) {
      // el mismo correo en el otro ambiente; si no existe, se crea con la misma contraseña y rol
      let u = destino.db.usuarioPorCorreo(ctx.usuario.correo);
      if (!u || !u.activo) { destino.db.importarUsuarios([ctx.db.exportarUsuarios().find(x => x.id === ctx.usuario.id)]); u = destino.db.usuarioPorCorreo(ctx.usuario.correo); }
      if (!u) return error(403, "No se pudo trasladar su usuario al otro ambiente.");
      traslado = { tipo: "sesion", usuarioId: u.id };
      destino.db.auditar(quien, "entrar", "usuario", u.id, { con: "cambio de ambiente", desde: ctx.inquilino.id });
    } else if (destino.cfg.SERVICIO_TOKEN && destino.cfg.SERVICIO_TOKEN === ctx.cfg.SERVICIO_TOKEN) {
      traslado = { tipo: "token" };
    } else if (!destino.cfg.SERVICIO_TOKEN) {
      traslado = { tipo: "abierto" };
    } else return error(403, "El otro ambiente tiene otro token: entre allá con su usuario y contraseña.");
    return { prefijo: `/t/${destino.inquilino.id}`, nombre: destino.inquilino.nombre, __traslado: { destino, traslado } };
  });

  // Un usuario ya registrado pide su enlace por correo (solo funciona con SMTP; nunca revela si el correo existe).
  ruta("POST", "/api/acceso/pedir", async (q, p, cuerpo, quien, ctx) => {
    const u = ctx.db.usuarioPorCorreo(cuerpo.correo);
    if (!(ctx.cfg.SMTP_HOST && ctx.cfg.SMTP_USER && ctx.cfg.SMTP_PASS)) return error(503, "El envío de correo no está configurado; pida el enlace a su contador.");
    if (u && u.activo) {
      const token = randomBytes(24).toString("base64url");
      ctx.db.crearInvitacion(u.id, hash(token), { minutos: 30, quien: "acceso/pedir" });
      const enlace = `${String(cuerpo.base || "").replace(/\/+$/, "")}${ctx.prefijo || ""}/?t=${token}`;
      try { await enviarCorreo({ cfg: ctx.cfg, para: u.correo, asunto: `Su enlace de acceso a la Oficina ${ctx.inquilino.nombre}`, html: `<p><a href="${esc(enlace)}">${esc(enlace)}</a> (vale 30 minutos, una sola vez)</p>`, texto: enlace }); }
      catch { /* no se revela nada */ }
    }
    return { ok: true, mensaje: "Si el correo está registrado, el enlace va en camino." };
  }, ["publico"]);

  // lista de inquilinos (para el selector cuando hay varios y ninguno se puede deducir)
  const listaInquilinos = () => inquilinos().map(i => ({ ...marcaDe(i), prefijo: `/t/${i.id}` }));

  // --- el servidor
  const intentos = new Limitador({ maximo: 10, ventanaMs: 15 * 60 * 1000 });
  const servidor = createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const q = Object.fromEntries(url.searchParams);
    const remota = esRemota(req), ip = ipDe(req);
    try {
      if (url.pathname === "/api/inquilinos") return responder(res, 200, listaInquilinos());
      const r0 = resolverInquilino(inquilinos(), { host: req.headers.host || "", pathname: url.pathname });
      if (!r0) {
        // varios inquilinos y la URL no dice cuál: la app muestra el selector
        if (url.pathname.startsWith("/api/")) return responder(res, 404, { error: "Indique el inquilino: /t/<id>/api/…", inquilinos: listaInquilinos() });
        return estatico(res, raizProyecto, url.pathname);
      }
      const ctx0 = contextos.find(c => c.inquilino === r0.inquilino);
      const ctx = { ...ctx0, prefijo: r0.prefijo, remota };
      const pathname = r0.ruta;
      const token = ctx.cfg.SERVICIO_TOKEN || "";
      const nombreCookie = `oficina_${ctx.inquilino.id}`;
      // Hacia afuera (túnel, proxy u otra máquina) solo se sirve si hay con qué entrar: usuarios con contraseña
      // (y sus tokens personales) o el SERVICIO_TOKEN. Sin ninguno, la Oficina es solo de esta PC.
      const conUsuarios = ctx.db.hayContableConClave();
      if (remota && !token && !conUsuarios) {
        log(`Acceso remoto rechazado (${ip}) a ${url.pathname}: sin SERVICIO_TOKEN ni usuarios con contraseña`);
        return responder(res, 403, { error: "Esta oficina no acepta conexiones remotas todavía: configure SERVICIO_TOKEN en el servicio para crear el primer usuario." });
      }
      if (req.method === "POST" && !esJSON(req)) return responder(res, 415, { error: "Las peticiones tienen que ser JSON." });
      const bearer = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
      const porBearer = Boolean(token) && igual(String(req.headers.authorization || ""), `Bearer ${token}`);
      // Token personal (ofi_…): la petición es de esa persona, con su nombre y su rol.
      const porTokenPersonal = !porBearer && bearer.startsWith("ofi_") ? ctx.db.usuarioDeTokenApi(bearer) : null;
      if (!porBearer && bearer && !porTokenPersonal) { intentos.fallo(ip); log(`Token no válido desde ${ip} a ${pathname}`); return responder(res, 401, { error: "El token no es válido o fue revocado. Cree uno nuevo en la Oficina (su nombre → Token para el plugin)." }); }
      if (req.method === "POST" && !porBearer && !porTokenPersonal && origenAjeno(req)) {
        log(`POST con origen ajeno rechazado (${ip}): ${req.headers.origin} → ${url.pathname}`);
        return responder(res, 403, { error: "Origen no permitido." });
      }
      const entradas = ["/api/entrar", "/api/acceso/entrar", "/api/acceso/clave", "/api/acceso/primero"];
      if (req.method === "POST" && entradas.includes(pathname) && intentos.bloqueado(ip)) return responder(res, 429, { error: "Demasiados intentos. Espere 15 minutos." });

      // Entrar: valida el token y lo deja en una cookie (HttpOnly) para la app y la oficina 2D.
      if (pathname === "/api/entrar" && req.method === "POST") {
        const cuerpo = await leerCuerpo(req);
        if (!token) return responder(res, 200, { ok: true, token: false });
        if (!igual(String(cuerpo.token || ""), token)) { intentos.fallo(ip); log(`Token incorrecto desde ${ip}`); return responder(res, 401, { error: "Token incorrecto." }); }
        intentos.limpiar(ip);
        res.setHeader("Set-Cookie", `${nombreCookie}=${firmar(token)}; Path=${r0.prefijo || "/"}; HttpOnly; SameSite=Strict; Max-Age=2592000${req.headers["x-forwarded-proto"] === "https" ? "; Secure" : ""}`);
        return responder(res, 200, { ok: true, token: true });
      }
      // Primera vez (la Oficina no tiene ningún contable con contraseña): con el token del servicio se crea el
      // primer contable, con su correo y su contraseña, y queda dentro con sesión personal. Después de eso el token
      // ya no sirve para personas: los demás usuarios los crea ese contable en la pestaña Usuarios.
      if (pathname === "/api/acceso/primero" && req.method === "POST") {
        const cuerpo = await leerCuerpo(req);
        if (ctx.db.hayContableConClave()) return responder(res, 409, { error: "Esta Oficina ya tiene contables con contraseña: pídale la suya a uno de ellos (pestaña Usuarios)." });
        if (token && !igual(String(cuerpo.token || ""), token)) { intentos.fallo(ip); log(`Token incorrecto (primer alta) desde ${ip}`); return responder(res, 401, { error: "Token incorrecto." }); }
        intentos.limpiar(ip);
        const clave = String(cuerpo.clave || "");
        if (clave.length < 10) return responder(res, 400, { error: "La contraseña debe tener al menos 10 caracteres." });
        if (clave.length > 200) return responder(res, 400, { error: "Contraseña demasiado larga." });
        let u;
        try { u = ctx.db.crearUsuario({ correo: cuerpo.correo, nombre: String(cuerpo.nombre || "").trim() || null, rol: "contable", quien: "primer alta" }); ctx.db.ponerClave(u.id, cuerpo.clave, { temporal: false, quien: u.correo }); }
        catch (e) { return responder(res, 400, { error: e.message }); }
        const id = randomBytes(24).toString("base64url");
        ctx.db.crearSesion(hash(id), u.id);
        ctx.db.auditar(u.nombre ? `${u.nombre} <${u.correo}>` : u.correo, "entrar", "usuario", u.id, { con: "primer alta" });
        res.setHeader("Set-Cookie", `sesion_${ctx.inquilino.id}=${id}; Path=${r0.prefijo || "/"}; HttpOnly; SameSite=Strict; Max-Age=2592000${req.headers["x-forwarded-proto"] === "https" ? "; Secure" : ""}`);
        return responder(res, 200, { ok: true, usuario: { correo: u.correo, nombre: u.nombre, rol: u.rol } });
      }
      if (pathname === "/api/salir" && req.method === "POST") {
        // Sale de todo: la sesión personal (si la hay) y la cookie del token.
        const sh = cookie(req, `sesion_${ctx.inquilino.id}`);
        if (sh) ctx.db.cerrarSesion(hash(sh));
        res.setHeader("Set-Cookie", [`${nombreCookie}=; Path=${r0.prefijo || "/"}; HttpOnly; Max-Age=0`, `sesion_${ctx.inquilino.id}=; Path=${r0.prefijo || "/"}; HttpOnly; Max-Age=0`]);
        return responder(res, 200, { ok: true });
      }
      // Canje de una invitación: POST /api/acceso/entrar {token} → sesión en cookie.
      const nombreSesion = `sesion_${ctx.inquilino.id}`;
      if (pathname === "/api/acceso/entrar" && req.method === "POST") {
        const cuerpo = await leerCuerpo(req);
        const u = ctx.db.canjearInvitacion(hash(String(cuerpo.token || "")));
        if (!u) { intentos.fallo(ip); return responder(res, 401, { error: "El enlace no es válido, ya se usó o venció. Pida uno nuevo." }); }
        const id = randomBytes(24).toString("base64url");
        ctx.db.crearSesion(hash(id), u.id);
        ctx.db.auditar(u.correo, "entrar", "usuario", u.id);
        res.setHeader("Set-Cookie", `${nombreSesion}=${id}; Path=${r0.prefijo || "/"}; HttpOnly; SameSite=Strict; Max-Age=2592000${req.headers["x-forwarded-proto"] === "https" ? "; Secure" : ""}`);
        return responder(res, 200, { ok: true, usuario: { correo: u.correo, nombre: u.nombre, rol: u.rol } });
      }
      // Entrar con correo y contraseña: POST /api/acceso/clave {correo, clave} → sesión en cookie.
      if (pathname === "/api/acceso/clave" && req.method === "POST") {
        const cuerpo = await leerCuerpo(req);
        const u = ctx.db.verificarClave(cuerpo.correo, cuerpo.clave);
        if (!u) { intentos.fallo(ip); log(`Contraseña incorrecta desde ${ip}`); return responder(res, 401, { error: "Correo o contraseña incorrectos." }); }
        intentos.limpiar(ip);
        const id = randomBytes(24).toString("base64url");
        ctx.db.crearSesion(hash(id), u.id);
        ctx.db.auditar(u.nombre ? `${u.nombre} <${u.correo}>` : u.correo, "entrar", "usuario", u.id, { con: "contraseña" });
        res.setHeader("Set-Cookie", `${nombreSesion}=${id}; Path=${r0.prefijo || "/"}; HttpOnly; SameSite=Strict; Max-Age=2592000${req.headers["x-forwarded-proto"] === "https" ? "; Secure" : ""}`);
        return responder(res, 200, { ok: true, usuario: { correo: u.correo, nombre: u.nombre, rol: u.rol, claveTemporal: Boolean(u.clave_temporal) } });
      }
      if (pathname === "/api/acceso/salir" && req.method === "POST") {
        ctx.db.cerrarSesion(hash(cookie(req, nombreSesion)));
        res.setHeader("Set-Cookie", `${nombreSesion}=; Path=${r0.prefijo || "/"}; HttpOnly; Max-Age=0`);
        return responder(res, 200, { ok: true });
      }

      // ¿Quién es? (1) token de servicio: contable sin nombre fijo; (2) sesión de un usuario registrado.
      const porToken = porBearer || (Boolean(token) && igual(cookie(req, nombreCookie), firmar(token)));
      // El plugin se identifica en cada llamada (X-Plugin: oficina-hacienda/0.2.0): la pestaña Hacienda lo muestra en verde.
      if (req.headers["x-plugin"]) ctx0.pluginVisto = { cuando: new Date().toISOString(), version: String(req.headers["x-plugin"]).slice(0, 60), quien: String(req.headers["x-quien"] || "").slice(0, 120) };
      const sesionHash = hash(cookie(req, nombreSesion));
      const usuario = porTokenPersonal || ctx.db.usuarioDeSesion(sesionHash);
      ctx.usuario = usuario; ctx.sesionHash = usuario && !porTokenPersonal ? sesionHash : null;
      if (porTokenPersonal && ctx0.pluginVisto && req.headers["x-plugin"]) ctx0.pluginVisto.quien = usuario.nombre ? `${usuario.nombre} <${usuario.correo}>` : usuario.correo;
      // Sin SERVICIO_TOKEN ni usuarios con contraseña, todo es contable (modo local de siempre).
      const autorizado = (!token && !conUsuarios) || porToken || Boolean(usuario);
      if (!autorizado) {
        if (pathname.startsWith("/api/")) {
          const r = rutas.find(x => x.metodo === req.method && x.re.test(pathname));
          if (r && r.roles.includes("publico")) {
            const cuerpo = req.method === "POST" ? await leerCuerpo(req) : {};
            const out = await r.fn(q, pathname.match(r.re).groups || {}, cuerpo, "anónimo", ctx);
            return out && out.__error ? responder(res, out.__error, { error: out.mensaje }) : responder(res, 200, out ?? {});
          }
          return responder(res, 401, { error: "Hace falta entrar.", entrar: true, inquilino: marcaDe(ctx.inquilino), prefijo: ctx.prefijo || "", smtp: Boolean(ctx.cfg.SMTP_HOST && ctx.cfg.SMTP_USER && ctx.cfg.SMTP_PASS), conClaves: ctx.db.hayContableConClave() });
        }
        if (pathname === "/oficina") return redirigir(res, (r0.prefijo || "") + "/");
        return estatico(res, raizProyecto, pathname);
      }

      // Descarga del plugin empaquetado (solo contables): un zip con el nombre .plugin que Cowork acepta.
      if (pathname === `/api/plugin/${NOMBRE_ARCHIVO}` && req.method === "GET") {
        if (usuario && usuario.rol !== "contable") return responder(res, 403, { error: "Su acceso no permite esta descarga." });
        let zip; try { zip = empaquetarPlugin(raizProyecto); } catch (e) { return responder(res, 404, { error: e.message }); }
        res.writeHead(200, cabeceras({ "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="${NOMBRE_ARCHIVO}"`, "Content-Length": zip.length, "Cache-Control": "no-store" }));
        return res.end(zip);
      }
      if (pathname.startsWith("/api/")) {
        const r = rutas.find(x => x.metodo === req.method && x.re.test(pathname));
        if (!r) return responder(res, 404, { error: "No existe esa ruta." });
        const rol = usuario ? usuario.rol : "contable";
        if (!r.roles.includes(rol) && !r.roles.includes("publico")) return responder(res, 403, { error: "Su acceso no permite esta acción." });
        // Escribir en Odoo o mandar correos desde afuera: con sesión personal en el navegador, no con el token
        // compartido ni con un token personal (el plugin y la API solo leen y registran).
        if (remota && (!usuario || porTokenPersonal) && RUTAS_CON_SESION.some(re => re.test(pathname)) && String(ctx.cfg.ESCRITURA_SIN_SESION || "").toLowerCase() !== "si") {
          ctx.db.auditar(usuario ? `${usuario.correo} (token personal, ${ip})` : `token (${ip})`, "rechazado", "ruta", null, { ruta: pathname, motivo: "escritura remota sin sesión" });
          return responder(res, 403, { error: "Desde fuera de la PC del servicio, ejecutar en Odoo o enviar correos requiere entrar con su enlace personal (pestaña Usuarios): así la auditoría lleva su nombre verificado." });
        }
        let cuerpo = {};
        if (req.method === "POST") cuerpo = await leerCuerpo(req, /^\/api\/(extractos|comprobantes)(\/|$)/.test(pathname) ? 30e6 : 1e6);
        const quien = usuario ? (usuario.nombre ? `${usuario.nombre} <${usuario.correo}>` : usuario.correo) : String(req.headers["x-quien"] || cuerpo.quien || "anónimo").slice(0, 120);
        const params = pathname.match(r.re).groups || {};
        const out = await r.fn(q, params, cuerpo, quien, ctx);
        if (out && out.__error) return responder(res, out.__error, { error: out.mensaje });
        if (out && out.__traslado) {
          const { destino, traslado } = out.__traslado; delete out.__traslado;
          const ruta = `/t/${destino.inquilino.id}`, seguro = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
          if (traslado.tipo === "sesion") {
            const id = randomBytes(24).toString("base64url");
            destino.db.crearSesion(hash(id), traslado.usuarioId);
            res.setHeader("Set-Cookie", `sesion_${destino.inquilino.id}=${id}; Path=${ruta}; HttpOnly; SameSite=Strict; Max-Age=2592000${seguro}`);
          } else if (traslado.tipo === "token") {
            res.setHeader("Set-Cookie", `oficina_${destino.inquilino.id}=${firmar(destino.cfg.SERVICIO_TOKEN)}; Path=${ruta}; HttpOnly; SameSite=Strict; Max-Age=2592000${seguro}`);
          }
        }
        return responder(res, 200, out ?? {});
      }
      // la oficina 2D del inquilino, armada en cada visita con la plantilla ACTUAL y las cifras de la
      // última corrida: así un despliegue nuevo se ve sin esperar a que corra Recepción.
      if (pathname === "/oficina") {
        if (esReceptor(ctx)) return redirigir(res, (r0.prefijo || "") + "/");
        const rutaEstado = join(ctx.raiz, "data", "estado.json");
        const estado = existsSync(rutaEstado) ? JSON.parse(readFileSync(rutaEstado, "utf8")) : { agentes: [] };
        const html = generarOficina({ raizProyecto, raiz: ctx.raiz, cfg: ctx.cfg, estado, marca: ctx.corridas?.marca || ctx.inquilino, prefijo: ctx.corridas?.prefijo ?? (r0.prefijo || "") });
        res.writeHead(200, cabeceras({ "Content-Type": TIPOS[".html"], "Cache-Control": "no-store" }, { html: true, marcoPropio: true }));
        return res.end(html);
      }
      return estatico(res, raizProyecto, pathname);
    } catch (e) {
      log(`API ${req.method} ${url.pathname}: ${e.message}`);
      responder(res, 500, { error: e.message });
    }
  });
  return servidor;
}

// archivos estáticos de la app web (ui/app), compartidos por todos los inquilinos
function estatico(res, raizProyecto, pathname) {
  const base = join(raizProyecto, "ui", "app");
  const archivo = normalize(join(base, pathname === "/" ? "index.html" : pathname));
  if (!archivo.startsWith(base + sep) || !existsSync(archivo)) return responder(res, 404, { error: "No existe." });
  res.writeHead(200, cabeceras({ "Content-Type": TIPOS[extname(archivo)] || "application/octet-stream" }, { html: extname(archivo) === ".html" }));
  res.end(readFileSync(archivo));
}

function normalizar(o) {
  if (o.contextos) return { contextos: o.contextos, raizProyecto: o.raizProyecto, log: o.log, agregarAmbiente: o.agregarAmbiente || null };
  const inquilino = o.inquilino || { id: "iasima", nombre: "IASIMA", color: null, logo: null, dominio: null, unico: true };
  return { contextos: [{ inquilino, db: o.db, corridas: o.corridas, programador: o.programador || null, director: o.director || null, cfg: o.cfg, raiz: o.raiz }],
    raizProyecto: o.raizProyecto || o.raiz, log: o.log };
}

const error = (codigo, mensaje) => ({ __error: codigo, mensaje });
// La cookie no lleva el token en claro sino un HMAC de él: sirve para entrar, no para leer el token.
const firmar = t => createHmac("sha256", "oficina-cookie|" + t).update(t).digest("hex");
const hash = t => createHash("sha256").update(String(t)).digest("hex");
const esc = s => String(s ?? "").replace(/[<>&"]/g, c => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c]));
function igual(a, b) { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && x.length > 0 && timingSafeEqual(x, y); }
function cookie(req, nombre) {
  const m = String(req.headers.cookie || "").split(";").map(s => s.trim()).find(s => s.startsWith(nombre + "="));
  return m ? decodeURIComponent(m.slice(nombre.length + 1)) : "";
}
function redirigir(res, a) { res.writeHead(302, cabeceras({ Location: a })); res.end(); }
function responder(res, codigo, obj) {
  res.writeHead(codigo, cabeceras({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }));
  res.end(JSON.stringify(obj));
}
// Hasta 1 MB; las rutas que reciben archivos (extractos, comprobantes) hasta 30 MB.
function leerCuerpo(req, max = 1e6) {
  return new Promise((ok, mal) => {
    let s = "";
    req.on("data", c => { s += c; if (s.length > max) { mal(new Error("Cuerpo demasiado grande")); req.destroy(); } });
    req.on("end", () => { try { ok(s ? JSON.parse(s) : {}); } catch { mal(new Error("JSON inválido")); } });
    req.on("error", mal);
  });
}
