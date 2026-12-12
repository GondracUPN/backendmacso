import { MigrationInterface, QueryRunner } from 'typeorm';
import { restoreLegacyAdminExpenseConcepts } from '../catalog/legacy-expense-concepts';

export class RecuperarConceptosHistoricosAdmin1796688000000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await restoreLegacyAdminExpenseConcepts(q);
  }

  async down(): Promise<void> {
    // Conserva la propiedad de los conceptos al volver a la versión anterior.
  }
}
