import { compararRegimenes } from './tax-regimes';

const product = (id: number, usd: number, dec: number, extra: any = {}) => ({
  id, tipo: 'macbook', stockInicial: 1,
  valor: { monedaCompra: 'USD', valorProducto: usd, valorDec: dec, valorSoles: usd * 4, costoEnvio: 100, costoTotal: usd * 4 + 100 }, ...extra,
}) as any;
const sale = (productoId: number, date: string, income: number, cost: number | null) => ({ productoId, date, units: 1, income, cost });
const run = (products: any[], sales: any[], extra: any = {}) => compararRegimenes({ products, sales, purchases: [], ...extra });
const fila = (caso: any, id: string) => caso.regimenes.find((row: any) => row.id === id);

describe('compararRegimenes', () => {
  it('con el DEC bajo no hay crédito de IGV y la utilidad para SUNAT sale más alta', () => {
    const { escenarios, gananciaBruta } = run([product(1, 500, 100)], [sale(1, '2026-03-10', 2950, 2100)]);
    expect(gananciaBruta).toBe(850);
    // Neto 2500, IGV 450; sustento 100×4 + 100 = 500 → utilidad 2000
    expect(escenarios.declarado).toMatchObject({ igvVentas: 450, igvCredito: 0, igvPorPagar: 450, costoSustentado: 500, utilidadFiscal: 2000 });
    expect(fila(escenarios.declarado, 'general')).toMatchObject({ renta: 590, total: 1040, ganancia: -190 });
    expect(fila(escenarios.declarado, 'rmt')).toMatchObject({ renta: 200, total: 650, ganancia: 200 });
    expect(fila(escenarios.declarado, 'rer')).toMatchObject({ renta: 37.5, total: 487.5, ganancia: 362.5 });
  });

  it('declarando lo pagado suma arancel e IGV de aduana, que se descuenta del IGV de ventas', () => {
    const { completo } = run([product(1, 500, 100)], [sale(1, '2026-03-10', 2950, 2100)]).escenarios;
    // 2000 + 4% = 2080; IGV aduana 374.4; falta 450 − 374.4
    expect(completo).toMatchObject({ arancel: 80, igvImportacion: 374.4, igvPorPagar: 75.6, costoSustentado: 2180, utilidadFiscal: 320 });
    expect(fila(completo, 'rmt')).toMatchObject({ renta: 32, total: 562, ganancia: 288 });
  });

  it('si el crédito supera al IGV de ventas, el exceso queda a favor y no se pierde', () => {
    const { completo } = run([product(1, 500, 100)], [sale(1, '2026-03-10', 1180, 2100)]).escenarios;
    expect(completo).toMatchObject({ igvPorPagar: 0, saldoAFavor: 194.4 });
    expect(fila(completo, 'general')).toMatchObject({ renta: 0, ganancia: -1180 });
  });

  it('hasta US$ 200 no paga aduana, y un envío agrupado se mide por su total', () => {
    const solo = run([product(1, 150, 100)], [sale(1, '2026-03-10', 1180, 700)]).escenarios.completo;
    expect(solo.igvImportacion).toBe(0);
    const grupo = run([product(1, 150, 100, { envioGrupoId: 'g' }), product(2, 150, 100, { envioGrupoId: 'g' })], [sale(1, '2026-03-10', 1180, 700)]).escenarios.completo;
    expect(grupo.arancel).toBe(24);
  });

  it('el RMT cobra 29.5% solo por encima de 15 UIT y reparte el tramo al ver un mes', () => {
    const products = [product(1, 10000, 10000)];
    const sales = [sale(1, '2026-03-10', 177000, 40100)];
    const anual = run(products, sales, { from: '2026-01-01', to: '2026-12-31' }).escenarios.declarado;
    expect(anual.utilidadFiscal).toBeGreaterThan(82500);
    expect(fila(anual, 'rmt').renta).toBeCloseTo(82500 * 0.1 + (anual.utilidadFiscal - 82500) * 0.295, 1);
    const mes = run(products, sales, { from: '2026-03-01', to: '2026-03-31' }).escenarios.declarado;
    expect(fila(mes, 'rmt').renta).toBeCloseTo(6875 * 0.1 + (mes.utilidadFiscal - 6875) * 0.295, 1);
  });

  it('el RER no corresponde si el año supera S/ 525,000, aunque se mire un solo mes', () => {
    const sales = [sale(1, '2026-03-10', 2950, 2100), sale(1, '2026-05-10', 700000, 2100)];
    const { escenarios } = run([product(1, 500, 100)], sales, { from: '2026-03-01', to: '2026-03-31' });
    expect(fila(escenarios.declarado, 'rer').corresponde).toBe(false);
    expect(escenarios.declarado.mejor).toBe('rmt');
  });

  it('deja fuera las ventas sin costo y avisa si falta la UIT del año', () => {
    const result = run([product(1, 500, 100)], [sale(1, '2027-03-10', 2950, 2100), sale(1, '2027-03-11', 100, null)]);
    expect(result).toMatchObject({ ventas: 2950, ventasSinCosto: 1, uit: [{ anio: '2027', valor: 5500, estimada: true }] });
  });
});
