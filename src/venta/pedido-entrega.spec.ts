import { entregadoInicial, entregaPedido } from './pedido-entrega';

describe('entrega de pedidos al cliente', () => {
  it.each([
    ['MS-530', '2026-11-29'], ['MS-529', '2026-11-29'], ['MS-361', '2026-11-27'], ['ACC-364', '2026-11-11'],
    ['MS-522', '2026-12-01'], ['MS-900', '2027-02-10'],
  ])('%s del %s empieza sin entregar', (codigo, fecha) => expect(entregadoInicial(codigo, fecha)).toBe(false));

  it.each([
    ['MS-515', '2026-11-21'], ['MS-518', '2026-11-10'], ['ACC-423', '2026-11-27'], ['MS-477', '2026-10-27'],
    ['ACC-364', '2026-08-02'], ['MS-364', '2026-11-11'],
  ])('%s del %s ya fue entregado', (codigo, fecha) => expect(entregadoInicial(codigo, fecha)).toBe(true));

  it('usa el día de Lima para fechas con hora', () =>
    expect(entregadoInicial('MS-1', new Date('2026-12-01T03:00:00Z'))).toBe(true));

  it('la marca manual manda sobre la situación inicial, y la venta sobre su reserva', () => {
    expect(entregaPedido('MS-530', '2026-11-29', { entregadoCliente: true, fechaEntregaCliente: '2026-12-20' }))
      .toEqual({ entregado: true, fechaEntrega: '2026-12-20' });
    expect(entregaPedido('MS-477', '2026-10-27', { entregadoCliente: false })).toEqual({ entregado: false, fechaEntrega: null });
    expect(entregaPedido('MS-900', '2027-01-01', { entregadoCliente: null }, { entregadoCliente: true })).toMatchObject({ entregado: true });
    expect(entregaPedido('MS-900', '2027-01-01', { entregadoCliente: false }, { entregadoCliente: true })).toMatchObject({ entregado: false });
  });
});
