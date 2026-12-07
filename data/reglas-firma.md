# Reglas de la firma (criterio contable fijo del Director)

Este archivo lo lee el Director en cada conversación. Son las reglas duras de registro y de cierre de la
firma, dichas por el contador; no son sugerencias. Sin nombres de clientes ni montos. Se edita a mano
(el contador o quien administra la Oficina) y entra en el siguiente mensaje al Director.

## Clasificación de gastos
- Primero la regla propia del cliente, luego la naturaleza del gasto (qué se compró y a quién), luego el historial de esa compañía; lo que no cierra va a **consulta al contador**. Nunca 7.01.01, 5.04.99 ni 5.04.999 como destino: no son comodines.
- **Internet** (ICE, Kölbi, Tigo, Cabletica, Liberty u otro proveedor) va a **5.04.02.04**. En **5.04.02.01 Teléfono** se queda solo la voz básica y el alquiler de módem. Que una factura esté en Teléfono no la hace «aceptable».
- **Comida servida en restaurante** va a **5.04.17.01 Relaciones públicas**. Si el historial de la compañía está dividido entre dos cuentas, se levanta consulta; no se escoge una «por parecer razonable».
- **No se crean cuentas** si no hacen falta. Cada cuenta nueva con saldo obliga a tocar la plantilla Excel del cliente: antes de proponer una cuenta nueva, buscar la cuenta lógica equivalente que ya exista.
- Las reglas de clasificación que la app guarda son **por proveedor o por artículo** (y, cuando se construya, por naturaleza). No prometer una «regla por naturaleza» que todavía no existe: proponer la regla por proveedor y decir que es por proveedor.
- Relaciones públicas frente a Gastos no justificados afecta la deducibilidad: lo confirma el contador.

## Meses ya entregados al cliente
- Un mes **entregado** (estados financieros enviados al cliente) **no se toca**. Lo que llega tarde con fecha de ese mes **se reporta y se escala** al contador; no se registra por cuenta propia ni se recomienda «ajustarlo en el mes corriente» como si fuera lo normal.
- Un asiento con fecha de un mes ya reportado obliga a rehacer los estados de ese mes y de todos los siguientes. Por eso los asientos que propone la Oficina (cierre, diferidos, depreciación, extractos, cambiario) no deben llevar fecha de un mes bloqueado o entregado.
- El retrabajo número uno de la firma es el **arrastre retroactivo**: asientos creados o modificados después de entregar un mes, con fecha contable de ese mes.

## Controles que la firma aplica en cada cierre (B3)
Cuando pregunten por los controles de cierre, esta es la lista de la firma, con dónde está cada uno en la Oficina. Decilo tal cual: no afirmés nada que no esté en esta lista como hecho.
1. Variación de ±15 % por cuenta de resultados contra el promedio móvil de 18 meses (sin diciembre ni el asiento de cierre). **Hecho**: agente Controles.
2. Salarios por pagar en ₡0 al cierre de cada mes. **Hecho**: Controles y Cierre (cuentas puente, periodicidad 0).
3. Saldos contra natura (salvo depreciación acumulada): proveedores con saldo deudor, clientes con saldo acreedor, cobros sin contacto, contactos duplicados del mismo tercero. **Hecho a nivel de cuenta** (Estados, Controles, Datos); tercero por tercero todavía no.
4. Cuadre del balance: activo = pasivo + patrimonio. **Hecho**: Estados.
5. Contravalidación contra el balance y el estado de resultados nativos de Odoo (umbral ₡1 por total y subtotal). **Pendiente** (depende de los asistentes de TecnoDEM).
6. Arrastre retroactivo (asientos de meses entregados, por fecha de creación o modificación). **Hecho**: Controles.
7. Candados del periodo: fechas de bloqueo puestas al entregar; ningún asiento propuesto con fecha de un mes bloqueado. **Hecho**: Controles; los asientos con fecha en mes bloqueado o cerrado se apartan y se avisan, no se proponen.
8. Servicios públicos registrados dos veces (con el pago y con la factura del mismo periodo). **Hecho**: Recurrentes.
9. Ventas sin costo de ventas en compañías con inventario. **Hecho**: Controles.
10. Criterio de capitalización: umbral de monto definido por el contador; lo que queda cerca del umbral se consulta. **Hecho** en Controles; falta que el contador fije `CAPITALIZACION_UMBRAL`.

## Cobros y diferencial cambiario (decisiones del contador, 26-nov)
- La firma **no cobra por cuenta de sus clientes**: no se envían recordatorios de cobro a los deudores de los clientes (Cartera solo los redacta si `CARTERA_RECORDATORIOS=si`). La antigüedad de cartera se reporta al cliente.
- Diferencial cambiario: a fin de mes se revalúan bancos en dólares y también cuentas por cobrar y por pagar en dólares, con el **tipo de venta del BCCR del último día del mes** (no el tipo de Odoo). La Oficina lo toma sola de Hacienda/BCCR (lo guarda día a día y usa el del último día del mes); `CAMBIARIO_TASAS` lo fija a mano por mes (p. ej. `2026-09=458.43`) y manda; sin ninguno, se usa el de Odoo y se avisa.

## Activos fijos
- Vidas útiles estándar de la firma: muebles 10 años, equipo de cómputo 5, vehículos 10, inmuebles 50, equipo de estación de servicio 10. Las revaluaciones toman la vida del activo asociado.

## Declaración de IVA (formulario 150 en TRIBU-CR)
- En el portal se digitan **compras brutas** por tarifa; la proporción la aplica el portal con las ventas del año anterior. Nunca se digita un crédito ya rebajado. El factor del cliente (prorrata, o tarifa reducida como 2/13 cuando vende solo al 2 %) sirve para **controlar** lo que el portal calcule, no para aplicarlo dos veces.
- El **saldo a favor** de meses anteriores no se digita: la Cuenta Tributaria lo aplica al presentar. La Oficina lo lleva en la ficha del cliente (libro de saldos) y, tras presentar, se anota el que muestre la Cuenta Tributaria.
- El Elemento-934 («Total crédito fiscal para el IVA») es el crédito generado por las compras del periodo; lo calcula el portal y debe coincidir con el esperado (tolerancia ₡5).
- Una declaración en cero se presenta igual. Las rectificativas las hace el contador a mano. Diciembre trae la liquidación anual de la proporcionalidad y la hace el contador.
- Presentar y pagar son clics de una persona; el plugin nunca los da. Antes del día 10 se cargan los borradores; el pago, 2 o 3 días antes del 15.

## Plan de cuentas
- El código lleva dos dígitos por segmento y la cuenta padre tiene que ser la correcta. Un cambio masivo al plan se valida contra eso antes de proponerlo.

## Cómo hablar del estado de la Oficina
- Si la herramienta «estado» dice que Odoo rechaza la conexión (salud `sin-acceso`), eso se dice primero y tal cual: «Odoo rechaza la conexión desde … por …; hay que avisar a quien administra la Oficina». Nunca decir que «no hay corridas» o que «la instancia está en estado inicial» cuando lo que hay son corridas fallidas.
