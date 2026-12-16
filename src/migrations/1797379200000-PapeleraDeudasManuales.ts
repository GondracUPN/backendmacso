import { MigrationInterface, QueryRunner } from 'typeorm';
import { migrationTable } from '../common/migration-table';

export class PapeleraDeudasManuales1797379200000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE ${migrationTable(q, 'gastos')} ADD COLUMN IF NOT EXISTS deleted_at timestamptz`);
  }

  async down(q: QueryRunner): Promise<void> {
    // Sin la columna, las deudas y préstamos eliminados volverían a verse como activos.
    await q.query(`DELETE FROM ${migrationTable(q, 'gastos')} WHERE deleted_at IS NOT NULL`);
    await q.query(`ALTER TABLE ${migrationTable(q, 'gastos')} DROP COLUMN IF EXISTS deleted_at`);
  }
}
