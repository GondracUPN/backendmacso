import { enGrupos } from './en-grupos';
import { fotoColumnas, guardarCambios } from './guardar-cambios';

const columna = (propertyName: string, type: any, extra = {}) => ({
  propertyName, type, isPrimary: false, isVirtual: false, isUpdate: true, relationMetadata: undefined,
  getEntityValue: (e: any) => e[propertyName], ...extra,
});
const repo = () => ({
  metadata: { columns: [columna('id', 'int', { isPrimary: true }), columna('precio', 'numeric'), columna('nombre', 'varchar'), columna('datos', 'jsonb')] },
  update: jest.fn(), save: jest.fn(),
}) as any;

describe('guardarCambios', () => {
  it('no consulta la base si nada cambió, aunque el decimal venga como texto', async () => {
    const r = repo(); const e: any = { id: 1, precio: '10.00', nombre: 'a', datos: { x: 1 } };
    const foto = fotoColumnas(r, e);
    e.precio = 10; e.datos = { x: 1 };
    await guardarCambios(r, e, foto);
    expect(r.update).not.toHaveBeenCalled();
  });
  it('escribe solo lo modificado, permite null y no repite un cambio ya guardado', async () => {
    const r = repo(); const e: any = { id: 1, precio: '10.00', nombre: 'a', datos: null };
    const foto = fotoColumnas(r, e);
    e.precio = 12.5; e.nombre = null;
    await guardarCambios(r, e, foto);
    await guardarCambios(r, e, foto);
    expect(r.update).toHaveBeenCalledTimes(1);
    expect(r.update).toHaveBeenCalledWith(1, { precio: 12.5, nombre: null });
  });
});

describe('enGrupos', () => {
  it('conserva el orden y no supera el máximo simultáneo', async () => {
    let activas = 0, pico = 0;
    const tareas = Array.from({ length: 7 }, (_, i) => async () => {
      pico = Math.max(pico, ++activas); await new Promise((r) => setTimeout(r, 2)); activas--; return i;
    });
    expect(await enGrupos(tareas, 3)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(pico).toBe(3);
  });
  it('propaga el error', async () => {
    await expect(enGrupos([async () => 1, async () => { throw new Error('x'); }])).rejects.toThrow('x');
  });
});
