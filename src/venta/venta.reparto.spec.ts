import { sellerMetrics } from '../analytics/analytics.service';
import { VentaService } from './venta.service';

function setup(cambios: any = {}) {
  const producto: any = { id: 7, tipo: 'macbook', vendedor: 'ambos',
    valor: { valorProducto: 200, monedaCompra: 'USD', costoEnvio: 0, costoTotal: 800 } };
  const venta: any = { id: 12, productoId: 7, vendedor: 'ambos', precioVenta: 1200, ganancia: 400, tipoCambio: 4,
    tipoCambioGonzalo: 4, tipoCambioRenato: 4, ajusteRepartoGonzalo: 0, fechaVenta: '2026-12-01', estadoComercial: 'entregada', ...cambios };
  const valorRepo = { save: jest.fn(async (v: any) => v) };
  const service: any = new VentaService({ findOne: async () => venta, save: async (v: any) => v } as any, {} as any,
    { findOne: async () => producto } as any, valorRepo as any, { del: async () => undefined } as any);
  const cobros = jest.spyOn(service, 'syncSaleIncome').mockResolvedValue(undefined);
  return { service, venta, producto, valorRepo, cobros, editar: (dto: any) => service.updateSale(12, dto) };
}

describe('reparto de la ganancia en ventas de ambos', () => {
  it('mueve la ganancia de uno a otro sin cambiar costos ni el total', async () => {
    const { editar, producto, valorRepo, cobros } = setup();
    const saved = await editar({ ajusteRepartoGonzalo: 100 });
    expect(saved).toMatchObject({ ajusteRepartoGonzalo: 100, precioVenta: 1200, ganancia: 400 });
    expect(valorRepo.save).not.toHaveBeenCalled();
    expect(cobros).not.toHaveBeenCalled();
    const venta = { ...saved, producto };
    expect(sellerMetrics(venta, 'gonzalo')).toMatchObject({ income: 700, cost: 400, ganancia: 300, share: 0.5 });
    expect(sellerMetrics(venta, 'renato')).toMatchObject({ income: 500, cost: 400, ganancia: 100, share: 0.5 });
  });

  it('sin reparto editado conserva mitad y mitad', () => {
    const { venta, producto } = setup();
    delete venta.ajusteRepartoGonzalo;
    for (const seller of ['gonzalo', 'renato']) expect(sellerMetrics({ ...venta, producto }, seller)).toMatchObject({ income: 600, ganancia: 200 });
  });

  it('permite cambiar solo el reparto de una venta con devolución parcial', async () => {
    const { editar } = setup({ cantidadDevuelta: 1 });
    await expect(editar({ ajusteRepartoGonzalo: -50 })).resolves.toMatchObject({ ajusteRepartoGonzalo: -50 });
    await expect(editar({ ajusteRepartoGonzalo: -50, precioVenta: 900 })).rejects.toThrow('devoluciones');
  });

  it('rechaza ventas canceladas, de un solo vendedor o un reparto excesivo', async () => {
    await expect(setup({ estadoComercial: 'cancelada' }).editar({ ajusteRepartoGonzalo: 10 })).rejects.toThrow('devoluciones');
    await expect(setup({ vendedor: 'Gonzalo' }).editar({ ajusteRepartoGonzalo: 10 })).rejects.toThrow('venta de ambos');
    await expect(setup().editar({ ajusteRepartoGonzalo: 600.01 })).rejects.toThrow('mitad del precio');
  });

  it('se conserva al editar otros datos y se borra si deja de ser de ambos', async () => {
    await expect(setup({ ajusteRepartoGonzalo: 100 }).editar({ precioVenta: 1300 })).resolves.toMatchObject({ ajusteRepartoGonzalo: 100, ganancia: 500 });
    await expect(setup({ ajusteRepartoGonzalo: 100 }).editar({ vendedor: 'Renato' })).resolves.toMatchObject({ ajusteRepartoGonzalo: 0 });
  });
});
