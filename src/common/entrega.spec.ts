import { entregaReal, repartirEntrega } from './entrega';

describe('costo real del delivery', () => {
  it('el Metropolitano siempre cuesta 7 aunque llegue otro importe', () => {
    expect(entregaReal({ medio: 'metropolitano', costo: 50 })).toEqual({ entregaMedio: 'metropolitano', entregaCosto: 7 });
  });
  it('el taxi exige su importe y lo redondea a céntimos', () => {
    expect(entregaReal({ medio: 'taxi', costo: 18.499 })).toEqual({ entregaMedio: 'taxi', entregaCosto: 18.5 });
    for (const costo of [undefined, null, 0, -4, NaN]) expect(() => entregaReal({ medio: 'taxi', costo })).toThrow('taxi');
  });
  it('sin medio borra lo registrado y rechaza medios desconocidos', () => {
    expect(entregaReal({ medio: null, costo: 9 })).toEqual({ entregaMedio: null, entregaCosto: null });
    expect(() => entregaReal({ medio: 'moto' as any, costo: 9 })).toThrow('Metropolitano');
  });
  it('reparte un viaje sin perder céntimos', () => {
    expect(repartirEntrega(7, 3)).toEqual([2.34, 2.33, 2.33]);
    expect(repartirEntrega(7, 1)).toEqual([7]);
  });
});
