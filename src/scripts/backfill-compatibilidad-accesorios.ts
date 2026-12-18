/** Completa los modelos compatibles de accesorios Apple que no tienen ninguno. Simula salvo con --apply. */
import 'reflect-metadata';
import { config } from 'dotenv';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { AppleCatalogService } from '../apple-catalog/apple-catalog.service';
import { CatalogItem } from '../catalog/catalog-item.entity';

config({ path: join(process.cwd(), '.env'), quiet: true });
async function main() {
  const aplicar = process.argv.includes('--apply');
  const ds = new DataSource({ type: 'postgres', url: process.env.DATABASE_URL, schema: process.env.DB_SCHEMA || 'public',
    synchronize: false, entities: [join(__dirname, '../**/*.entity.ts')], logging: false });
  await ds.initialize();
  try {
    const catalogo = new AppleCatalogService(ds.getRepository(CatalogItem), ds, {} as any, {} as any);
    await ds.transaction(async (m) => {
      const filas: Array<{ id: number; detalleId: number; modelo: string }> = await m.query(
        `SELECT p.id, d.id AS "detalleId", d.modelo FROM producto p JOIN producto_detalle d ON d.id = p."detalleId"
         WHERE LOWER(p.tipo) = 'accesorios' AND p."archivadoAt" IS NULL AND COALESCE(cardinality(d."modelosCompatibles"), 0) = 0
         ORDER BY p.id FOR UPDATE OF d`);
      for (const fila of filas) {
        const modelos = await catalogo.accessorySuggestion(fila.modelo);
        if (!modelos.length) continue;
        if (aplicar) await m.query('UPDATE producto_detalle SET "modelosCompatibles" = $2 WHERE id = $1', [fila.detalleId, modelos]);
        console.log(`${aplicar ? 'Completado' : 'Simulado'} #${fila.id} ${fila.modelo}: ${modelos.length} modelos`);
      }
    });
  } finally { await ds.destroy(); }
}
main().catch((error) => { console.error(error?.message || error); process.exitCode = 1; });
