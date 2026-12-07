# Plugin «Oficina Hacienda»

La Oficina contable desde el Claude de quien declara. Dos cosas:

1. Lleva al portal TRIBU-CR las declaraciones de IVA (formulario 150) que la Oficina ya preparó, las
   deja como **borrador**, relee cada casilla y lo reporta a la Oficina. Presentar y pagar siguen
   siendo clics de una persona, que entra al portal con su propio usuario: el plugin no conoce ni
   guarda credenciales.
2. Responde, en **solo lectura**, cómo va cada cliente: estado de la Oficina y de Odoo, hallazgos de
   cada agente, cierre de mes, reglas de la firma, y una vía al Director de la Oficina. No duplica
   conocimiento: las reglas y las cifras viven en la Oficina; el plugin las lee.

## Qué trae

| Componente | Qué hace |
| --- | --- |
| Skill `declarar-iva` | El paso a paso en el portal, las reglas (nunca presentar, nunca cambiar cifras) y la tabla casilla → campo del portal, levantada del formulario real |
| Skill `oficina` | Cuándo usar cada lectura de la Oficina, cómo responder (cifras de la corrida, quién destraba cada pendiente) y qué no hacer nunca (aprobar, aplicar, enviar) |
| Servidor MCP `oficina` | `declaraciones_pendientes` (filtra por compañía), `declaracion`, `registrar_carga`, `registrar_presentacion` (con el saldo de la Cuenta Tributaria, retenciones y pago), `ficha_iva`, `guardar_ficha_iva`, `estado_oficina`; y desde v0.4 `hallazgos`, `cierre_de_mes`, `companias`, `reglas_firma`, `preguntar_director` |

Necesita **Claude in Chrome** para actuar en el navegador de la persona, con permiso solo para el
sitio de Hacienda.

## Variables

| Variable | Valor |
| --- | --- |
| `OFICINA_URL` | Dirección de la Oficina: `http://127.0.0.1:4180` en la misma PC, o la del túnel (con `/t/<inquilino>` si hay varios) |
| `OFICINA_TOKEN` | Su token personal (`ofi_…`): se crea en la Oficina → Hacienda → «Token para el plugin» y se muestra una vez. Lo que el plugin haga queda a su nombre; se revoca desde ahí mismo. (Vacío si corre local sin usuarios) |
| `OFICINA_QUIEN` | Nombre que queda en la auditoría, p. ej. `plugin (Victor)` |

## Flujo

1. La Oficina (agente Hacienda) prepara los paquetes y el juez los marca. Pestaña **Hacienda**.
2. El plugin toma las pendientes en verde o amarillo, las carga como borrador y relee.
3. La Oficina compara lo leído con el paquete (y con el prellenado de Hacienda) y baja el semáforo si algo no calza.
4. Una persona aprueba en la Oficina, con su nombre.
5. La persona toca Presentar en el portal; el plugin registra el número.

v0.5 (2 dic 2026) incorpora la propuesta de Victor: compras brutas y proporción solo para control, el crédito esperado como lo
calcula el portal (prorrata o tarifa reducida), el saldo a favor como libro de saldos en la ficha del cliente (nunca casilla),
la ficha de IVA por cliente con el nombre exacto en el portal, el carril alterno (resumen CSV) para los clientes fuera de
Odoo, y el modo comparación para el piloto en paralelo.

Primera sesión real contra el portal: 30 nov 2026, en modo consulta (sin escribir). `skills/declarar-iva/references/casillas-150.md`
tiene el formulario 150 de TRIBU-CR tal como es (cinco secciones, acordeones por tarifa, nombres exactos de los campos) y
lo que se aprendió: el portal recalcula el IVA desde la base, no hay tarifas transitorias ni campo de saldo anterior, y
sin ventas manda el IVA soportado a gasto salvo que se marque «requiero usar créditos». Las bases y el IVA de una compañía
cuadraron con Odoo al colón (la Oficina suma en colones, también las facturas en dólares).

## Red: el proxy de la app de Claude

La app de Claude lanza el plugin dentro de su entorno de trabajo, cuya única salida a internet es un proxy que
filtra por dominio (variables `https_proxy`/`HTTPS_PROXY`). El `fetch` de Node no usa esas variables, así que
desde v0.5.1 el servidor abre un túnel `CONNECT` por el proxy cuando existe (y va directo cuando no). Si la
organización tiene lista de dominios permitidos, el dominio de la Oficina (p. ej. `*.up.railway.app`) debe
estar en claude.ai → Admin settings → Capabilities; si no, el proxy responde 403 al CONNECT. La herramienta
`diagnostico_conexion` muestra DNS, proxy, certificado y la respuesta de la Oficina, sin el token.

## Certificados: antivirus o filtro de red en la PC

Cuando el plugin va directo (sin proxy) y falla con `UNABLE_TO_VERIFY_LEAF_SIGNATURE`, algo en la PC
(antivirus, filtro de red de la empresa) interpone su propio certificado en las conexiones de la app de Claude.
Node solo confía en su lista propia, y la app no le pasa al plugin `NODE_OPTIONS` ni `NODE_EXTRA_CA_CERTS`, así
que no se arregla con variables de Windows. Desde v0.5.3 el servidor carga además los certificados del sistema
(Windows/macOS) al arrancar, con Node 22.19 o 24.5 en adelante; con un Node más viejo lo dice en
`diagnostico_conexion` → `ca.modo`. El diagnóstico muestra también `certificado`: emisor, sujeto, cadena y si Node
lo acepta; si el emisor no es el de la Oficina (Let's Encrypt, Google Trust Services, Cloudflare) sino el del
antivirus, ya se sabe quién lo interpone.

## Tiempos

`preguntar_director` espera hasta 10 minutos: cuando el Director corre un agente sobre las 91 compañías tarda
más que una consulta normal. Si aun así se agota, la corrida sigue en el servidor y `estado_oficina` o
`hallazgos` la muestran al rato. Las demás herramientas esperan 30 s. `estado_oficina` trae la última corrida
de cada agente resumida (alertas sin detalle, desde v0.5.2); el detalle está en `hallazgos`.

## Descargar e instalar (quien declara, una sola vez)

1. **Claude in Chrome**: en Chrome, instale la extensión desde claude.ai/chrome y entre con su cuenta de Claude. Al
   abrir TRIBU-CR por primera vez con el plugin, la extensión pide permiso para ese sitio: Permitir.
2. **Node.js** 20 o más nuevo en esa computadora (nodejs.org).
3. **Dónde está la Oficina**: variables de entorno de la cuenta `OFICINA_URL` (la dirección de la Oficina, con
   `/t/<inquilino>` si hay varios), `OFICINA_TOKEN` (su token personal, creado en la Oficina → Hacienda → «Token para el plugin») y `OFICINA_QUIEN` (su nombre, p. ej.
   «plugin (Victor)»); o, si la app de Claude no le pasa las variables al plugin, un archivo `oficina-hacienda.json`
   en su carpeta personal (`C:\Users\<usuario>\` o `~`): `{ "url": "…", "token": "…", "quien": "…" }`.
4. **Descargar**: en la Oficina, pestaña Hacienda → «Descargar el plugin» (`oficina-hacienda.plugin`, siempre la
   versión desplegada). En la app de Claude: Customize → Plugins → Add → Upload plugin → activar → reiniciar la app.
5. **Comprobar**: en Cowork, «revisá el estado de la Oficina». La pestaña Hacienda muestra el chip del plugin en
   verde («conectado · hace un momento») y en la lista de plugins de Cowork el servidor `oficina` aparece conectado.

## Empaquetar a mano (solo si no se puede descargar de la Oficina)

```
cd plugin/oficina-hacienda && zip -r ../oficina-hacienda.plugin . -x "*.DS_Store"
```
