import { MigrationInterface, QueryRunner } from 'typeorm';
import { migrationTable } from '../common/migration-table';

export class PrestamosClientes1796259200000 implements MigrationInterface {
  async up(qr: QueryRunner): Promise<void> {
    const table = migrationTable(qr, 'gastos');
    await qr.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS prestamo_persona varchar(80)`);
    await qr.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS prestamo_id int`);
    await qr.query(`CREATE INDEX IF NOT EXISTS gastos_prestamo_id_idx ON ${table} (prestamo_id)`);
  }

  async down(): Promise<void> {
    // Conserva los préstamos a clientes y sus devoluciones.
  }
}
