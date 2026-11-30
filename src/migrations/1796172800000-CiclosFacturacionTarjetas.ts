import { MigrationInterface, QueryRunner } from 'typeorm';
import { migrationTable } from '../common/migration-table';

export class CiclosFacturacionTarjetas1796172800000 implements MigrationInterface {
  async up(qr: QueryRunner): Promise<void> {
    const cards = migrationTable(qr, 'cards');
    await qr.query(`ALTER TABLE ${cards} ADD COLUMN IF NOT EXISTS billing_cycles jsonb NOT NULL DEFAULT '{}'::jsonb`);
  }

  async down(): Promise<void> {
    // Conserva los estados de cuenta guardados.
  }
}
