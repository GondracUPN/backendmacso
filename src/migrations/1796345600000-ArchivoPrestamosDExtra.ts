import { MigrationInterface, QueryRunner } from 'typeorm';
import { migrationTable } from '../common/migration-table';

export class ArchivoPrestamosDExtra1796345600000 implements MigrationInterface {
  async up(qr: QueryRunner): Promise<void> {
    const table = migrationTable(qr, 'gastos');
    await qr.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS prestamo_archivado_at timestamptz`);
  }

  async down(): Promise<void> {
    // Conserva las exclusiones de D.Extra.
  }
}
