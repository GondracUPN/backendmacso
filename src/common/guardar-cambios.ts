import { ObjectLiteral, Repository } from 'typeorm';

type Foto = Record<string, string>;

const NUMERICOS = new Set(['numeric', 'decimal', 'int', 'integer', 'bigint', 'float', 'real']);

function normalizar(valor: any, tipo: unknown): string {
  if (valor === null || valor === undefined) return 'null';
  if (valor instanceof Date) return valor.toISOString();
  // Postgres devuelve los decimales como texto: '10.00' y 10 son el mismo valor.
  if (NUMERICOS.has(String(tipo)) || tipo === Number) return String(Number(valor));
  return JSON.stringify(valor);
}

const columnas = (repo: Repository<any>) => repo.metadata.columns
  .filter((c) => !c.isPrimary && !c.relationMetadata && !c.isVirtual && c.isUpdate);

/** Copia de las columnas tal como estan en la base, para guardar despues solo lo que cambie. */
export function fotoColumnas<T extends ObjectLiteral>(repo: Repository<T>, entidad?: T | null): Foto {
  if (!repo.metadata || !entidad) return {};
  return Object.fromEntries(columnas(repo).map((c) => [c.propertyName, normalizar(c.getEntityValue(entidad), c.type)]));
}

/**
 * Un solo UPDATE con las columnas modificadas desde `foto` (o ninguna consulta si nada cambio).
 * `save()` relee la fila y sus relaciones y abre su propia transaccion: hasta 7 viajes a la base.
 * No pisa columnas que otra operacion haya cambiado entretanto (p. ej. el stock).
 */
export async function guardarCambios<T extends ObjectLiteral>(repo: Repository<T>, entidad: T, foto: Foto): Promise<void> {
  // Repositorios simulados en pruebas: no tienen metadatos.
  if (!repo.metadata) { await repo.save(entidad as any); return; }
  const cambios: Record<string, any> = {};
  for (const c of columnas(repo)) {
    const valor = c.getEntityValue(entidad);
    const actual = normalizar(valor, c.type);
    if (valor === undefined || actual === foto[c.propertyName]) continue;
    cambios[c.propertyName] = valor;
    foto[c.propertyName] = actual;
  }
  if (Object.keys(cambios).length) await repo.update((entidad as any).id, cambios as any);
}
