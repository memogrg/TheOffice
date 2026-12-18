# Prioridades — Oficina IASIMA (TheOffice)

> Uno de los **3 proyectos prioritarios** de Memo (TheOffice, Cartera Plus, AuraCare).
> Objetivo: dejarlo listo lo antes posible. Este archivo lo leen Claude Code y Duet para saber dónde estamos.
> Los entregables están en orden; los marcados *(propuesta)* esperan confirmación de Memo.

## Estado (18-dic-2026)

- `main` al 18-dic (`2b93627`): integradas las correcciones de la revisión de Victor del 15-dic. **157 pruebas en verde.**
  - PR #14 (Error 30): IVA de importaciones (agencia aduanal o DUA) como crédito candidato, autorrepercusión aparte.
  - PR #19 y #20 (David): arrastre de DUA y «otros cargos» de la agencia como IVA del DUA, vía ficha.
  - PR #15 (Error 31): relacionadas y exclusiones «por decisión del cliente» desde la ficha; rojo solo si cambia el resultado o es
    grande. Un documento excluido por el cliente tampoco entra como crédito de importación.
  - PR #16: con derecho pleno el factor es 100.
  - PR #17: el cierre de mes aplica el factor de crédito al IVA del mes.
- Pendiente de una persona: volver a correr Hacienda en las 4 compañías que mostraban factor 100,01, para recalcular sus declaraciones.
- Bitácoras de Victor: siguen en la rama `log`; lo nuevo se integra con un PR por tanda.
- Ninguna compañía tiene ficha de IVA guardada todavía; Victor carga el factor de la compañía piloto.
- Bloqueado: escritura en Odoo (hasta que TecnoDEM confirme el ambiente de pruebas) y envío real de correo (SMTP).

## Próximos entregables (en orden)

Orden propuesto por Victor el 13-dic: primero lo que puede llevar a declarar un monto equivocado sin aviso.

1. **Juez — regla de cero ventas** (Error 28). *En `main` (PR #6).*
2. **Alerta de compras inusuales o de partes relacionadas** (Error 31) antes de tomarlas como crédito.
   *En `main` (PR #9 y #15): una factura ≥ 50 % de las compras del mes (y ≥ ₡1 M) → rojo; una relacionada de la ficha → amarillo, o rojo si cambia el resultado.*
3. **Compras que no son comprobante electrónico** (Error 30). *En `main` (PR #8 y #14): las compras sin clave (`e_key`) se apartan del 150
   (sin crédito), el juez las anota en amarillo con ejemplos y siguen yendo al 270.*
4. **Ventas por asiento resumen** (Error 27, pedido de Victor). *En revisión: sin facturas de venta, los asientos con ingreso
   e «IVA por pagar» entran al 150 con la tarifa deducida (IVA ÷ base); sin tarifa única quedan fuera y en rojo con el reparto
   sugerido si todo el IVA fuera al 13 %; con facturas además, no entran y se avisa. Los asientos manuales que tocan el IVA
   sin ingresos (ajustes de IVA no acreditable) se listan en la observación «ajustes-iva». En IASIMA 2026-09 hay 13 asientos
   resumen en 11 compañías: 3 son al 13 % puro, los demás mezclan gravadas y sin IVA (gasolineras, servicios médicos).*
5. **Compras y ventas sin IVA sin clasificar** (Errores 32–33). *En revisión (`fix/error-32-33-sin-iva-sin-clasificar`): las líneas de
   factura sin impuesto se agrupan por tercero y el juez las pide (amarillo); la regla se guarda en la ficha (`guardar_ficha_iva` →
   `sin_iva.proveedores` / `sin_iva.clientes`, por cédula o id, `*` = todos: ex, 0sd, 0cd, exo) y la próxima corrida las lleva a su
   casilla; la misma regla reclasifica el «Exento» de Odoo de ese tercero (Error 33).*
6. **Ficha IVA por cliente** (Errores 34 y 36). *En revisión (`fix/error-34-36-ficha-iva`): `guardar_ficha_iva` acepta
   `ventas_anio_anterior` (por tarifa; manda sobre Odoo para la proporción), `destino_compras` (si/no) y `ventas_exentas_fijas`
   (práctica del contador, entran a vex con observación).*
7. **Plugin — rectificaciones** (Errores 35 y 38). *En la misma rama: la referencia de casillas fija la pregunta «¿Conoce a qué tipo de
   ventas destinó las compras?» con `extra.destinoCompras` (nunca el valor por defecto) y documenta que la rectificación no tiene borrador
   (se digita, se relee, `registrar_carga` sin guardar, Cancelar). Plugin 0.6.1.*
8. **Comparador — casilla #637** (Error 29). *En revisión: `cex` leído del portal se compara contra `cex + c0cd`.*

Agregados por Victor el 13-dic (sin orden asignado todavía):

- **Reporte de Odoo** (Error 37): la fila «TOTAL» duplicada sale solo en la exportación a Excel del módulo de TecnoDEM; Victor ya lo
  reportó (15-dic). Además, la «Base imponible (calc)» de ese resumen es IVA ÷ tarifa, no la suma de las bases. La Oficina no usa ese
  reporte (arma desde los apuntes), así que no hay cambio de código.
- **Redondeo de bases con ,50** (Error 37): *espera la regla.* La contadora va a describir cómo digita esas bases en el portal; esa práctica será la regla del comparador.
- **Agente Cierre** (pendiente del log del 8-dic): *en `main` (PR #17).*
- **Arrastre de DUA** y **«otros cargos» de la agencia aduanal** (revisión de Victor, 15-dic): *en `main` (PR #19 y #20, David).*

## Definición de terminado *(propuesta)*

TheOffice está «listo» cuando:
- La declaración 150 que prepara la Oficina coincide al colón con lo presentado en los casos piloto, incluidos los complejos (etapa 3), o los marca en rojo con la causa.
- Las 8 correcciones del log del 11-dic están en `main`, cada una con su prueba.
- Está desplegado en un host fijo (no túnel) y Victor lo usa en su ciclo mensual sin intervención técnica.

## Decisiones pendientes de Memo

1. **Local o nube** como forma oficial de operación (el código soporta ambas).
2. **Principio 7**: reescribirlo como «el modelo de lenguaje solo lee y propone; la lógica contable es determinista».
3. **Repositorio público con datos de prueba en el historial**: pasarlo a privado o reescribir el historial
   (Victor propone valorar pasarlo a privado, 13-dic).
4. Host de producción: Railway (de pago), Fly.io o Render.

## Bitácora de sesiones

Cada sesión agrega una línea al cerrar: fecha · qué quedó hecho · PR · qué sigue · bloqueos.

- 12-dic-2026 · Se crea este archivo y `CLAUDE.md` a partir del estado del repositorio y del log del 11-dic.
- 14-dic-2026 · PR #2 integrado: bitácoras en `logs/`. Entregables reordenados según Victor (13-dic) y agregados el Error 37
  y el pendiente del agente Cierre. Error 28 en PR, con prueba del agente y del juez. Sigue: Error 31. Bloqueos: los mismos.
- 14-dic-2026 (sesión de David) · Errores 29, 30, 31 y 27 en cuatro ramas encadenadas (una por entregable, cada una con su
  prueba; 148 en verde), listas para PR en ese orden. Sigue: Errores 32–33 (compras y ventas sin IVA sin clasificar), ficha
  IVA (34/36), Cierre con proporción (log 8-dic). Bloqueos: los mismos; las ramas se suben desde la PC de David.
- 14-dic-2026 (misma sesión) · PR #7–#10 abiertos con CI en verde. Errores 32–33 en `fix/error-32-33-sin-iva-sin-clasificar` (149 pruebas).
  Sigue: ficha IVA (34/36: ventas del año anterior por tarifa y la respuesta sobre destino de compras), Cierre con proporción.
- 14-dic-2026 (misma sesión) · Errores 34, 35, 36 y 38 en `fix/error-34-36-ficha-iva` (150 pruebas), sobre la rama 32-33.
  Sigue: Cierre con la proporción de la ficha (log 8-dic), Error 37 (reporte de Odoo), redondeo de bases con ,50.
- 16-dic-2026 (Atlas) · Revisión de Victor (15-dic) y propuestas aprobadas por Memo: PR #14 (Error 30, importaciones), #15 (Error 31,
  relacionadas en la ficha), #16 (factor en 100,01) y #17 (Cierre con proporción), cada uno con su prueba. Error 37: TecnoDEM avisado;
  el ,50 espera la regla de la contadora. Sigue: integrar con el sí de Memo (#14 y #15 chocan), volver a correr Hacienda en las 4
  compañías con 100,01, arrastre de DUA. Bloqueos: los mismos.
- 18-dic-2026 (Atlas) · Integrados a `main` el arrastre de DUA de David (PR #19 y #20) y el Error 31 (PR #15), con el choque entre ambos
  resuelto en la rama del #15 (157 pruebas). Sigue: volver a correr Hacienda en las 4 compañías con 100,01; regla del ,50 cuando la
  contadora la describa; asiento de liquidación del IVA con la parte no acreditable a gasto. Bloqueos: los mismos.
