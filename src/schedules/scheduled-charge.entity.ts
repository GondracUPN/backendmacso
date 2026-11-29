import { Entity, PrimaryGeneratedColumn, Column, Index, CreateDateColumn, UpdateDateColumn } from 'typeorm';

export interface LoanTerms {
  name: string;
  principal: number;
  tea: number;
  months: number;
  customPayment: number | null;
}

@Entity('scheduled_charges')
@Index('scheduled_charges_loan_key_unique', ['userId', 'loanKey'], { unique: true })
export class ScheduledCharge {
  @PrimaryGeneratedColumn()
  id: number;

  @Index()
  @Column({ name: 'user_id' })
  userId: number;

  @Column({ type: 'varchar', length: 10 })
  metodoPago: 'debito' | 'credito';

  @Column({ type: 'varchar', length: 24 })
  tipo: 'recurrente' | 'cuotas';

  @Column({ type: 'varchar', length: 140 })
  concepto: string; // normalizado

  @Column({ type: 'varchar', length: 3, default: 'PEN' })
  moneda: 'PEN' | 'USD';

  @Column({ type: 'numeric', precision: 12, scale: 2 })
  monto: string;

  @Column({ type: 'date' })
  nextDate: string; // próxima fecha de generación

  @Column({ name: 'anchor_day', type: 'smallint', nullable: true })
  anchorDay?: number | null;

  @Column({ type: 'date', nullable: true })
  lastDate?: string | null;

  @Column({ type: 'smallint', nullable: true })
  remaining?: number | null; // solo para cuotas

  @Column({ type: 'varchar', length: 32, nullable: true })
  tarjeta?: string | null; // para crédito

  @Column({ type: 'varchar', length: 32, nullable: true })
  tarjetaPago?: string | null; // para débito pago_tarjeta si aplica

  @Column({ type: 'boolean', default: true })
  active: boolean;

  @Column({ name: 'loan_key', type: 'varchar', length: 80, nullable: true })
  loanKey?: string | null;

  @Column({ name: 'loan_terms', type: 'jsonb', nullable: true })
  loanTerms?: LoanTerms | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}

