import { claveAccesorioApple, COMPATIBILIDAD_ACCESORIO, modelosCompatiblesAccesorio } from './accessory-compatibility-rules';
import { AppleCatalogService } from './apple-catalog.service';

describe('compatibilidad automática de accesorios Apple', () => {
  it.each([
    ['Apple Pencil Pro', 'pencil-pro'], ['Apple Pencil USB-C', 'pencil-usbc'], ['Apple Pencil USB C', 'pencil-usbc'],
    ['apple pencil (usbc)', 'pencil-usbc'], ['Apple Pencil 2.ª generación', 'pencil-2'], ['Apple Pencil 2', 'pencil-2'],
    ['Apple Pencil 2da gen', 'pencil-2'], ['Apple Pencil (2nd generation)', 'pencil-2'], ['Apple Pencil segunda generación', 'pencil-2'],
    ['Apple Pencil 1.ª generación', 'pencil-1'], ['Apple Pencil 1ra gen', 'pencil-1'],
    ['Magic Keyboard 11" – A2261', 'a2261'], ['Magic Keyboard 12.9" – A1998', 'a1998'], ['Magic Keyboard 12.9" – A2480', 'a2480'],
    ['Magic Keyboard para iPad Pro 11" – A2975', 'a2975'], ['Magic Keyboard para iPad Pro 13" – A2974', 'a2974'],
    ['Magic Keyboard para iPad Air 11" – A3339', 'a3339'], ['Magic Keyboard para iPad Air 13" – A3340', 'a3340'],
    ['Magic Keyboard Folio – A2695', 'a2695'], ['Magic Keyboard iPad Air 13″', 'a3340'], ['Magic Keyboard iPad Pro 11 M4', 'a2975'],
  ])('reconoce %s', (nombre, clave) => expect(claveAccesorioApple(nombre)).toBe(clave));

  it.each(['Apple Pencil', 'Funda para Apple Pencil 2', 'Apple Pencil 2 puntas de repuesto', 'Ascend keyboard case esr', 'Magic Keyboard',
    'Magic Keyboard con Touch ID', 'Magic Keyboard iPad Pro 11', 'Magic Keyboard A2449', 'AirTag – 2.ª generación', 'Cargador 20W', '', null,
  ])('no adivina con %s', (nombre) => expect(claveAccesorioApple(nombre)).toBeNull());

  it('todas las reglas apuntan a modelos que existen en el catálogo', async () => {
    const servicio = new AppleCatalogService({ find: async () => [], findOne: async () => null } as any, { query: async () => [] } as any, {} as any, {} as any);
    const filas = await servicio.accessoryCompatibility();
    const ids = new Set(filas.map((fila) => fila.id));
    expect(Object.values(COMPATIBILIDAD_ACCESORIO).flat().filter((id) => !ids.has(id))).toEqual([]);
    expect(modelosCompatiblesAccesorio('Magic Keyboard para iPad Pro 13" – A2974', filas).sort()).toEqual(['iPad Pro 13″ (M4)', 'iPad Pro 13″ (M5)']);
    expect(modelosCompatiblesAccesorio('Apple Pencil Pro', filas)).toHaveLength(12);
    expect(await servicio.accessorySuggestion('Apple Pencil 2')).toHaveLength(11);
  });
});
