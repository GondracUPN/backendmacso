import { AnalyticsService } from './analytics.service';
import { Producto } from '../producto/producto.entity';
import { Venta } from '../venta/venta.entity';

const product = (id: number, purchaseDate: string, cost: number, options: Partial<Producto> = {}) => ({
  id, tipo: 'macbook', estado: 'nuevo', vendedor: 'Gonzalo',
  stockInicial: 1, stockActual: 1,
  valor: { fechaCompra: purchaseDate, costoTotalProrrateado: cost },
  detalle: { gama: 'Air', procesador: 'M2' }, tracking: [], ...options,
}) as Producto;

describe('financialDashboard', () => {
  const service = new AnalyticsService({} as any, {} as any, {} as any, {} as any, {} as any, {} as any);

  it('separa compras, costo vendido y stock, incluso entre meses y lotes', async () => {
    const products = [
      product(1, '2026-01-10', 100),
      product(2, '2026-02-10', 80),
      product(3, '2026-01-03', 90, { tipo: 'accesorios', stockInicial: 3, stockActual: 2 }),
    ];
    const ventas = [
      { id: 10, productoId: 1, producto: products[0], fechaVenta: '2026-02-15', precioVenta: 150, cantidad: 1 },
      { id: 11, productoId: 3, producto: products[2], fechaVenta: '2026-02-16', precioVenta: 50, cantidad: 1, distribucionStock: [{ productoId: 3, cantidad: 1 }] },
    ] as Venta[];
    jest.spyOn(service as any, 'getAnalyticsUniverseCached').mockResolvedValue({ productos: products, ventas });
    const result = await service.financialDashboard({ from: '2026-02-01', to: '2026-02-28' });
    expect(result.summary).toEqual(expect.objectContaining({
      capitalInvested: 270, purchaseCapitalInPeriod: 80, inventoryCapital: 140, recoveredCapital: 130,
      income: 200, cost: 130, grossProfit: 70, margin: 35,
    }));
    expect(result.categories.find((row) => row.category === 'accesorios')).toEqual(expect.objectContaining({ sold: 1, cost: 30, grossProfit: 20 }));
  });

  it('el resumen valora los accesorios en stock aparte de los equipos y por vendedor', async () => {
    const accesorio = (id: number, options: any = {}) => product(id, '2026-01-03', 90, { tipo: 'accesorios', stockInicial: 3, stockActual: 2, ...options });
    const productos = [
      product(1, '2026-01-10', 100, { valor: { fechaCompra: '2026-01-10', valorSoles: 100, costoTotal: 100 } as any }),
      accesorio(2), accesorio(3, { vendedor: 'ambos' }), accesorio(4, { vendedor: 'Renato' }), accesorio(5, { cierreMotivo: 'perdido' }),
    ];
    jest.spyOn(service as any, 'getAnalyticsUniverseCached').mockResolvedValue({ productos, ventas: [], vendidosHistoricosIds: [] });
    const result: any = await service.summary({ vendedor: 'gonzalo' } as any);
    expect(result.summary).toEqual(expect.objectContaining({ capitalInmovilizado: 100, capitalAccesorios: 90 }));
    expect(result.noVendidosDelPeriodo).toEqual([expect.objectContaining({ productoId: 1, capitalInmovilizado: 100 })]);
  });

  it('el capital inmovilizado se calcula al cierre del período filtrado', async () => {
    const products = [
      product(1, '2026-01-10', 100),
      product(2, '2026-02-10', 80),
      product(3, '2026-01-03', 90, { tipo: 'accesorios', stockInicial: 3, stockActual: 2 }),
    ];
    const ventas = [
      { id: 10, productoId: 1, producto: products[0], fechaVenta: '2026-02-15', precioVenta: 150, cantidad: 1 },
      { id: 11, productoId: 3, producto: products[2], fechaVenta: '2026-02-16', precioVenta: 50, cantidad: 1, distribucionStock: [{ productoId: 3, cantidad: 1 }] },
    ] as Venta[];
    jest.spyOn(service as any, 'getAnalyticsUniverseCached').mockResolvedValue({ productos: products, ventas });
    const january = await service.financialDashboard({ from: '2026-01-01', to: '2026-01-31' });
    // Al 31/01: el equipo 1 seguía sin vender (100) y los 3 accesorios del lote (90); el equipo 2 aún no se compraba.
    expect(january.summary).toEqual(expect.objectContaining({
      inventoryCapital: 140, inventoryCapitalAtEnd: 190, inventoryFromPeriodPurchases: 60, purchaseCapitalInPeriod: 190, periodEnd: '2026-01-31',
    }));
    const all = await service.financialDashboard({});
    expect(all.summary).toEqual(expect.objectContaining({ inventoryCapitalAtEnd: 140, periodEnd: null }));
  });

  it('reparte el capital por mes de compra aunque se venda después, sin depender del rango', async () => {
    const products = [
      product(1, '2026-01-10', 100),
      product(2, '2026-02-10', 80),
      product(3, '2026-01-03', 90, { tipo: 'accesorios', stockInicial: 3, stockActual: 2 }),
    ];
    const ventas = [
      { id: 10, productoId: 1, producto: products[0], fechaVenta: '2026-02-15', precioVenta: 150, cantidad: 1 },
      { id: 11, productoId: 3, producto: products[2], fechaVenta: '2026-02-16', precioVenta: 50, cantidad: 1, distribucionStock: [{ productoId: 3, cantidad: 1 }] },
    ] as Venta[];
    jest.spyOn(service as any, 'getAnalyticsUniverseCached').mockResolvedValue({ productos: products, ventas });
    const expected = [
      { period: '2026-01', invested: 190, recovered: 130, unsold: 60, salesIncome: 0, salesCost: 0 },
      { period: '2026-02', invested: 80, recovered: 0, unsold: 80, salesIncome: 200, salesCost: 130 },
    ];
    expect((await service.financialDashboard({})).capitalByMonth.slice(0, expected.length)).toEqual(expected);
    expect((await service.financialDashboard({ from: '2026-01-01', to: '2026-01-31' })).capitalByMonth.slice(0, expected.length)).toEqual(expected);
  });

  it('cuenta fechas Date de la base de datos y mantiene el capital acumulado fuera del período', async () => {
    const january = product(7, '2026-01-10', 100, { valor: { fechaCompra: new Date(2026, 0, 10), costoTotalProrrateado: 100 } as any });
    const february = product(8, '2026-02-10', 80, { valor: { fechaCompra: new Date(2026, 1, 10), costoTotalProrrateado: 80 } as any });
    jest.spyOn(service as any, 'getAnalyticsUniverseCached').mockResolvedValue({ productos: [january, february], ventas: [] });

    const februaryDashboard = await service.financialDashboard({ from: '2026-02-01', to: '2026-02-28' });
    expect(februaryDashboard.summary).toEqual(expect.objectContaining({ capitalInvested: 180, purchaseCapitalInPeriod: 80 }));
    expect(februaryDashboard.evolution).toEqual([expect.objectContaining({ period: '2026-02', purchases: 80 })]);
    expect(februaryDashboard.purchases.map((row) => row.purchaseDate)).toEqual(['2026-01-10', '2026-02-10']);

    const marchDashboard = await service.financialDashboard({ from: '2026-03-01', to: '2026-03-31' });
    expect(marchDashboard.summary).toEqual(expect.objectContaining({ capitalInvested: 180, purchaseCapitalInPeriod: 0 }));
  });

  it('reparte ventas conjuntas y no inventa utilidad cuando falta costo', async () => {
    const p = product(5, '2026-01-01', 100, { vendedor: 'Ambos' });
    const missing = product(6, '2026-01-01', 0, { vendedor: 'Ambos', valor: null as any });
    const ventas = [
      { id: 20, productoId: 5, producto: p, vendedor: 'ambos', fechaVenta: '2026-02-01', precioVenta: 200, tipoCambio: 3.7 },
      { id: 21, productoId: 6, producto: missing, vendedor: 'ambos', fechaVenta: '2026-02-02', precioVenta: 40, tipoCambio: 3.7 },
    ] as Venta[];
    jest.spyOn(service as any, 'getAnalyticsUniverseCached').mockResolvedValue({ productos: [p, missing], ventas });
    const result = await service.financialDashboard({ from: '2026-02-01', to: '2026-02-28', vendedor: 'Gonzalo' });
    expect(result.summary.income).toBe(120);
    expect(result.summary.cost).toBeNull();
    expect(result.summary.grossProfit).toBeNull();
    expect(result.summary.missingCosts).toBe(1);
  });

  it('imputa accesorios vendidos con equipos a su categoría y al stock a la fecha de cierre', async () => {
    const equipo = product(10, '2026-01-02', 1000, { vendedor: 'Ambos' });
    const cable = product(20, '2026-01-03', 200, { tipo: 'accesorios', vendedor: 'Ambos', stockInicial: 2, stockActual: 1 });
    const venta = {
      id: 30, productoId: equipo.id, producto: equipo, vendedor: 'ambos',
      fechaVenta: '2026-02-10', cantidad: 1, precioVenta: 1650, ganancia: 550,
      distribucionStock: [
        { productoId: equipo.id, cantidad: 1, costoUnitario: 1000 },
        { productoId: cable.id, nombre: 'Cable USB-C', cantidad: 1, costoUnitario: 100 },
      ],
    } as Venta;
    jest.spyOn(service as any, 'getAnalyticsUniverseCached').mockResolvedValue({ productos: [equipo, cable], ventas: [venta] });

    const all = await service.financialDashboard({ from: '2026-02-01', to: '2026-02-28' });
    expect(all.summary).toMatchObject({ income: 1650, cost: 1100, grossProfit: 550 });
    expect(all.categories.find((row) => row.category === 'accesorios')).toMatchObject({ sold: 1, income: 150, cost: 100, grossProfit: 50 });
    expect(all.categories.find((row) => row.category === 'macbook')).toMatchObject({ sold: 1, income: 1500, cost: 1000, grossProfit: 500 });
    expect(all.sales).toContainEqual(expect.objectContaining({ id: venta.id, productoId: cable.id, name: 'Cable USB-C', profit: 50 }));

    const filtered = await service.financialDashboard({ tipo: 'accesorios', vendedor: 'Gonzalo' });
    expect(filtered.summary).toMatchObject({ income: 75, cost: 50, grossProfit: 25 });
    expect(filtered.sales).toHaveLength(1);
    const historical = await service.financialDashboard({ tipo: 'accesorios', to: '2026-01-31' });
    expect(historical.summary).toMatchObject({ inventoryCapital: 100, inventoryCapitalAtEnd: 200 });
  });
});

describe('summary sobre el universo en cache', () => {
  it('no modifica las ventas compartidas: dos llamadas dan la misma ganancia con devolución', async () => {
    const service = new AnalyticsService({} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
    const products = [product(1, '2026-01-10', 100)];
    const venta = { id: 10, productoId: 1, producto: products[0], fechaVenta: '2026-02-15', precioVenta: 150, cantidad: 1,
      ganancia: 50, porcentajeGanancia: 50, precioDevuelto: 20, costoDevuelto: 0 } as unknown as Venta;
    jest.spyOn(service as any, 'getAnalyticsUniverseCached').mockResolvedValue({ productos: products, ventas: [venta], vendidosHistoricosIds: [1] });
    const first = await service.summary({});
    const second = await service.summary({});
    expect(second.sales.perMonth).toEqual(first.sales.perMonth);
    expect(venta.ganancia).toBe(50);
    expect(venta.porcentajeGanancia).toBe(50);
  });
});

describe('fase 2: importes netos, stock, moneda y fechas', () => {
  const { netSaleAmounts, saleAmounts } = require('./financial-core');
  const make = () => new AnalyticsService({} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
  const run = async (productos: Producto[], ventas: Venta[], params: any = {}) => {
    const service = make();
    jest.spyOn(service as any, 'getAnalyticsUniverseCached').mockResolvedValue({
      productos, ventas,
      vendidosHistoricosIds: ventas.filter((v: any) => v.estadoComercial !== 'cancelada').map((v) => v.productoId),
    });
    return service.summary(params);
  };

  it('una devolución parcial baja ingreso y costo sin cambiar la ganancia del equipo', () => {
    const products = new Map([[1, product(1, '2026-01-10', 100)]]);
    const sale = { id: 1, productoId: 1, precioVenta: 150, ganancia: 50, precioDevuelto: 30, costoDevuelto: 0, cantidad: 1 } as any;
    const net = netSaleAmounts(sale, products);
    expect(net).toEqual(expect.objectContaining({ income: 120, cost: 100, profit: 20 }));
    expect(saleAmounts(sale, products).profit).toBe(net.profit);
  });

  it('en accesorios sin desglose la devolución también descuenta la ganancia', () => {
    const lot = product(3, '2026-01-03', 90, { tipo: 'accesorios', stockInicial: 3, stockActual: 3 });
    const sale = { id: 2, productoId: 3, precioVenta: 100, cantidad: 2, cantidadDevuelta: 1, precioDevuelto: 50, costoDevuelto: 30,
      distribucionStock: [{ productoId: 3, cantidad: 2, costoUnitario: 30 }] } as any;
    expect(netSaleAmounts(sale, new Map([[3, lot]]))).toEqual(expect.objectContaining({ income: 50, cost: 30, profit: 20, units: 1 }));
  });

  it('una devolución total al stock desaparece y el equipo vuelve al inventario; si no es comercializable deja la pérdida', async () => {
    const back = product(1, '2026-01-10', 100);
    const broken = product(2, '2026-01-10', 80, { cierreMotivo: 'no_comercializable' } as any);
    const ventas = [
      { id: 1, productoId: 1, producto: back, fechaVenta: '2026-02-15', precioVenta: 150, ganancia: 50, cantidad: 1, cantidadDevuelta: 1,
        precioDevuelto: 150, costoDevuelto: 100, estadoComercial: 'cancelada' },
      { id: 2, productoId: 2, producto: broken, fechaVenta: '2026-02-16', precioVenta: 120, ganancia: 40, cantidad: 1, cantidadDevuelta: 1,
        precioDevuelto: 120, costoDevuelto: 0, estadoComercial: 'cancelada' },
    ] as unknown as Venta[];
    const result: any = await run([back, broken], ventas);
    expect(result.sales.perMonth).toEqual([expect.objectContaining({ month: '2026-02', ingresos: 0, ganancia: -80, ventas: 0 })]);
    expect(result.summary.inventoryUnsoldUnits).toBe(1);
  });

  it('con filtro de vendedor la devolución no se descuenta dos veces', async () => {
    const p = product(1, '2026-01-10', 100);
    const ventas = [{ id: 1, productoId: 1, producto: p, fechaVenta: '2026-02-15', precioVenta: 150, ganancia: 50, cantidad: 1,
      precioDevuelto: 30, costoDevuelto: 0, vendedor: 'Gonzalo' }] as unknown as Venta[];
    const all: any = await run([p], ventas);
    const seller: any = await run([p], ventas, { vendedor: 'Gonzalo' });
    expect(all.sales.perMonth[0]).toEqual(expect.objectContaining({ ingresos: 120, ganancia: 20 }));
    expect(seller.sales.perMonth[0]).toEqual(expect.objectContaining({ ingresos: 120, ganancia: 20 }));
  });

  it('las ventas con costo pendiente cuentan el ingreso pero no la ganancia ni la alerta de margen', async () => {
    const p = product(1, '2026-01-10', 100);
    const q = product(2, '2026-01-10', 100);
    const ventas = [
      { id: 1, productoId: 1, producto: p, fechaVenta: '2026-02-15', precioVenta: 150, ganancia: 50, cantidad: 1 },
      { id: 2, productoId: 2, producto: q, fechaVenta: '2026-02-16', precioVenta: 200, ganancia: null, costoPendiente: true, cantidad: 1 },
    ] as unknown as Venta[];
    const result: any = await run([p, q], ventas);
    expect(result.sales.perMonth[0]).toEqual(expect.objectContaining({ ingresos: 350, ingresosConCosto: 150, ganancia: 50, ventasSinCosto: 1 }));
    expect(result.alerts.lowMarginVentas.map((v: any) => v.id)).not.toContain(2);
  });

  it('una compra en soles no se trata como dólares y la fecha se compara por día', async () => {
    const pen = product(1, '2026-01-31', 1000, { valor: { fechaCompra: new Date(2026, 0, 31, 15, 0), valorProducto: 1000, monedaCompra: 'PEN', costoTotal: 1000 } } as any);
    const result: any = await run([pen], [], { fromCompra: '2026-01-01', toCompra: '2026-01-31' });
    expect(result.comprasPeriodo).toEqual([expect.objectContaining({ monedaCompra: 'PEN', precioUSD: null, valorSoles: 1000 })]);
  });

  it('el panel financiero descuenta devoluciones de equipos y usa unidades netas', async () => {
    const service = make();
    const p = product(1, '2026-01-10', 100);
    const back = product(2, '2026-01-10', 80);
    const ventas = [
      { id: 1, productoId: 1, producto: p, fechaVenta: '2026-02-15', precioVenta: 150, cantidad: 1, precioDevuelto: 30, costoDevuelto: 0 },
      { id: 2, productoId: 2, producto: back, fechaVenta: '2026-02-16', precioVenta: 120, cantidad: 1, cantidadDevuelta: 1,
        precioDevuelto: 120, costoDevuelto: 80, estadoComercial: 'cancelada' },
    ] as unknown as Venta[];
    jest.spyOn(service as any, 'getAnalyticsUniverseCached').mockResolvedValue({ productos: [p, back], ventas });
    const result: any = await service.financialDashboard({ from: '2026-02-01', to: '2026-02-28' });
    expect(result.summary).toEqual(expect.objectContaining({ income: 120, cost: 100, grossProfit: 20, recoveredCapital: 100 }));
    expect(result.sales.find((row: any) => row.id === 2)).toEqual(expect.objectContaining({ units: 0, income: 0, cost: 0 }));
  });

  it('profit no cuenta costos pendientes de ventas de otro vendedor', async () => {
    const service = make();
    const q = product(2, '2026-01-10', 0, { valor: null as any, vendedor: 'Otro' });
    const ventas = [{ id: 2, productoId: 2, producto: q, vendedor: 'Otro', fechaVenta: '2026-02-16', precioVenta: 200, cantidad: 1 }] as unknown as Venta[];
    jest.spyOn(service as any, 'getAnalyticsUniverseCached').mockResolvedValue({ productos: [q], ventas });
    const mine: any = await service.profit({ vendedor: 'Gonzalo' } as any);
    const all: any = await service.profit({} as any);
    expect(mine.missingCosts).toBe(0);
    expect(all.missingCosts).toBe(1);
  });

  it('logística cuenta paquetes perdidos (nunca entregados) y cuántos se reembolsaron', async () => {
    const service = make();
    const ok = product(1, '2026-01-10', 100);
    const lostPaid = product(2, '2026-01-10', 100, { cierreMotivo: 'perdido' } as any);
    const lostOpen = product(3, '2026-01-10', 100, { cierreMotivo: 'perdido' } as any);
    const broken = product(4, '2026-01-10', 100, { cierreMotivo: 'no_comercializable' } as any);
    jest.spyOn(service as any, 'getAnalyticsUniverseCached').mockResolvedValue({
      productos: [ok, lostPaid, lostOpen, broken], ventas: [], vendidosHistoricosIds: [], perdidosReembolsadosIds: [2, 99],
    });
    const result: any = await service.summary({});
    expect(result.logistica.paquetesPerdidos).toEqual({ total: 4, perdidos: 2, reembolsados: 1, sinReembolso: 1, rate: 50, rateReembolsados: 25 });
  });

  describe('meses terminados sin ventas', () => {
    beforeEach(() => { jest.useFakeTimers({ now: new Date('2026-05-10T17:00:00Z') }); });
    afterEach(() => { jest.useRealTimers(); });
    const setup = () => {
      const service = make();
      const p = product(1, '2026-01-10', 100);
      const lost = product(2, '2026-01-12', 80, { cierreMotivo: 'perdido' } as any);
      const ventas = [{ id: 1, productoId: 1, producto: p, fechaVenta: '2026-02-15', precioVenta: 150, cantidad: 1 }] as unknown as Venta[];
      jest.spyOn(service as any, 'getAnalyticsUniverseCached').mockResolvedValue({ productos: [p, lost], ventas });
      return service;
    };

    it('aparecen en 0 y el mes en curso vacío no', async () => {
      const result: any = await setup().financialDashboard({});
      const months = ['2026-01', '2026-02', '2026-03', '2026-04'];
      expect(result.evolution.map((row: any) => row.period)).toEqual(months);
      expect(result.evolution[3]).toEqual(expect.objectContaining({ income: 0, cost: 0, grossProfit: 0 }));
      expect(result.capitalByMonth.map((row: any) => row.period)).toEqual(months);
    });

    it('un mes pasado vacío se ve día por día, y antes del primer registro no se inventa nada', async () => {
      const service = setup();
      const march: any = await service.financialDashboard({ from: '2026-03-01', to: '2026-03-31', groupBy: 'day' });
      expect(march.evolution).toHaveLength(31);
      const before: any = await service.financialDashboard({ from: '2025-03-01', to: '2025-03-31', groupBy: 'day' });
      expect(before.evolution).toEqual([]);
    });

    it('la curva de ganancia llega hasta el último mes terminado, sin meses futuros', async () => {
      const service = setup();
      const all: any = await service.profit({} as any);
      expect(all.rows.map((row: any) => row.period)).toEqual(['2026-02', '2026-03', '2026-04']);
      const year: any = await service.profit({ from: '2026-01-01', to: '2026-12-31' } as any);
      expect(year.rows.map((row: any) => row.period)).toEqual(['2026-01', '2026-02', '2026-03', '2026-04']);
    });

    it('un equipo cerrado como perdido no cuenta como stock', async () => {
      const result: any = await setup().financialDashboard({ to: '2026-03-31' });
      expect(result.summary).toEqual(expect.objectContaining({ inventoryCapital: 0, inventoryCapitalAtEnd: 0 }));
    });
  });
});
