// producto.entity.ts
import {
  Entity,
  Check,
  Index,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
  OneToMany,
  OneToOne,
  Relation,
} from 'typeorm';
import { ProductoAccesoriosStock } from '../inventario/producto-accesorios-stock.entity';
import { ProductoDetalle } from './producto-detalle.entity';
import { ProductoValor } from './producto-valor.entity';
import { Tracking } from '../tracking/tracking.entity';
import { Venta } from '../venta/venta.entity';
import { AccesorioReferencia } from '../accesorios/accesorio-referencia.entity';

@Entity()
@Check('producto_empaque_accesorio_chk', `"empaqueAccesorio" IS NULL OR (lower(tipo) = 'accesorios' AND "empaqueAccesorio" IN ('con_caja','sin_caja','sin_indicar'))`)
export class Producto {
  @Column({ type: 'varchar', length: 16, nullable: true })
  empaqueAccesorio?: 'con_caja' | 'sin_caja' | 'sin_indicar' | null;

  @Index('producto_fusion_accesorio_idx')
  @Column({ type: 'int', nullable: true })
  fusionAccesorioId?: number | null;
  @Column({ type: 'int', nullable: true })
  referenciaId?: number | null;

  @ManyToOne(() => AccesorioReferencia, { nullable: true, eager: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'referenciaId' })
  referencia?: AccesorioReferencia | null;
  @PrimaryGeneratedColumn()
  id: number;

  @Column()
  tipo: string; // macbook, ipad, iphone, watch, otro

  @Column()
  estado: string; // nuevo, usado, roto

  // Accesorios marcados (Caja, Cubo, Cable)
  @Column({ type: 'text', array: true, default: '{}' })
  accesorios: string[];

  @OneToOne(() => ProductoAccesoriosStock, (stock) => stock.producto)
  accesoriosStock?: Relation<ProductoAccesoriosStock> | null;

  @Column({ type: 'int', default: 1 })
  stockInicial: number;

  @Column({ type: 'int', default: 1 })
  stockActual: number;

  // Código comercial compartido entre lotes del mismo accesorio. Cada lote
  // conserva su id real para costos, fechas y tracking independientes.
  @Column({ type: 'int', nullable: true })
  codigoInventario?: number | null;

  // Compras directas de accesorios creadas desde Inventario.
  @Column({ type: 'boolean', default: false })
  soloInventario: boolean;

  // Control interno para saber si el HTML/DEC ya marcó factura subida
  @Column({ type: 'boolean', default: false })
  facturaDecSubida: boolean;

  @Column({ type: 'boolean', default: false })
  catalogoEnviado: boolean;

  @Column({ type: 'timestamptz', nullable: true })
  catalogoEnviadoAt?: Date | null;

  // Agrupador de envíos para prorratear costo entre productos vinculados
  @Column({ type: 'varchar', length: 64, nullable: true })
  envioGrupoId?: string | null;

  @Column({ type: 'varchar', length: 80, nullable: true })
  vendedor?: string | null;

  @Column({ type: 'boolean', default: false })
  despachoCasillero: boolean;

  // Delivery pagado para traer la compra (S/, su parte si el viaje trajo varias).
  // Aparte de costoEnvio y costoTotal: no cambia el costo ni la ganancia.
  @Column({ type: 'varchar', length: 20, nullable: true })
  entregaMedio?: 'taxi' | 'metropolitano' | null;

  @Column('decimal', { precision: 12, scale: 2, nullable: true })
  entregaCosto?: number | null;

  // 'venta_rapida' = accesorio sin inventario previo creado al registrar una venta rápida.
  @Column({ type: 'varchar', length: 30, nullable: true })
  origen?: string | null;

  // Cierre sin borrar historial: 'perdido' | 'cancelado' | 'no_comercializable'.
  @Column({ type: 'varchar', length: 30, nullable: true })
  cierreMotivo?: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  archivadoAt?: Date | null;

  @Column({ type: 'text', nullable: true })
  archivoMotivo?: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  despachoCasilleroAt?: Date | null;

  @ManyToOne(() => ProductoDetalle, { cascade: true, eager: true })
  @JoinColumn()
  detalle: ProductoDetalle;

  @ManyToOne(() => ProductoValor, { cascade: true, eager: true })
  @JoinColumn()
  valor: ProductoValor;

  @OneToMany(() => Tracking, (t) => t.producto, {
    cascade: true,
    eager: true,
  })
  tracking: Tracking[];

  @OneToMany(() => Venta, (v) => v.producto)
  ventas: Venta[];
}
