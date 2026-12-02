# Casillas del paquete 150 → campos del portal TRIBU-CR

Levantado el 30 nov 2026 de una declaración 150 ya presentada, en modo **Consultar declaración**
(`ovitribucr.hacienda.go.cr` → Declaraciones → Realizadas → fila → Consultar declaración). El
formulario tiene **cinco secciones** que se recorren con «Siguiente», y dentro de cada una
acordeones por tarifa (hay que abrirlos para ver los campos). Los `#N` son los `id` de los inputs
(`Elemento-N`) que tenía el formulario ese día: sirven para localizarlos, pero el nombre de la
etiqueta manda si cambian.

Lo que el portal **calcula solo** no se escribe: se relee y se incluye en `campos`.

**Tres reglas de la firma que mandan sobre todo lo demás** (propuesta de Victor, 30 nov 2026):
1. A la OVi se le dan **compras brutas** por tarifa. La proporción (prorrata o tarifa reducida) la
   aplica el portal con las ventas del año anterior; **nunca se digita un crédito ya rebajado**. El
   `cf` del paquete es el crédito que la Oficina **espera** que el portal calcule: se compara, no se escribe.
2. El **saldo a favor** de meses anteriores **no se digita**: la Cuenta Tributaria lo aplica al
   presentar. La Oficina lo lleva como control en la ficha del cliente (libro de saldos).
3. El **Elemento-934** («Total crédito fiscal para el IVA») es el crédito generado por las compras
   del periodo, lo calcula el portal, y debe coincidir con `cf`; nunca incluye saldos anteriores.

## 1. Ventas generales

Por tarifa, un acordeón «Tarifa X%» con dos campos: **Total ventas a X%** (se escribe) y **Monto
de impuesto a X%** (lo calcula el portal). Tarifas que existen: 0,5 % (#600/#601), 1 % (#5/#6),
2 % (#8/#9), 3 % (#11/#12), 4 % (#774/#775), 4 % servicios aéreos internacionales (#14/#15) y
13 % (#17/#18). **No hay tarifas transitorias** (4 %, 8 %) ni «0 % con derecho» como tarifa.

| Casilla | Campo del portal |
| --- | --- |
| `v13` | Tarifa 13% → Total ventas a 13% (#17) |
| `v4` | Tarifa 4% → Total ventas a 4% (#774). Los servicios aéreos internacionales van en su propio acordeón (#14) |
| `v2`, `v1`, `v05` | Tarifa 2% (#8), 1% (#5), 0.5% (#600) → Total ventas a X% |
| `vt4`, `vt8` | Ya no existen en el formulario. Si el paquete trae monto aquí, **detenerse y avisar** |
| `v0cd` | Otras ventas sin IVA con derecho a crédito pleno → **Total ventas exentas con derecho a crédito pleno** (#21) (exportaciones y demás del art. 32; confirmar con el contador la primera vez) |
| `vexo` | Otras ventas sin IVA con derecho a crédito pleno → **Total ventas exoneradas con derecho a crédito pleno** (#22) |
| (sin casilla) | Total ventas no sujetas con derecho a crédito pleno (#23): no se escribe |
| `vex` | Otras ventas sin IVA sin derecho a crédito → **Total ventas exentas sin derecho a crédito** (#24) |
| `v0sd` | Otras ventas sin IVA sin derecho a crédito → por confirmar: **exentas sin derecho** (#24, sumado a `vex`) o **no sujetas sin derecho** (#26). Hasta confirmarlo, sumar a #24 y anotarlo en `notas` |
| (sin casilla) | Total ventas exoneradas sin derecho a crédito (#25), bienes de capital exentas (#924, informativa): no se escriben |
| `d13`, `d4`, … | Monto de impuesto a X%: lo calcula el portal. Releer |
| `vtot` | Total ventas generales (calculado). Releer. También «Total ventas generales gravadas» y «Monto del impuesto ventas generales» |
| `dexo` | Informativo: no se escribe |

## 2. Pago diferido del impuesto por ventas a crédito

Casilla **«No lo utilizaré»** (#190) marcada. La Oficina no usa esta modalidad: dejar «No lo
utilizaré» y no escribir nada más (los campos #192–#196 quedan en cero).

## 3. Compras totales

Por tarifa, **Total importe compras a X%** (se escribe) e **Impuesto soportado a X%** (calculado):
0,5 % (#613/#621), 1 % (#614/#622), 2 % (#618/#623), 3 % (#615/#624), 4 % (#616/#625),
13 % (#620/#626). Luego el bloque **Compras sin IVA soportado o no acreditable** (total calculado,
`input-823`) con seis campos.

| Casilla | Campo del portal |
| --- | --- |
| `c13`, `c4`, `c2`, `c1`, `c05` | Total importe compras a X% |
| `s13`, `s4`, … | Impuesto soportado a X%: lo calcula el portal (base × tasa). Releer; se admite ₡1 por documento de diferencia contra Odoo, que redondea línea por línea |
| `cex` y `c0cd` | **Bienes y servicios exentos** (#637), sumados. Confirmar con el contador si el «Transitorio 0 %» de Odoo debe ir aquí |
| `cexo` | **Compras autorizadas sin impuesto** (#639) |
| (sin casilla) | Bienes y servicios adquiridos a otros regímenes (#636), no sujetos (#638), según artículo 19 de la LIVA (#640), bajo el sistema especial (#641): no se escriben salvo que el paquete lo diga en `especiales` |
| `ctot` | Total de compras: releer |

## 4. Crédito fiscal

Por tarifa, el portal repite Total importe compras e Impuesto soportado (calculados) y pide
**Tarifa de IVA aplicada** (#59 0,5 %, #54 1 %, #62 2 %, #68 3 %, #77 4 %, #83 13 %): es el
**porcentaje del IVA soportado que se toma como crédito**. Con él calcula **Crédito fiscal por
compras al X%** y **Importe de gasto para utilidades por compras al X%**, y abajo **Suma crédito y
gasto** (#937).

| Casilla | Campo del portal |
| --- | --- |
| `prop` | **No se escribe.** Es el factor que la Oficina espera (según la ficha del cliente o las ventas del año anterior). Releer la «Tarifa de IVA aplicada» de cada tarifa con compras e incluirla en `campos` como `prop` (en %, la del 13 % ÷ 13 × 100 si hay varias) para que la Oficina compare |
| `sna` | No tiene campo propio: el IVA no acreditable no se digita como compra con IVA. Si `sna` > 0, anotarlo en `notas` |
| `cf` | Suma de «Crédito fiscal por compras al X%» = **Elemento-934** en la sección 5: releer; se compara con tolerancia de ₡5 |
| `gu` | Suma de «Importe de gasto para utilidades»: releer |

**Ojo**: en un periodo **sin ventas**, el portal pone la tarifa aplicada en 0 y manda todo el IVA
soportado a gasto para utilidades, salvo que en la sección 5 se marque «requiero usar créditos».

## 5. Cálculo del impuesto

| Campo del portal | Qué es |
| --- | --- |
| Aunque no declaro ventas, requiero usar créditos en esta declaración por las ventas a declarar en próximos periodos (#933, Sí/No) | Solo aplica sin ventas. Lo decide el contador; la Oficina lo avisa (regla `sin-ventas`) |
| Total crédito fiscal para el IVA (#934), Total gastos para utilidades (#935), Total crédito y gastos (#936) | Calculados. Releer |
| Total monto del impuesto (#754) | = `dtot`. Releer |
| Total crédito fiscal del periodo (#755) | = `cf`. Releer |
| Ventas declaradas al 4% - validación (#923) | Calculado |
| Débito por auto repercusión del impuesto (#760) | No se escribe salvo que el paquete lo traiga en `especiales` |
| Devolución del IVA por servicios de salud privada pagados con tarjeta (#761) | No se escribe |
| Impuesto determinado / Saldo a favor | = `det` / `favor`. Releer; es lo que se compara con la Oficina |

**No hay campo de saldo a favor del periodo anterior** (`saf`) en el formulario: la Cuenta Tributaria
lo aplica al presentar. `saf`, `pagar` y `favor` del paquete son **control**: no se escriben. Después
de que la persona presente, leer en la Cuenta Tributaria el saldo a favor que quedó y pasarlo en
`registrar_presentacion` (`saldoCuentaTributaria`), junto con el impuesto del periodo, las
retenciones de tarjeta y lo pagado: así la Oficina mantiene el libro de saldos del cliente.

## Modo comparación (piloto en paralelo)

Mientras el equipo siga declarando a mano, el plugin puede **comparar sin escribir**: abrir en
Declaraciones → Realizadas la declaración presentada del periodo → fila → **Consultar declaración**,
recorrer las cinco secciones abriendo los acordeones, releer cada campo y llamar `registrar_carga` con
`borradorGuardado: false`, los `campos` leídos y `notas: "comparación piloto: declaración presentada N.º …"`.
La Oficina marca las diferencias igual que en una carga real; nadie aprueba nada.

## Reglas de llenado

- Colones enteros. Sin puntos de miles, sin «₡», sin decimales. El portal muestra «56.881,00».
- Un campo que el portal calcula solo no se escribe: se relee y se incluye en `campos`.
- Si el portal pide algo que el paquete no trae (régimen especial, auto repercusión, salud privada),
  no inventar: reportar en `notas` y dejar el borrador sin ese dato.
- Si el portal muestra prellenado y es distinto, **no** sobreescribir sin reportarlo: anotar el
  prellenado, escribir el valor del paquete, y dejar que la Oficina muestre la diferencia.
- En la lista de **Realizadas**, el botón de cada fila es **Rectificar** (abre un diálogo «¿Está
  seguro de que quiere rectificar…?»): **nunca** pulsarlo; si aparece el diálogo, Cancelar. Para
  ver una declaración presentada se hace clic en la fila (texto del periodo o número) y luego en
  **Consultar declaración**.
