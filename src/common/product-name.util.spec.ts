import { formatAppleWatchModel, formatAppleWatchName } from './product-name.util';

describe('Apple Watch product names', () => {
  it.each([
    [{ gama: 'SE', generacion: '3', tamano: '44 mm' }, 'Apple Watch SE 3 44 mm'],
    [{ gama: 'Ultra', generacion: '2', tamano: '49' }, 'Apple Watch Ultra 2 49 mm'],
    [{ gama: 'Series', generacion: '11', tamano: '46 mm' }, 'Apple Watch Series 11 46 mm'],
    [{ gama: 'Series', generacion: 'Series 10', tamano: '46 mm' }, 'Apple Watch Series 10 46 mm'],
    [{ gama: 'Ultra 2', generacion: '2', tamano: '49 mm' }, 'Apple Watch Ultra 2 49 mm'],
  ])('formats the full model, generation and size', (detail, expected) => {
    expect(formatAppleWatchName(detail)).toBe(expected);
  });

  it('returns a complete model for analytics grouping', () => {
    expect(formatAppleWatchModel({ gama: 'Ultra', generacion: '3' })).toBe('Ultra 3');
  });
});

import { formatProductDisplay, formatProductModel } from './product-name.util';

describe('formatProductModel', () => {
  it.each([
    ['iphone', { numero: '14', modelo: 'Pro Max' }, 'iPhone 14 Pro Max'],
    ['iphone', { numero: '14', modelo: 'Normal' }, 'iPhone 14 Normal'],
    ['ipad', { gama: 'Pro', procesador: 'M1', tamano: '12.9' }, 'iPad Pro M1 12.9"'],
    ['ipad', { gama: 'Air', procesador: 'M1' }, 'iPad Air M1 10.9"'],
    ['ipad', { gama: 'Air', procesador: 'Gen 4', tamano: '10.9' }, 'iPad Air Gen 4 10.9"'],
    ['ipad', { gama: 'Normal', generacion: '11' }, 'iPad Gen 11 11"'],
    ['ipad', { gama: 'Mini', generacion: '7' }, 'iPad Mini Gen 7 8.3"'],
    ['watch', { generacion: 'Ultra 2', conexion: 'GPS + Cel' }, 'Apple Watch Ultra 2 49 mm'],
    ['macbook', { gama: 'Pro', procesador: 'M3 Pro', tamano: '14' }, 'MacBook Pro M3 Pro 14"'],
    ['macmini', { procesador: 'M4' }, 'Mac mini M4'],
    ['imac', { procesador: 'M4', tamano: '24' }, 'iMac M4 24"'],
    ['airpods', { modelo: 'AirPods Pro 3' }, 'AirPods Pro 3'],
  ])('%s %j -> %s', (tipo, detalle, esperado) => {
    expect(formatProductModel(tipo, detalle)).toBe(esperado);
  });

  it('agrega memoria y conexión sin mostrar la RAM fuera de Mac', () => {
    expect(formatProductDisplay('iphone', { numero: '15', modelo: 'Pro', almacenamiento: '256 GB', ram: '8 GB' })).toBe('iPhone 15 Pro · 256 GB');
    expect(formatProductDisplay('macbook', { gama: 'Air', procesador: 'M2', tamano: '13', ram: '16 GB', almacenamiento: '512 GB' }))
      .toBe('MacBook Air M2 13" · 16 GB RAM · 512 GB');
    expect(formatProductDisplay('macbook', { gama: 'Air', procesador: 'M2', tamano: '13', ram: '8', almacenamiento: '1' })).toBe('MacBook Air M2 13" · 8 GB RAM · 1 TB');
  });
});
