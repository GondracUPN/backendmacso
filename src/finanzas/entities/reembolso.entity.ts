import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';
import { ReembolsoEvento } from './reembolso-evento.entity';

export const ESTADOS_REEMBOLSO = [
  'en_transito',
  'incidencia',
  'reclamo_abierto',
  'aprobado',
  'reembolso_parcial',
  'recibido',
  'rechazado',
  'perdida_definitiva',
  'anulado',
] as const;
export type EstadoReembolso = (typeof ESTADOS_REEMBOLSO)[number];
/**
 * no_llego: devolución total (cierra el producto). dano_parcial: devolución chica por equipo dañado.
 * devolucion_tax: devolución de taxes (por defecto el 7% incluido en el total: total − total/1.07); parcial y sin saldo al cliente.
 */
export const TIPOS_RECLAMO = ['no_llego', 'dano_parcial', 'devolucion_tax'] as const;
export type TipoReclamo = (typeof TIPOS_RECLAMO)[number];
/** Reclamos que solo devuelven parte del dinero: no cierran el producto ni cancelan la venta. */
export const TIPOS_RECLAMO_PARCIAL: readonly TipoReclamo[] = ['dano_parcial', 'devolucion_tax'];
export const esReclamoParcial = (tipo?: string | null) => TIPOS_RECLAMO_PARCIAL.includes(tipo as TipoReclamo);
/** Fragmento SQL con los tipos parciales, para filtros IN / NOT IN. */
export const SQL_TIPOS_RECLAMO_PARCIAL = TIPOS_RECLAMO_PARCIAL.map((t) => `'${t}'`).join(',');
export const MOTIVO_EQUIPO_DANADO = 'Equipo dañado.';
export const MOTIVO_DEVOLUCION_TAX = 'Devolución de taxes.';

@Entity('reembolsos')
@Check('chk_reembolso_estado', `estado IN (${ESTADOS_REEMBOLSO.map(e => `'${e}'`).join(',')})`)
export class Reembolso {
  @Column({ name: 'reversion_reclamo', type: 'jsonb', nullable: true })
  reversionReclamo?: {
    cierreMotivo: string | null;
    ventas: Array<{ id: number; estadoComercial: string; anuladaAt: string | null; anuladaPor: number | null; anulacionMotivo: string | null; saldoIds: number[] }>;
    // Devolución parcial: ajuste aplicado a la venta (costo recuperado y precio devuelto, en céntimos PEN).
    ajusteVenta?: { ventaId: number; costoCents: number; precioCents: number } | null;
  } | null;
  @PrimaryGeneratedColumn()
  id: number;

  @Index()
  @Column({ name: 'producto_id', type: 'int' })
  productoId: number;

  @Column({ type: 'varchar', length: 30, default: 'incidencia' })
  estado: EstadoReembolso;

  @Column({ name: 'tipo_reclamo', type: 'varchar', length: 20, default: 'no_llego' })
  tipoReclamo: TipoReclamo;

  // Devolución parcial: soles que pasan a saldo a favor del cliente del pedido al emitirse.
  @Column({ name: 'saldo_cliente_pen', type: 'numeric', precision: 12, scale: 2, nullable: true })
  saldoClientePen?: string | null;

  @Column({ type: 'varchar', length: 3, default: 'PEN' })
  moneda: 'PEN' | 'USD';

  // Tipo de cambio de la compra original (para medir diferencias cambiarias).
  @Column({
    name: 'tipo_cambio_compra',
    type: 'numeric',
    precision: 10,
    scale: 4,
    nullable: true,
  })
  tipoCambioCompra?: string | null;

  // Costo del producto en soles al momento de la compra.
  @Column({ name: 'costo_original', type: 'numeric', precision: 12, scale: 2 })
  costoOriginal: string;

  @Column({
    name: 'gastos_adicionales',
    type: 'numeric',
    precision: 12,
    scale: 2,
    default: 0,
  })
  gastosAdicionales: string;

  // Importes en la moneda del reclamo.
  @Column({
    name: 'monto_reclamado',
    type: 'numeric',
    precision: 12,
    scale: 2,
    default: 0,
  })
  montoReclamado: string;

  @Column({
    name: 'monto_aprobado',
    type: 'numeric',
    precision: 12,
    scale: 2,
    nullable: true,
  })
  montoAprobado?: string | null;

  @Column({ name: 'cuenta_devolucion_id', type: 'int', nullable: true })
  cuentaDevolucionId?: number | null;

  @Column({ name: 'fecha_incidencia', type: 'date', nullable: true })
  fechaIncidencia?: string | null;

  @Column({ name: 'fecha_cierre', type: 'date', nullable: true })
  fechaCierre?: string | null;

  @Column({ type: 'varchar', length: 120, nullable: true })
  referencia?: string | null;

  @Column({ type: 'text', nullable: true })
  motivo?: string | null;

  @OneToMany(() => ReembolsoEvento, (e) => e.reembolso)
  eventos?: ReembolsoEvento[];

  @Column({ name: 'creado_por', type: 'int', nullable: true })
  creadoPor?: number | null;

  @VersionColumn({ default: 1 })
  version: number;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
