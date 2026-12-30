import { MigrationInterface, QueryRunner } from 'typeorm';
import { migrationTable } from '../common/migration-table';

export class AjustePago1798416000000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE ${migrationTable(q, 'gastos')} ADD COLUMN IF NOT EXISTS "ajuste_pago" jsonb`);
  }

  async down(): Promise<void> {
    // Conserva las asignaciones manuales de pagos.
  }
}
