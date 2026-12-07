# Oficina IASIMA

Agentes que operan el buzón de factura electrónica de Odoo **desde fuera de la plataforma**.
Corren en su máquina (Mac o Windows), no dentro de Claude.

## Arrancar

```bash
npm install          # solo la primera vez (habilita el envío de correo)
cp .env.example .env # y complete la conexión a Odoo
npm run recepcion    # Marta lee el buzón y regenera "Oficina IASIMA.html"
npm test             # 30 pruebas, sin tocar Odoo
```

Sin credenciales se puede probar todo contra un Odoo de mentira:

```bash
ODOO_SIMULADO=test/simulado/instancia.json npm run recepcion
```

En Mac: doble clic en `Correr agente.command`. En Windows: `Correr agente.cmd`. Ver `GUIA.md`.

## El servicio (la app)

```bash
npm run servicio     # http://localhost:4180
```

Un solo proceso: base de datos (SQLite incorporado en Node, `data/oficina.db`), los agentes,
el calendario y la app web. Todo lo que un agente encuentra queda en la base, y todo lo que
escribe en Odoo o manda por correo pasa antes por una persona:

| Pantalla | Qué se hace ahí |
|---|---|
| **Inicio** (antes «Tablero») | Cifras de la última lectura del buzón, lo que espera aprobación, alertas, compañías y receptores con casos abiertos. «Lo último que se hizo» junta las corridas de los agentes y las acciones de las personas, lo más reciente primero (el detalle completo sigue en Corridas y Auditoría). A la derecha, la oficina 2D en vivo y el estado del servicio. Arriba, el interruptor **Día / Noche** (queda guardado en el navegador; la oficina 2D lo sigue). «Actualizar el buzón» corre Recepción; el resto de agentes está en «Correr otros agentes» (solo leen y proponen). |
| **Casos** | Un caso por documento y receptor. Filtro por receptor, compañía, frente (afuera/adentro). «Resuelto» lo marca una persona; la corrida siguiente no lo pisa, y lo que deja de aparecer en Odoo se cierra solo. |
| **Aprobaciones** | Las propuestas de Cuentas, línea por línea. Aprobar / rechazar; «Aplicar en Odoo» corre el agente en escritura **solo sobre lo aprobado** de esa compañía. |
| **Correos** | Los borradores de Victor con vista previa. Aprobar / rechazar; enviar en prueba (todo a su correo) o de verdad. |
| **Director** | Chat. Con `CLAUDE_API_KEY`, un modelo de lenguaje decide qué agente atiende, lo corre como herramienta y responde con cifras («¿qué le reclamo a los proveedores de RV?», «revisá las cuentas de Ceiba», «¿en qué cuenta debería ir la factura de Rostipollos?»: `revisar_factura` explica línea por línea lo que Cuentas haría). **Memoria**: cada persona retoma su conversación al volver (la misma en la app y en la oficina 2D), con 30 días de historial y un resumen de lo hablado antes. **Reglas dictadas**: «todo lo de este proveedor va a 5.04.17.01» queda como regla propuesta en Aprobaciones; al aprobarla se guarda en `data/reglas.json` y Cuentas propone cada línea afectada. Sus herramientas son de solo lectura y propuesta: no puede escribir en Odoo ni enviar correos. Sin clave, es el Director de palabras clave. |
| **Usuarios** (contable) | Alta de receptores y contables, y **enlace de acceso** de un solo uso (3 días): se envía por correo si hay SMTP y siempre queda para copiarlo. Desactivar cierra sus sesiones. |
| **Corridas** y **Auditoría** | Qué corrió, cuánto tardó, qué encontró; y quién aprobó, rechazó, aplicó o envió qué, y cuándo. |

API en `/api/*` (JSON). Con `SERVICIO_TOKEN` en `.env` o con usuarios con contraseña, **todo** (lectura incluida)
exige entrar: las personas con correo y contraseña; el plugin y la API con `Authorization: Bearer <token personal>`
(`ofi_…`, que cada contable crea en Hacienda → «Token para el plugin», se muestra una vez y se revoca uno a uno; lo
que haga queda a su nombre, y no escribe en Odoo). El `SERVICIO_TOKEN` queda para el primer alta y para clientes
de máquina (`POST /api/entrar {token}` lo deja en una cookie firmada); con él, `X-Quien` nombra a quien decide.

**Usuarios y contraseñas.** Cada persona entra con su **correo y contraseña**. Un contable la crea en la pestaña
Usuarios: la Oficina genera una contraseña temporal (se muestra una sola vez), la persona la cambia al entrar, y
«Nueva contraseña» la reinicia cerrando sus sesiones; el botón «Contraseña» de la cabecera cambia la propia. Las
contraseñas se guardan con scrypt y sal; mínimo 10 caracteres. El enlace de un solo uso sigue existiendo como
alternativa (correo si hay SMTP). **La pantalla de entrada no pide el token.** Solo la primera vez, cuando la
Oficina no tiene ningún contable con contraseña, muestra «Primera vez»: con el token del servicio se crea el primer
contable (correo, nombre y contraseña propia) y queda dentro; a partir de ahí el token es para la API y el plugin, y
crear contables o reiniciar contraseñas pide la sesión personal de un contable. Quien administra el servicio
puede darse de alta sin pedírselo a nadie con `ADMIN_CORREO` (+ `ADMIN_NOMBRE`, `ADMIN_CLAVE`) en las
variables: al arrancar se crea ese contable con contraseña temporal, que se cambia al entrar.

**Modo ensayo de correo.** Con `CORREO_PRUEBA=alguien@firma.cr`, todo lo que la Oficina enviaría (reclamos de
Comunicación, recordatorios de Cartera, resumen de Hacienda, enlaces de acceso, reporte diario) va a ese buzón
con el destinatario original en el asunto (`[ENSAYO · iba a …]`), aunque se pulse «Enviar de verdad». Así se
prueba de punta a punta sin tocar a un cliente. El Estado del servicio y la pestaña Correos lo dicen. Vacío =
envío real.

**Ambientes.** La misma Oficina puede estar conectada a varios Odoo (la copia de IASIMA, SIMA, otro cliente).
Además de `INQUILINOS` y las variables `<ID>_ODOO_*`, un contable puede **agregar un ambiente desde la app**
(pestaña Ambientes): identificador, nombre, dirección de Odoo, base de datos, usuario y contraseña o clave de
API, con «Probar conexión» antes de guardar. Queda en `inquilinos/ambientes.json` (en el volumen del host,
nunca en el repositorio) y entra en caliente, con su carpeta, su base, su calendario y sus usuarios: los
contables del ambiente actual se copian al nuevo con su misma contraseña. El selector de la cabecera cambia
de ambiente llevando la sesión; «Salir» cierra la sesión personal y la del token de una vez. Agregar
ambientes desde afuera pide sesión personal (no el token).

**Roles.** Un **receptor** (el correo que recibe las facturas en el buzón) entra con su enlace y ve solo lo suyo:
sus compañías, sus casos (y puede marcarlos resueltos, firmados con su nombre) y los avisos aprobados o enviados
dirigidos a él; nada de propuestas, corridas, Director ni oficina 2D. Un **contable** ve y hace todo. El token de
servicio sigue valiendo como contable sin nombre fijo (modo local). Las sesiones viven 30 días en una cookie. Calendario: `CORRIDA_DIARIA=07:00`
corre Recepción y Comunicación (borradores) todos los días; `CONCILIACION_SEMANAL=1` corre Conciliación los lunes.

La oficina 2D sigue existiendo: dentro de la app (pestaña **Oficina 2D** y el piso en vivo del Inicio; `/oficina?escena=1` muestra solo el piso), sola en `/oficina`, o `Oficina IASIMA.html` con doble clic.

El menú de la app va a la izquierda, agrupado: Trabajo diario (Inicio, Casos, Aprobaciones, Correos, Director, Oficina 2D), Cierre (Cierre de mes, Hallazgos, Hacienda), Libros (Extractos, Diferidos, Activos fijos) y Sistema (Corridas, Autonomía, Auditoría, Usuarios).

**Varios inquilinos.** La misma app atiende varias firmas, cada una con su Odoo, su base, sus reglas,
su calendario, su Director y su marca: `INQUILINOS=iasima,sima` y `IASIMA_ODOO_URL=…`, `SIMA_ODOO_URL=…`
(cualquier `<ID>_VARIABLE` pisa la global para ese inquilino; `<ID>_NOMBRE`, `_COLOR`, `_LOGO`, `_DOMINIO`
son la marca). Se entra por `/t/<id>/` o por el dominio del inquilino; la raíz muestra el selector.
Los datos de cada uno viven en `inquilinos/<id>/`. Sin `INQUILINOS`, todo funciona como antes.

**Desplegar**: ver `DESPLIEGUE.md` (Railway/Render/Fly con Docker; por qué no Vercel; flujo PR → pruebas → despliegue).

## Qué hay aquí

| Archivo | Qué hace |
|---|---|
| `src/odoo.js` | Cliente JSON-RPC. `leer()` solo acepta métodos de lectura, siempre; `escribir()` exige permiso explícito. `leerTodo()` pagina sin límites fijos. Timeout y reintentos. |
| `src/odoo-simulado.js` | El mismo cliente, pero sobre un JSON local. Para pruebas. |
| `src/lib/clave.js` | La clave de 50 dígitos de Hacienda: tipo de documento, cédula del emisor, fecha. Puro. |
| `src/lib/correo.js` | Receptores, remitentes, deduplicación de documentos, causas dominantes. Puro. |
| `src/agents/recepcion.js` | **Marta**. Lee el buzón de todas las compañías, cuenta, verifica tiquetes, consolida por receptor. Deja `data/bandeja-victor.json` y `data/companias.json`. |
| `src/agents/comunicacion.js` | **Victor**. Redacta un correo por receptor. Sin `--enviar` no manda nada. |
| `src/agents/conciliacion.js` | Cruza cada clave del buzón contra `account.move.e_key`. |
| `src/agents/cuentas.js` | Revisa cuentas contables línea por línea. **Único que escribe**, y solo con `--aplicar` + `PERMITIR_ESCRITURA=si`. |
| `src/director-core.cjs` | El Director: decide qué agente ejecuta una instrucción. **Única implementación**: Node la importa y `run.js` la incrusta en la oficina. |
| `src/run.js` | Punto de entrada por terminal. Reporte HTML/JSON, `data/estado.json`, regenera la oficina, correo opcional. Candado contra corridas simultáneas. |
| `src/oficina.js` | Genera la oficina 2D con cifras, Director y marca (la usan `run.js` y el servicio). |
| `src/servicio/inquilinos.js` | Varios inquilinos: configuración por prefijo, raíces separadas, enrutamiento por `/t/<id>` o dominio. |
| `Dockerfile`, `fly.toml`, `render.yaml`, `DESPLIEGUE.md`, `.github/workflows/` | Despliegue (Fly.io, Render, Docker) y CI. |
| `src/servicio/` | **La app**: `db.js` (SQLite), `corridas.js` (corre agentes y persiste; aplica aprobadas; envía aprobados), `programador.js` (calendario), `director-llm.js` (Claude con los agentes como herramientas), `api.js` (HTTP), `index.js` (arranque). |
| `ui/app/index.html` | La app web que sirve el servicio. |
| `scripts/construir-catalogo.js` | Arma `data/catalogo-cuentas.json` desde el histórico de Odoo (sin Excel). |
| `data/roster.json` | El contrato de cada agente. El Director lo lee. |
| `data/reglas-firma.md` | Las reglas duras de registro y de cierre de la firma (internet a 5.04.02.04, restaurante a Relaciones públicas, meses entregados no se tocan, controles B3, vidas útiles). El Director las lleva en cada conversación; se editan a mano, sin reiniciar. Cada inquilino puede tener su copia en `inquilinos/<id>/data/`. |
| `data/reglas.json` | Decisiones humanas sobre cuentas. Mandan sobre el histórico. |
| `ui/plantilla.html` | La oficina 2D. `run.js` la rellena y escribe `Oficina IASIMA.html`. |
| `test/` | Pruebas (`node:test`) y el Odoo simulado (`test/simulado/`). |

## Qué hace cada agente

**RECEPCIÓN (Marta)** — solo lectura. Entra a `bdt.invoice.email` de todas las compañías
(Odoo solo muestra la activa; el agente las ve todas), cuenta el desenlace de cada correo
(`done`, `isticket`, `error`, `rejected`, `vatiderror`, `duplicate`, `process`), verifica que lo
marcado como tiquete sea tipo `04` en la clave y que ningún `04` se haya registrado como factura,
detecta buzones sin ingesta, ordena las compañías por tasa de registro, y consolida por receptor
dos paquetes: lo que hay que reclamarle al establecimiento (tiquetes, rechazados) y lo que tiene
que revisar un humano adentro (duplicados, errores, en cola, cédulas inválidas).

**COMUNICACIÓN (Victor)** — no entra a Odoo. Toma la bandeja de Marta y redacta un correo por
receptor. Los borradores quedan en `reportes/borradores-victor-<fecha>/`. Con `--enviar` manda
todo a `REPORTE_PARA` (prueba); con `--enviar --a-los-receptores` manda de verdad.

**CONCILIACIÓN** — solo lectura. Todo correo `done` debería tener su factura en los libros.
Lista los que no.

**CUENTAS** — escribe, con permiso. Para una compañía (`--empresa=<id o nombre>`), abre cada
factura de proveedor en borrador o publicada y clasifica cada línea con la **guía de Victor**
(`docs/guia-clasificacion-cuentas.md`, en código en `src/clasificador.js`): regla propia del cliente →
naturaleza del gasto (qué dice la línea y qué tipo de proveedor es) → historial (el del cliente y el consenso
entre clientes, `data/referencia/`) → consulta al contador. Nunca propone un comodín. Lo que cierra solo va a
propuestas; lo dudoso, a **Aprobaciones → Consultas al contador**. Con `--aplicar` y `PERMITIR_ESCRITURA=si`
las aplica: borrador → corrige → confirma; publicada → restablece → corrige → confirma, pero solo
si la cuenta actual es un "cajón de sastre" o hay regla humana. Nunca toca facturas pagadas.
Verifica después de escribir. Recuerda lo revisado en `data/revisadas.json` (`--revisar-todo` lo ignora).

**Fase 3A, solo lectura** (pestaña **Hallazgos**; corren solos: Diagnóstico cada día con Recepción, el resto una vez por semana con Conciliación):

- **DIAGNÓSTICO** — reconoce la causa de cada correo con problema en el buzón (periodo fiscal cerrado, impuesto que no existe, medio de pago, factura a otra cédula, proveedor repetido o inexistente, XML dañado, reenvíos), dice qué hacer y quién, y separa lo que es configuración de lo que hay que pedirle al emisor. Da los pendientes concretos: qué mes abrir en qué compañía, qué impuesto crear.
- **RECURRENTES** — por compañía y proveedor, lo que se factura todos los meses; avisa lo que faltó en el último mes cerrado, los montos fuera de lo normal y el gasto **registrado dos veces** (con la factura y otra vez con el pago o un asiento manual, por proveedor y mes) (`RECURRENTES_VENTANA`, `RECURRENTES_MINIMO`, `RECURRENTES_DESVIO`, `RECURRENTES_MES`).
- **BANCOS** — estado de las conciliaciones bancarias del módulo de TecnoDEM por cuenta: al día, atrasada, solo borradores, nunca conciliada (con movimiento), partidas pendientes, fechas en el futuro.
- **DOCUMENTOS** — notas de crédito de compra y venta sin ligar a la factura que corrigen (propone el vínculo por clave o consecutivo) y huecos en los consecutivos de venta.
- **CIERRE** — cuentas puente (salarios, CCSS, IVA, retenciones, renta, transitorias; reconocidas por nombre según `data/referencia/cuentas-puente.json`, más las cuentas que usan los impuestos) cuyo saldo es más viejo que su plazo: lo que no se liquidó. Y el IVA del mes por compañía: débito, crédito, neto, IVA no acreditable, IVA cargado a cuentas que no son de IVA, facturas del mes en borrador y diferencia con el Reporte IVA de TecnoDEM si existe (`CIERRE_MES`, `CIERRE_VENTANA`, `CIERRE_TOLERANCIA`).
- **ESTADOS** — balance de situación y estado de resultados (mes, año y últimos meses) de cada compañía por tipo de cuenta de Odoo, con vista imprimible; avisa cajas o bancos en negativo, proveedores o clientes del lado contrario, años anteriores sin cerrar, borradores del mes y balances que no cuadran (`ESTADOS_MES`, `ESTADOS_VENTANA`).

**Fase 3B — asientos de diario** (pestaña **Aprobaciones → Asientos propuestos**). Asientos sin comprobante electrónico, que no pasan por Hacienda. **CIERRE** propone el que liquida cada cuenta puente que arrastra (salarios, CCSS, retenciones; el IVA compensa con el crédito fiscal arrastrado y paga el resto), con la cuenta de banco y el diario que esa cuenta usó en sus pagos del último año; si no hay historial y la compañía tiene más de un banco, queda «por definir». El Director también los recibe dictados (`proponer_asiento`, cuentas por código). Un contable revisa monto y fecha contra el estado de cuenta, elige el banco y aprueba; al aprobar se valida contra Odoo (cuentas de la compañía y vigentes, diario, cuadre, **periodo fiscal abierto**). Crear en Odoo requiere `PERMITIR_ESCRITURA_ASIENTOS=si` (aparte de `PERMITIR_ESCRITURA`): se crea en borrador (con `ASIENTOS_PUBLICAR=si`, publicado), se relee y se verifica línea por línea. La cola no duplica: una propuesta abierta por cuenta, que se actualiza en cada corrida; lo rechazado no vuelve ese mes; lo que dejó de arrastrar pasa a obsoleto.

**CAMBIARIO** (fase 3B, ítem 17) — al cierre del mes revalúa, por compañía, los bancos con moneda propia y los documentos abiertos de clientes y proveedores en moneda extranjera, con el tipo de **venta del BCCR del último día del mes** (decisión del contador): la Oficina lo toma de Hacienda (`api.hacienda.go.cr/indicadores/tc`, que republica el del BCCR), lo guarda día a día en `data/tipos-cambio.json` en la corrida diaria y usa el del último día; `CAMBIARIO_TASAS` (`AAAA-MM=colones`) lo fija a mano y manda; sin ninguno usa el de Odoo (`res.currency.rate`) y lo avisa en cada asiento. Propone el asiento contra las cuentas de ganancia y pérdida cambiaria de la compañía, en su diario de diferencias de cambio, con **reversión automática el día 1** del mes siguiente (al aplicarlo se crean los dos asientos). El de un mes reemplaza al anterior sin aplicar. Informa las cuentas con dólares sin moneda configurada (no se revalúan) y las compañías sin cuentas de diferencial (contrapartida por definir). `CAMBIARIO_MES`, `CAMBIARIO_MINIMO`, `CAMBIARIO_TASAS`.

**DIFERIDOS** (fase 3B, ítem 15; pestaña **Diferidos**) — pólizas, alquileres y licencias pagados por adelantado se registran en la app (uno por uno, por el Director con `registrar_diferido`, o subiendo la hoja del cliente como CSV con encabezados flexibles: compañía, descripción, cuenta activo, cuenta gasto, monto, meses, inicio, referencia; montos como 1.200.000 o 1,200,000.50). Las cuentas se validan por código en el plan de cada compañía. Cada mes el agente arma, por compañía, el asiento con la cuota lineal de cada uno (la última absorbe el redondeo) y las cuotas atrasadas; cada línea dice qué meses cubre, así que lo ya creado en Odoo no se repite y el asiento de un mes reemplaza al anterior sin aplicar. `DIFERIDOS_MES`.

**DEPRECIACIÓN** (fase 3B, ítem 16; pestaña **Activos fijos**) — en IASIMA no hay activos en Odoo y la depreciación se hace a mano (mensual o trimestral). Los activos se registran en la app (formulario, Director con `registrar_activo` o CSV: costo, residual, vida en meses o años, inicio, cuentas de depreciación acumulada y gasto, y «depreciado hasta» si ya se venía haciendo a mano). Sin vida, se usa la **estándar de la firma** según la categoría o la descripción (muebles 10 años, cómputo 5, vehículos 10, inmuebles 50, equipo de estación de servicio 10; los terrenos no se registran) y una **revaluación** toma la vida que le queda al activo asociado (`activo_asociado`: número o descripción). Cada mes el agente propone por compañía la depreciación lineal (con meses atrasados); **si la compañía ya registró depreciación a mano ese mes en la misma cuenta de gasto, no propone** y lo avisa. Baja por mes (se deprecia hasta ese mes). `DEPRECIACION_MES`.

**CARTERA** (ítems 9 y 10; Hallazgos) — antigüedad de cuentas por cobrar y por pagar por compañía a una fecha de corte (por vencer, 1–30, 31–60, 61–90, 91–180, más de 180), clientes con facturas vencidas, pagos a proveedores que vencen en los próximos días y notas de crédito sin aplicar. Redacta un **recordatorio de cobro por cliente** en nombre de la compañía (respuesta al correo de la compañía), que queda como borrador en **Correos**: nada sale sin aprobación, y la corrida siguiente reemplaza los no enviados. `CARTERA_CORTE`, `CARTERA_DIAS_RECORDATORIO`, `CARTERA_MINIMO`, `CARTERA_PROXIMOS`.

**CALIDAD DE DATOS** (Hallazgos) — revisa los contactos de todas las compañías: cédulas repetidas en la misma compañía (lo que hace fallar el buzón con «supplier exists more than once»; dice cuál conservar al fusionar: el de más documentos), posibles duplicados por nombre normalizado, cédulas inválidas para su tipo (física 9, jurídica 10, DIMEX 11–12, NITE 10, solo dígitos), terceros con documentos y sin cédula, clientes facturados sin correo, correos inválidos y archivados con documentos. No corrige nada.

**EXTRACTOS** (fase 3C, ítems 1, 7–10 y 13; pestaña **Extractos**) — se sube el estado de cuenta del banco en CSV, TXT o Excel (.xlsx; un .xls antiguo hay que guardarlo como .xlsx) eligiendo su diario de banco. No hay un formato escrito por banco: se busca la fila de encabezados, se reconocen las columnas por nombre (fecha, descripción, referencia, débito y crédito, o monto con signo o con tipo D/C, saldo), fechas día/mes/año (se detecta mes/día), montos a la costarricense o a la inglesa, filas de saldo y descripciones partidas en dos filas; lo que no se reconozca se indica a mano en la vista previa. Si trae saldo, cada movimiento se cuadra contra el anterior (y si solo cuadra con los signos al revés, se invierten con aviso). Cada movimiento lleva una huella: subir extractos que se traslapan no duplica nada. Al importar corre el agente, que empareja cada movimiento con los apuntes de la cuenta del banco en Odoo (mismo monto, ±7 días; la referencia y el texto desempatan) y clasifica lo que falta: **cargos bancarios** e **intereses** (un asiento por banco y mes, con la cuenta de gasto o ingreso que ese banco usó antes para lo mismo; si no hay historial, se escribe el código), **transferencias entre cuentas propias** (salida en un banco y entrada en otro de la misma compañía: banco contra banco) y **cobros y pagos** (la factura abierta con ese saldo; no se propone asiento porque registrar un pago espera a TecnoDEM). Por banco compara el saldo del extracto con el de libros y separa lo que explica la diferencia: movimientos del banco sin registrar y apuntes en libros que el banco no muestra (en tránsito). Los movimientos que el contador ya subió al **módulo de conciliación de TecnoDEM** (`taerp.bank.line`, uno por conciliación; en IASIMA, 63 000 líneas de 22 compañías) se traen solos en cada corrida, sin pedir el archivo otra vez: una fila de extracto por conciliación, idempotente por huella, con la marca de si TecnoDEM ya la dio por conciliada (`EXTRACTOS_MESES` hacia atrás, `EXTRACTOS_MES`, `EXTRACTOS_TECNODEM=no` para apagarlo). Un movimiento se puede ignorar con motivo. Los asientos van a Aprobaciones como los demás; aplicado uno, sus movimientos quedan «registrados». No escribe en la conciliación de TecnoDEM (`taerp.bank.reconciliation`) ni toca bancos en moneda extranjera para proponer asientos (sí los empareja).

**Comprobantes en zip** (pestaña **Extractos**) — para los clientes que mandan sus facturas en un zip de PDF y XML: dice de cada XML de Hacienda (factura, nota de crédito o débito, tiquete, factura de compra; v4.3 y v4.4) a qué compañía corresponde por la cédula del receptor o del emisor, si Hacienda lo aceptó (cuando viene la respuesta en el zip), si **ya está en Odoo** (por la clave), en el buzón sin registrar (con su error) o **falta**, y qué PDF vino sin su XML. Solo lee: cargar documentos de FE espera a TecnoDEM. No guarda el archivo.

**CONTROLES** (Hallazgos → Controles de cierre de la firma; ítems «Candado», «Tardíos», «Salarios» y «±15 %» en el Cierre de mes) — los controles B3 que la firma aplica en cada cierre: **candados del periodo** por compañía (`hard_lock_date`/`fiscalyear_lock_date`; sin candado o atrasado se avisa, y al cerrar el mes el ítem pide ponerlo al fin de mes en Odoo), **arrastre retroactivo** (asientos de los últimos `CONTROLES_MESES` meses creados o modificados después de la entrega: la fecha real del cierre en la Oficina si existe, si no el día `CONTROLES_DIA_ENTREGA` del mes siguiente; por compañía y mes, con ejemplos y quién los tocó), **salarios por pagar en cero** al cierre, **cobros y pagos sin contacto**, y **variación de ±15 %** por cuenta de resultados contra el promedio de los 18 meses anteriores sin diciembre (`CONTROLES_VARIACION`, `CONTROLES_MINIMO`), **ventas sin costo de ventas** en compañías con inventario (y si el inventario subió en vez de bajar), y el **criterio de capitalización** (`CAPITALIZACION_UMBRAL` en colones, lo define el contador; compras del mes a gasto por encima, a activo fijo por debajo y las que quedan a ±`CAPITALIZACION_MARGEN` % se consultan). Además, **ningún asiento propuesto pasa la validación** si su fecha cae en un mes bloqueado en Odoo o cerrado en la Oficina: un mes entregado no se toca, se reporta y se escala.

**HACIENDA** (pestaña **Hacienda**; plugin `plugin/oficina-hacienda`) — prepara por compañía las declaraciones de TRIBU-CR del último mes cerrado desde Odoo: el **IVA (formulario 150)** casilla por casilla y por tarifa (ventas y compras con la tarifa de Hacienda de cada impuesto, IVA cobrado y pagado, IVA no acreditable, ventas y compras a clientes o con exoneración propia de TecnoDEM separadas como «autorizadas sin impuesto» para que base × tarifa cuadre con el débito, proporción de crédito calculada o confirmada, saldo a favor que arrastra de la declaración anterior aprobada), la **informativa 270** (compras del mes sin comprobante electrónico, por proveedor) y el acumulado de **renta (102)** por tipo de cuenta, marcado «por validar» hasta que el contador defina el mapeo. Cada paquete lleva el rastro de cada cifra (qué impuestos, cuántos documentos) y pasa por el **juez de reglas** (cuadre base × tarifa, impuestos sin tarifa, borradores del periodo, documentos rechazados o sin aceptar en Hacienda si la instancia lo expone, prorrata sin confirmar, exoneraciones vencidas usadas en el periodo, variación contra el mes anterior): semáforo verde, amarillo o rojo. Con `CLAUDE_API_KEY`, el **juez de IA** lee el paquete y agrega observaciones; no cambia cifras y solo puede empeorar el semáforo. Ciclo: preparada → revisada → **cargada** (el plugin la dejó como borrador en el portal y releyó cada casilla; lo que no calza, o difiere del prellenado de Hacienda, baja el semáforo) → **aprobada** (una persona, con nombre; en rojo exige nota; desde afuera con sesión personal) → **presentada** (el clic de presentar es de la persona; se registra el número). Los ajustes (proporción, saldo anterior, tarifa de renta, pagos parciales, retenciones) sobreviven a las corridas; si una corrida posterior da otras cifras después de cargar o aprobar, la declaración se marca «cifras cambiaron». «Notificar el resumen» deja en Correos un borrador con el total del periodo por compañía (`HACIENDA_NOTIFICAR`). Ítem «Declaración de IVA» en el Cierre de mes. `HACIENDA_MES`, `HACIENDA_JUEZ_MODELO`. El plugin se **descarga desde la pestaña Hacienda** (`/api/plugin/oficina-hacienda.plugin`, empaquetado al vuelo desde `plugin/oficina-hacienda`) y la pestaña muestra en verde cuando el plugin se conectó (cabecera `X-Plugin` en cada llamada). **Lo que no sale de Odoo vive en la ficha de IVA de cada cliente** (pestaña Hacienda; `/api/hacienda/fichas`): nombre exacto en el portal, factor de crédito fijado por el contador con su tipo (prorrata o tarifa reducida) y año, si sus ventas exentas o no sujetas dan derecho a crédito, particularidades, y el **libro de saldos** (saldo a favor en la Cuenta Tributaria y cuándo se confirmó). Sin factor, la Oficina calcula el crédito **como el portal**: compras brutas por tarifa × la tarifa que el portal aplica con las ventas del año anterior (la menor entre compra y venta; pleno a exportaciones y exoneradas; nada a ventas sin derecho); `det` es el impuesto determinado tal como lo muestra el portal y el saldo a favor es solo control (no se digita). En diciembre calcula el **factor del año siguiente**. Los clientes que no están en Odoo entran por el **carril alterno**: un CSV de resumen por compañía y periodo (`/api/hacienda/importar`) que produce la misma declaración y pasa por el mismo juez, plugin y aprobación; una corrida de Odoo no la pisa.

**Plugin «Oficina Hacienda»** (`plugin/oficina-hacienda`, se empaqueta con `zip`): una skill con el paso a paso en TRIBU-CR (nunca Presentar ni Pagar, nunca cambiar cifras, nunca credenciales: la persona entra al portal con su usuario y Claude in Chrome trabaja en esa sesión) y un servidor MCP sin dependencias que habla con `/api/hacienda` (`OFICINA_URL`, `OFICINA_TOKEN`, `OFICINA_QUIEN`): pendientes, detalle, registrar la carga y el número de presentación. La correspondencia casilla → campo del portal está en `skills/declarar-iva/references/casillas-150.md` y se ajusta en la primera declaración real.

**Autonomía** (fase 4; pestaña **Autonomía**) — todo empieza con aprobación. Por tipo de propuesta × compañía (cierre, diferencial, diferidos, depreciación, cargos, intereses y transferencias de extractos, y clasificación de Cuentas) se mide, mes a mes, qué aprobaron las personas sin cambios, qué corrigieron antes de aprobar (ediciones en la auditoría), qué rechazaron y qué falló al crearse en Odoo. Es **candidato** cuando los dos últimos meses con decisiones son seguidos, cada uno con al menos `AUTONOMIA_MINIMO` aprobaciones y sin correcciones, rechazos ni fallos. Una persona le da la autonomía (desde afuera, con sesión personal; queda la evidencia en la auditoría) y desde la corrida siguiente lo nuevo de ese tipo se aprueba solo si pasa las mismas validaciones que al aprobar a mano; lo incompleto sigue esperando. Con `AUTONOMIA_APLICAR=si` (y `PERMITIR_ESCRITURA_ASIENTOS=si`) además se crea en Odoo; si un asiento aprobado solo falla, ese tipo × compañía pierde la autonomía de inmediato. Lo dictado al Director, los correos y los cambios al plan nunca son autónomos.

**Cierre de mes por cliente** (pestaña **Cierre de mes**; Director `cierre_mes`). Una lista por compañía y mes con 16 ítems que salen de la última corrida de cada agente y de la cola de la app: buzón, periodos fiscales, recurrentes, notas de crédito, cuentas (consultas y propuestas), borradores del mes, bancos, movimientos del extracto en libros, cuentas puente, IVA, diferencial cambiario, diferidos, depreciación, asientos por decidir y estados financieros. Cada ítem queda al día, pendiente, sin corrida del mes, no aplica o dado por bueno (con nota, en la auditoría). Sin pendientes, el mes se cierra y se guarda la foto de la lista; reabrir pide motivo. Un botón corre los once agentes del mes uno tras otro.

**Cambios masivos al plan de cuentas** (objetivo 5; pestaña **Aprobaciones → Cambios al plan de cuentas**, o pidiéndoselo al Director con `proponer_cambio_masivo`). Renombrar, recodificar, crear u obsoletar una cuenta en varias compañías a la vez. Antes de nada se valida el **formato del código de la firma** (un dígito de clase y dos dígitos por segmento, 5.04.17.01; la clase tiene que ir con el tipo de Odoo: 1 activo, 2 pasivo, 3 patrimonio, 4 ingresos, 5 gastos) y, al crear, que la **cuenta madre** exista y sea de la misma familia; una cuenta nueva con saldo obliga a ajustar la plantilla Excel del cliente y se avisa. La previsualización lee el plan de cada compañía (códigos comparados con `canon()`: 5.04.17.01 = 5.04.017.001.000.000) y marca cada una: lista, a revisar (nombre distinto de la mayoría, rama ausente, cuenta con movimiento reciente), otra cuenta (el código significa otra cosa; con «nombre actual» se excluye sola), no existe, conflicto (el código nuevo ya está ocupado). Se excluyen compañías una por una, se aprueba el cambio y, con `PERMITIR_ESCRITURA_CUENTAS=si`, se ejecuta: revalida cada compañía justo antes de escribir, escribe con el contexto de esa compañía y relee para verificar.

**DIRECTOR** — `node src/run.js director "revisá las cuentas de Ceiba"`. Puntúa a todos los
agentes con las palabras del roster, pregunta si hay empate, pide la compañía si falta.

## Seguridad

Por omisión el servicio solo escucha en esta PC; lo remoto (túnel, proxy, otra máquina) necesita `SERVICIO_TOKEN` o usuarios con contraseña (una vez creados, el token del servicio se puede quitar), y escribir en Odoo desde afuera necesita además la sesión personal de un usuario contable. Hay límite de intentos, protección CSRF y cabeceras de seguridad. Detalle y pasos a mano (usuario de servicio en Odoo, rotar claves, repositorio privado): `docs/seguridad.md`.

## Configuración — `.env`

| Variable | Para qué |
|---|---|
| `ODOO_URL`, `ODOO_DB`, `ODOO_USER`, `ODOO_PASSWORD` | Conexión. Use un **usuario de servicio con clave API**, no `admin`. |
| `ODOO_SIMULADO` | Ruta a un JSON `{ modelo: [registros] }`. Si está, no se toca la red. |
| `ODOO_TIMEOUT_SEGUNDOS` | Espera por respuesta antes de reintentar (60). |
| `REPORTE_PARA`, `REPORTE_DE` | A quién llega el reporte diario y desde quién. |
| `SMTP_*` | Vacío = no se envía correo. Para Gmail use una **contraseña de aplicación**. |
| `ALERTA_HORAS_SIN_INGESTA`, `ALERTA_PCT_MINIMO` | Umbrales de alerta. |
| `RECEPTORES_DOMINIOS` | Cambio de dominio de los receptores: `viejo.com=nuevo.cr`. La misma casilla en los dos dominios es un solo receptor (una carta, un usuario). Recepción avisa si ve la misma casilla en dos dominios sin declarar. |
| `ALERTA_REFERENCIA` | `ultimo-correo` mide la ingesta contra el correo más reciente (para la copia de pruebas, que está congelada). |
| `PERMITIR_ESCRITURA` | `si` habilita a CUENTAS a modificar Odoo (además de `--aplicar`). |
| `CATALOGO_CUENTAS` | Otro catálogo que no sea `data/catalogo-cuentas.json`. |
| `PUERTO`, `BASE_DE_DATOS`, `SERVICIO_TOKEN` | Del servicio: puerto (4180), ruta de la base (`data/oficina.db`), token para las acciones. |
| `CORRIDA_DIARIA`, `CONCILIACION_SEMANAL` | Calendario del servicio: hora local `HH:MM` y día de la semana (0 domingo … 6 sábado). Si la corrida falla, se reintenta a los 10 y a los 30 minutos y después se deja para mañana; el fallo sale arriba del Inicio en rojo (salud de la conexión) y en la tarjeta del agente en Hallazgos. |
| `CLAUDE_API_KEY`, `CLAUDE_WORKSPACE_ID`, `DIRECTOR_MODELO`, `DIRECTOR_MAX_PASOS` | El Director por modelo de lenguaje. Sin clave, Director de palabras. |
| `DIRECTOR_RETENCION_DIAS`, `DIRECTOR_TURNOS_COMPLETOS`, `DIRECTOR_MAX_CONTEXTO` | Memoria del Director: 30 días de historial por persona, cuántos turnos van completos al modelo y el tope de contexto. |

Las variables de entorno pisan al `.env`, así que se puede correr en un contenedor o en CI sin el archivo.

## Pendientes

- [ ] Crear el usuario de servicio con clave API y permisos mínimos; rotar la contraseña de `admin`.
- [ ] Validar con TecnoDEM el efecto de `button_draft` / `action_post` sobre facturas de compra
      con factura electrónica (mensaje de aceptación a Hacienda) antes de usar `--aplicar` en producción.
- [ ] Agentes Diagnóstico, Corrección y Reporte.
- [ ] Desplegar el servicio en un VPS (Docker) apuntando a producción.
