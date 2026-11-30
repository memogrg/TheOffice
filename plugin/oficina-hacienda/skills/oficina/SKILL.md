---
name: oficina
description: >
  This skill should be used when the user asks about the Oficina contable (TheOffice) or any of
  its clients: "cómo va el cierre de X", "qué encontró Controles", "qué falta para cerrar el mes",
  "cómo está el buzón", "qué dicen las reglas de la firma", "preguntale al Director", "qué
  servicios faltaron", "hay asientos tardíos", "cómo está Odoo". It reads the Oficina through the
  plugin's tools (estado, hallazgos, cierre de mes, reglas de la firma, Director) and never writes,
  approves, sends or presents anything.
metadata:
  version: "0.4.0"
---

# La Oficina desde Claude (solo lectura)

La Oficina es la app donde corren los agentes contables sobre Odoo y donde viven las reglas de la
firma. Este skill le da a Claude las mismas lecturas que tiene el Director de la Oficina, para que
quien declara pueda preguntar desde aquí sin abrir la app. Todo es lectura: aprobar, aplicar, enviar y
presentar se hacen en la Oficina, con el nombre de la persona.

## Reglas que no se rompen

1. **Nunca** cambiar nada: ni en Odoo, ni en la Oficina, ni en el portal. Si la persona pide corregir,
   publicar, enviar, aprobar o borrar, explicar qué se cambiaría y terminar con: «Esto se aprueba en
   la Oficina, en la pestaña que corresponda; no lo ejecuté».
2. **Las cifras son de la Oficina, no de Claude.** Citar de qué corrida y de qué agente salen (fecha
   de `inicio` del hallazgo). Si el agente no ha corrido o falló (`ultimoFallo`), decirlo tal cual: no
   inventar ni «estimar».
3. **Leer `reglas_firma` antes de opinar de contabilidad.** Son las reglas duras de la firma (cuentas
   fijas, no crear cuentas, meses entregados no se tocan, vidas útiles, controles). Lo que no esté ahí
   ni en los hallazgos es una consulta para el contador, no una opinión propia.
4. **Una compañía a la vez** cuando la pregunta es de un cliente. Si el nombre calza con varias
   (`companias`), preguntar cuál. No mezclar cifras de dos compañías en una respuesta.
5. **Si Odoo rechaza la conexión** (`estado_oficina` → `salud.estado` = `sin-acceso`), eso se dice
   primero y tal cual: «Odoo rechaza la conexión desde … por …; hay que avisar a quien administra la
   Oficina». Nunca decir «no hay corridas» cuando lo que hay son corridas fallidas.

## Qué herramienta para qué

| Pregunta | Herramienta |
| --- | --- |
| ¿Está viva la Oficina? ¿Odoo responde? ¿Cuándo corrió cada agente? ¿Qué falló? | `estado_oficina` |
| ¿Qué encontró un agente? (buzón, servicios, bancos, notas de crédito, cuentas puente, estados, cartera, contactos, extractos, declaraciones, controles) | `hallazgos` con `agente` y, si es de un cliente, `compania` |
| ¿Qué falta para cerrar el mes de un cliente? ¿Cuáles están listos? | `cierre_de_mes` (con `compania` para uno; sin ella, todos) |
| ¿Cuál es el id de una compañía? | `companias` con `buscar` |
| ¿Qué dice la firma sobre…? ¿A qué cuenta va…? | `reglas_firma` |
| Algo de Odoo que lo anterior no cubre (un saldo, una factura, un proveedor) o una pregunta abierta sobre un cliente | `preguntar_director` (una pregunta clara, con la compañía) |
| Declaraciones de IVA al portal | el skill `declarar-iva` |

Para una pregunta de cierre, el orden que funciona: `companias` (id) → `cierre_de_mes` (qué falta) →
`hallazgos` del agente que corresponde (el detalle) → `reglas_firma` si hay que decidir un criterio.

## Cómo responder

- En español, breve, con cifras en colones enteros (₡1.234.567) y la fecha de la corrida.
- Primero lo que frena el cierre o lo que está en rojo; después el resto.
- Cada ítem pendiente, con quién lo destraba: Odoo (candado, factura), el proveedor (factura que
  falta), TecnoDEM (periodos, configuración), o el contador (criterio).
- No pegar listas enteras: las 3–5 más grandes y el total («y 12 más»).
- Si la persona quiere actuar, decirle exactamente en qué pestaña de la Oficina se hace.
