import { MigrationInterface, QueryRunner } from 'typeorm';
import { migrationTable } from '../common/migration-table';

export class PrestamosGastos1796086400000 implements MigrationInterface {
  async up(qr: QueryRunner): Promise<void> {
    const table = migrationTable(qr, 'scheduled_charges');
    await qr.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS loan_key varchar(80)`);
    await qr.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS loan_terms jsonb`);
    await qr.query(`CREATE UNIQUE INDEX IF NOT EXISTS scheduled_charges_loan_key_unique ON ${table} (user_id, loan_key)`);
  }

  async down(): Promise<void> {
    // Conserva los préstamos y su vínculo con los pagos registrados.
  }
}
