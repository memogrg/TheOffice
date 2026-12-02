---
name: declarar-iva
description: >
  This skill should be used when the user asks to "llevar las declaraciones de IVA al portal",
  "cargar el formulario 150 en TRIBU-CR", "preparar los borradores de IVA en Hacienda",
  "declarar el IVA de las compañías" or "registrar el número de la declaración". It takes the
  declarations the Oficina already prepared, fills them as DRAFTS in the TRIBU-CR portal inside
  the user's own browser session, reads every field back, and reports to the Oficina. It never
  clicks Presentar or Pagar.
metadata:
  version: "0.5.0"
---

# Declarar IVA (formulario 150) en TRIBU-CR

Llevar al portal, como **borrador**, cada declaración que la Oficina preparó. La persona entra al
portal con su propio usuario; el plugin no conoce ni guarda contraseñas. Presentar y pagar son
clics de la persona.

## Reglas que no se rompen

1. **Nunca** tocar «Presentar», «Enviar», «Firmar» ni «Pagar». Si un paso del portal solo ofrece
   presentar (sin guardar borrador), detenerse y avisar.
2. **Nunca** cambiar una cifra del paquete. Lo que no calce se reporta; lo corrige la Oficina.
   Se digitan **compras brutas**: la proporción la aplica el portal. Nunca escribir un crédito
   rebajado, ni la proporción, ni el saldo a favor de meses anteriores (ver `references/casillas-150.md`).
3. **Nunca** pedir, escribir ni guardar credenciales, códigos de seguridad ni la firma digital. Si
   el portal pide iniciar sesión o un código, pedirle a la persona que lo haga en el navegador y
   esperar.
4. Una compañía a la vez. Si el portal muestra otra compañía (otro nombre o cédula), no llenar nada.
5. Si algo del portal no se entiende (una pantalla distinta, un campo que no existe), detenerse en
   esa compañía, tomar captura, reportar con `registrar_carga` con `borradorGuardado: false` y la
   nota de lo que pasó, y seguir con la siguiente.

## Antes de empezar

1. Llamar `estado_oficina` para comprobar que la Oficina responde y ver el periodo.
2. Llamar `declaraciones_pendientes` (periodo que pida la persona, o el que dé la Oficina). Mostrar
   a la persona la lista: compañía, a pagar o a favor, semáforo. Confirmar con qué compañías seguir.
3. Pedirle a la persona que entre a la Oficina Virtual de TRIBU-CR (`https://ovitribucr.hacienda.go.cr`)
   en Chrome con su usuario, **en la pestaña del grupo de Claude**: el portal guarda la sesión por
   pestaña, así que una sesión abierta en otra pestaña no sirve (o que arrastre su pestaña al grupo).
   Comprobar con una captura que está dentro (arriba a la derecha dice «Hola, <nombre>») y que
   aparece como tercero autorizado de la compañía.

## Por cada declaración

1. Llamar `declaracion` con el id: ahí están las casillas (id, etiqueta, monto), el juez, los
   ajustes y la ficha del cliente (`paquete.extra.ficha`: nombre exacto en el portal, factor y su
   tipo, cómo clasifica sus ventas sin IVA, particularidades). Si no hay ficha, llamar `ficha_iva`
   y, si tampoco, pedirle a la persona el nombre exacto en el portal y guardarlo con
   `guardar_ficha_iva`. Leer `references/casillas-150.md` para saber a qué campo del portal va cada casilla.
2. En el portal, ir a Declaraciones → pestaña **Pendientes** → la fila «150 - Impuesto al valor
   agregado» del periodo (AAAAMM) → **Realizar**. Elegir la compañía por cédula, no por nombre
   parecido: la razón social es `nombreOvi` de la ficha (si no hay, la de Odoo). Si el periodo no está en Pendientes (ya está en **Realizadas**), no crear otra ni tocar
   **Rectificar** (el botón de cada fila de Realizadas abre «¿Está seguro de que quiere rectificar…?»:
   Cancelar): avisar y reportar. El formulario tiene cinco secciones que se recorren con «Siguiente»
   y acordeones por tarifa que hay que abrir; está en `references/casillas-150.md`.
3. Si el portal muestra valores **prellenados** (los que Hacienda arma desde las facturas
   electrónicas), anotarlos por casilla ANTES de escribir nada: van en `prellenado`.
4. Escribir el monto de cada casilla del paquete en su campo, en colones enteros, sin puntos ni
   símbolos. No escribir en campos que el paquete no trae.
5. Guardar como borrador. Confirmar que el portal lo dice (mensaje o estado «borrador»).
6. Releer cada campo del portal y armar `campos = { casillaId: valorLeído }`. Incluir siempre los
   totales y el impuesto a pagar o a favor que calcula el portal.
7. Tomar una captura de la pantalla completa del borrador (nombre: `150-<compañía>-<periodo>.png`).
8. Llamar `registrar_carga` con id, `campos`, `prellenado` (si hubo), `capturas`,
   `borradorGuardado: true` y, en `notas`, cualquier cosa rara. Leer la respuesta: si vienen
   `diferencias`, decirlas a la persona; la Oficina ya puso la declaración en rojo.

## Después: aprobar y presentar

- La aprobación se hace en la **Oficina → pestaña Hacienda**, con el nombre de la persona. El plugin
  no aprueba.
- Cuando la persona toque **Presentar** en el portal, leer el número de declaración del acuse y
  llamar `registrar_presentacion` con el id, ese número y lo que mostró el portal: impuesto del
  periodo, saldo a favor que quedó en la **Cuenta Tributaria**, retenciones de tarjeta y lo pagado.
  Ese saldo es el libro de saldos del cliente para el mes siguiente. Si la Oficina responde que no
  está aprobada, no insistir: avisar.
- **Diciembre** (se presenta en enero) agrega la Sección III, liquidación anual de la
  proporcionalidad: la Oficina no la prepara todavía; esa declaración la hace el contador a mano y
  el plugin solo registra el número y el saldo.

## Al terminar

Resumir en una tabla: compañía, a pagar, estado en la Oficina (cargada / con diferencias / no se
pudo), y lo que necesita a la persona. No pegar cifras de otras compañías en el chat de una.
