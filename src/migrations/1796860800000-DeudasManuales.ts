import { MigrationInterface, QueryRunner } from 'typeorm';
import { migrationTable } from '../common/migration-table';

export class DeudasManuales1796860800000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE ${migrationTable(q, 'gastos')} ADD COLUMN IF NOT EXISTS deuda_manual jsonb`);
  }

  async down(): Promise<void> {
    // Conserva las deudas y sus pagos al volver a la versión anterior.
  }
}
