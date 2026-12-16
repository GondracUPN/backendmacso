import { Producto } from '../producto/producto.entity';
import { productCost, roundMoney } from './financial-core';

/**
 * Estimación de impuestos por régimen (SUNAT, Perú). Es una simulación para comparar, no una declaración.
 * Tasas: emprender.sunat.gob.pe/ruc/regimenes-tributarios-mype. UIT 2026: DS 301-2025-EF.
 */
export const IGV = 0.18;
const UIT: Record<string, number> = { '2025': 5350, '2026': 5500 };
const RENTA = 0.295;
const RER_TASA = 0.015;
const RER_LIMITE = 525_000;
const RMT_TASA_TRAMO = 0.1;
const RMT_TRAMO_UIT = 15;
const RMT_LIMITE_UIT = 1700;
const NRUS_LIMITE_MES = 8_000;
// Importación por courier: hasta US$ 200 no paga tributos; por encima, 4% de arancel y 18% de IGV sobre valor + arancel.
const IMPORTACION_LIBRE_USD = 200;
const ARANCEL = 0.04;

export type RegimenId = 'rer' | 'rmt' | 'general';
export type SaleRow = { productoId: number; date: string; units: number; income: number; cost: number | null };
export type PurchaseRow = { purchaseDate: string; capital: number | null };
type Sustento = { deducible: number; arancel: number; igvImportacion: number; igvLocal: number };
type Caso = 'declarado' | 'completo';

const CAMPOS = ['deducible', 'arancel', 'igvImportacion', 'igvLocal'] as const;
const vacio = (): Sustento => ({ deducible: 0, arancel: 0, igvImportacion: 0, igvLocal: 0 });

const uitDe = (anio: string) => {
  const ultimo = Object.keys(UIT).sort().pop()!;
  return { valor: UIT[anio] ?? UIT[ultimo], estimada: !UIT[anio] };
};

const tributosImportacion = (usdEnvio: number, soles: number) => {
  if (usdEnvio <= IMPORTACION_LIBRE_USD) return { arancel: 0, igv: 0 };
  const arancel = soles * ARANCEL;
  return { arancel, igv: (soles + arancel) * IGV };
};

/** Sustento de una venta con el valor declarado (DEC) y con el valor pagado. `null` si no hay datos de compra. */
function sustentoDeVenta(row: SaleRow, products: Map<number, Producto>, usdPorGrupo: Map<string, number>): Record<Caso, Sustento> | null {
  const product = products.get(row.productoId);
  const valor = product?.valor;
  if (!product || !valor) return null;
  const accesorio = String(product.tipo).toLowerCase() === 'accesorios';
  const parte = row.units / (accesorio ? Math.max(1, Number(product.stockInicial || 1)) : 1);
  const enSoles = valor.monedaCompra === 'PEN';
  const usd = enSoles ? 0 : Number(valor.valorProducto || 0);
  const pagado = Number(valor.valorSoles ?? (enSoles ? valor.valorProducto : usd * 3.7)) || 0;
  const envio = Math.max(0, (productCost(product) ?? pagado) - pagado);
  if (enSoles) {
    // Compra local: sin DEC no hay sustento; con factura, el IGV va dentro del precio.
    const igvLocal = pagado - pagado / (1 + IGV);
    return {
      declarado: { ...vacio(), deducible: envio * parte },
      completo: { ...vacio(), deducible: (pagado - igvLocal + envio) * parte, igvLocal: igvLocal * parte },
    };
  }
  const decUsd = Number(valor.valorDec || 0);
  const dec = usd > 0 ? decUsd * (pagado / usd) : 0;
  const hoy = tributosImportacion(decUsd, dec);
  const grupo = product.envioGrupoId ? usdPorGrupo.get(product.envioGrupoId) : undefined;
  const real = tributosImportacion(grupo ?? usd, pagado);
  return {
    declarado: { ...vacio(), deducible: (dec + envio + hoy.arancel) * parte, arancel: hoy.arancel * parte, igvImportacion: hoy.igv * parte },
    completo: { ...vacio(), deducible: (pagado + envio + real.arancel) * parte, arancel: real.arancel * parte, igvImportacion: real.igv * parte },
  };
}

/** Parte del año que abarca el rango, para repartir el tramo anual del 10% cuando se mira solo un mes. */
const fraccionDelAnio = (anio: string, from?: string, to?: string) => {
  const inicio = from && from.slice(0, 4) === anio ? Number(from.slice(5, 7)) : 1;
  const fin = to && to.slice(0, 4) === anio ? Number(to.slice(5, 7)) : 12;
  return Math.max(1, fin - inicio + 1) / 12;
};

export function compararRegimenes(opts: {
  sales: SaleRow[]; purchases: PurchaseRow[]; products: Producto[]; from?: string; to?: string;
}) {
  const { from, to } = opts;
  const products = new Map(opts.products.map((product) => [product.id, product]));
  const usdPorGrupo = new Map<string, number>();
  for (const product of opts.products) {
    if (!product.envioGrupoId || product.valor?.monedaCompra === 'PEN') continue;
    usdPorGrupo.set(product.envioGrupoId, (usdPorGrupo.get(product.envioGrupoId) || 0) + Number(product.valor?.valorProducto || 0));
  }
  const delPeriodo = opts.sales.filter((row) => row.date && (!from || row.date >= from) && (!to || row.date <= to));
  const conCosto = delPeriodo.filter((row) => row.cost != null);
  const anios = [...new Set(conCosto.map((row) => row.date.slice(0, 4)))].sort();

  const porAnio = anios.map((anio) => {
    const total = { anio, ventas: 0, costo: 0, declarado: vacio(), completo: vacio() };
    for (const row of conCosto.filter((item) => item.date.startsWith(anio))) {
      total.ventas += row.income;
      total.costo += Number(row.cost);
      const sustento = sustentoDeVenta(row, products, usdPorGrupo);
      if (!sustento) continue;
      for (const campo of CAMPOS) {
        total.declarado[campo] += sustento.declarado[campo];
        total.completo[campo] += sustento.completo[campo];
      }
    }
    return total;
  });

  // Los límites de cada régimen se miran con el año completo, aunque se esté viendo un solo mes.
  const limites = anios.map((anio) => ({
    anio,
    ventasNetas: opts.sales.filter((row) => row.date?.startsWith(anio)).reduce((sum, row) => sum + row.income, 0) / (1 + IGV),
    compras: opts.purchases.filter((row) => row.purchaseDate?.startsWith(anio)).reduce((sum, row) => sum + Number(row.capital || 0), 0),
    uit: uitDe(anio),
  }));
  const soles = (value: number) => `S/ ${Math.round(value).toLocaleString('en-US')}`;
  const motivos: Record<RegimenId, string[]> = {
    rer: limites.flatMap(({ anio, ventasNetas, compras }) => [
      ventasNetas > RER_LIMITE ? `En ${anio} las ventas sin IGV suman ${soles(ventasNetas)} y el límite es ${soles(RER_LIMITE)}.` : '',
      compras > RER_LIMITE ? `En ${anio} las compras suman ${soles(compras)} y el límite es ${soles(RER_LIMITE)}.` : '',
    ]).filter(Boolean),
    rmt: limites.filter(({ ventasNetas, uit }) => ventasNetas > RMT_LIMITE_UIT * uit.valor)
      .map(({ anio, ventasNetas }) => `En ${anio} las ventas sin IGV suman ${soles(ventasNetas)} y superan 1,700 UIT.`),
    general: [],
  };

  const suma = (fn: (total: (typeof porAnio)[number]) => number) => porAnio.reduce((acc, total) => acc + fn(total), 0);
  const ventas = suma((t) => t.ventas);
  const costo = suma((t) => t.costo);
  const ventasNetas = ventas / (1 + IGV);

  const calcular = (caso: Caso) => {
    const campo = (nombre: keyof Sustento) => suma((t) => t[caso][nombre]);
    const igvVentas = ventas - ventasNetas;
    const igvImportacion = campo('igvImportacion');
    const igvLocal = campo('igvLocal');
    const igvCredito = igvImportacion + igvLocal;
    const arancel = campo('arancel');
    const utilidad = (t: (typeof porAnio)[number]) => Math.max(0, t.ventas / (1 + IGV) - t[caso].deducible);
    const renta: Record<RegimenId, number> = {
      rer: ventasNetas * RER_TASA,
      rmt: suma((t) => {
        const tramo = RMT_TRAMO_UIT * uitDe(t.anio).valor * fraccionDelAnio(t.anio, from, to);
        return Math.min(utilidad(t), tramo) * RMT_TASA_TRAMO + Math.max(0, utilidad(t) - tramo) * RENTA;
      }),
      general: suma((t) => utilidad(t) * RENTA),
    };
    // El IGV de aduana ya pagado vuelve como crédito contra el IGV de las ventas; el exceso queda a favor.
    const igvPorPagar = Math.max(0, igvVentas - igvCredito);
    const saldoAFavor = Math.max(0, igvCredito - igvVentas);
    const regimenes = (['rer', 'rmt', 'general'] as RegimenId[]).map((id) => {
      const total = arancel + igvImportacion + igvPorPagar + renta[id];
      return {
        id, corresponde: !motivos[id].length, motivos: motivos[id],
        renta: roundMoney(renta[id]), total: roundMoney(total),
        ganancia: roundMoney(ventas - costo - total + saldoAFavor),
        adelantoMensual: id === 'rer' ? null : roundMoney(ventasNetas * (id === 'rmt' ? 0.01 : 0.015)),
      };
    });
    const posibles = regimenes.filter((row) => row.corresponde).sort((a, b) => b.ganancia - a.ganancia);
    return {
      costoSustentado: roundMoney(campo('deducible')), utilidadFiscal: roundMoney(ventasNetas - campo('deducible')),
      arancel: roundMoney(arancel), igvVentas: roundMoney(igvVentas), igvImportacion: roundMoney(igvImportacion),
      igvCredito: roundMoney(igvCredito), igvPorPagar: roundMoney(igvPorPagar), saldoAFavor: roundMoney(saldoAFavor),
      regimenes, mejor: posibles[0]?.id ?? null,
    };
  };

  const ventasPorMes = new Map<string, number>();
  for (const row of conCosto) ventasPorMes.set(row.date.slice(0, 7), (ventasPorMes.get(row.date.slice(0, 7)) || 0) + row.income);
  return {
    ventas: roundMoney(ventas), ventasNetas: roundMoney(ventasNetas), costo: roundMoney(costo), gananciaBruta: roundMoney(ventas - costo),
    ventasSinCosto: delPeriodo.length - conCosto.length,
    uit: limites.map(({ anio, uit }) => ({ anio, ...uit })),
    nuevoRus: { corresponde: false, superaLimite: Math.max(0, ...ventasPorMes.values()) > NRUS_LIMITE_MES },
    escenarios: { declarado: calcular('declarado'), completo: calcular('completo') },
  };
}
