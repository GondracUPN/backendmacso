import { entregaReal, repartirEntrega } from '../common/entrega';
import { EntregaCompraDto, ResumenEntregaDto } from './dto/entrega-compra.dto';
import { lockAccessoryTopology } from '../venta/accessory-locks';
import { fotoColumnas, guardarCambios } from '../common/guardar-cambios';
import { enGrupos } from '../common/en-grupos';
import { eliminarProductoDefinitivo, EliminacionProducto } from './producto-eliminacion';
import { AccesorioReferencia } from '../accesorios/accesorio-referencia.entity';
import { EntityManager } from 'typeorm';
import { appCacheKey, invalidateProductos } from '../common/app-cache';
import { reservaActivaSql, ventaActivaSql } from '../venta/estado-comercial';
import { reembolsoEnSoles, reembolsosParcialesPorProducto } from '../finanzas/reclamo-ajuste-venta';
﻿import { Injectable, NotFoundException, Inject, BadRequestException, ConflictException, Optional } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { InjectRepository } from '@nestjs/typeorm';
import { In, MoreThan, Not, Repository } from 'typeorm';
import type { Cache } from 'cache-manager';
import { Producto } from './producto.entity';
import { ProductoDetalle } from './producto-detalle.entity';
import { ProductoValor } from './producto-valor.entity';
import { CreateProductoDto } from './dto/create-producto.dto';
import { CreateProductoLoteDto } from './dto/create-producto-lote.dto';
import { CotizarEnvioProductoDto, UpdateProductoDto } from './dto/update-producto.dto';
import { Tracking, EstadoTracking } from '../tracking/tracking.entity';
import { Venta } from '../venta/venta.entity';
import { PersonalEshopex } from './personal-eshopex.entity';
import { Inventario } from '../inventario/inventario.entity';
import { AppleCatalogService } from '../apple-catalog/apple-catalog.service';
import * as crypto from 'node:crypto';
import { catalogSyncHeaders } from '../common/catalog-sync-auth';
import { accessoryPackagingFor, ensureNewEquipmentBox, isAccessoryStock, isNewEquipment, normalizeIncludedAccessories } from './accessory-rules';
import { accesorioParaCatalogo, liberarAccesoriosAlRetirarProducto, lotesDeAccesoriosStock } from '../inventario/accesorios-stock';

function normalizeEstado(str?: string | null): string {
  if (!str) return '';
  const s = String(str).trim().toLowerCase();
  if (s.includes('camino')) return 'comprado_en_camino'; // â clave base
  if (s === 'comprado_en_camino') return s; // ya normalizado
  return s;
}

function titleCaseName(value?: string | null): string {
  return String(value || '')
    .trim()
    .replace(/\s+/g, ' ')
    .split(' ')
    .map((part) =>
      part ? part.charAt(0).toUpperCase() + part.slice(1).toLowerCase() : '',
    )
    .join(' ');
}

function normalizeVendedor(value?: string | null): string | null {
  const raw = String(value || '').trim().toLowerCase();
  if (raw === 'gonzalo') return 'Gonzalo';
  if (raw === 'renato') return 'Renato';
  if (raw === 'ambos') return 'ambos';
  const requestMatch = String(value || '').trim().match(/^gonzalo\s*\(([^)]+)\)$/i);
  if (requestMatch?.[1]) {
    const client = titleCaseName(requestMatch[1]);
    return client ? `Gonzalo (${client})` : null;
  }
  return null;
}

function isPedidoVendedor(value?: string | null): boolean {
  return /^gonzalo\s*\([^)]+\)$/i.test(String(value || '').trim());
}

function shouldSyncVentaVendedor(current?: string | null): boolean {
  const raw = String(current || '').trim().toLowerCase();
  return !raw || raw === 'gonzalo' || raw === 'renato' || raw === 'ambos';
}

const TARIFA_CUTOFF_DATE = '2026-05-01';

/** Año de compra ('2026') o null; misma regla que el filtro de año del frontend. */
export function purchaseYearOf(value: unknown): string | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : String(value.getFullYear());
  const match = String(value ?? '').match(/^(\d{4})/);
  return match ? match[1] : null;
}

/** Acepta '2026' o 'sin-fecha'; cualquier otro valor significa todos los años. */
export function normalizeResumenYear(anio?: string | null): string | null {
  const value = String(anio ?? '').trim().toLowerCase();
  return /^\d{4}$/.test(value) || value === 'sin-fecha' ? value : null;
}

@Injectable()
export class ProductoService {
  // Cache corto para listados (mitiga lecturas repetidas en red/DB lenta)

  private readonly LIST_CACHE_TTL_MS = 60_000;

  constructor(
    @InjectRepository(Producto)
    private readonly productoRepo: Repository<Producto>,

    @InjectRepository(ProductoDetalle)
    private readonly detalleRepo: Repository<ProductoDetalle>,

    @InjectRepository(ProductoValor)
    private readonly valorRepo: Repository<ProductoValor>,

    @InjectRepository(Tracking)
    private readonly trackingRepo: Repository<Tracking>,
    @InjectRepository(Venta)
    private readonly ventaRepo: Repository<Venta>,
    @InjectRepository(PersonalEshopex)
    private readonly personalEshopexRepo: Repository<PersonalEshopex>,
    @InjectRepository(Inventario)
    private readonly inventarioRepo: Repository<Inventario>,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
    @Optional() private readonly appleCatalog?: AppleCatalogService,
  ) {}

  private referenceTransaction = false;
  conManager(manager: EntityManager) {
    const scoped = new ProductoService(manager.getRepository(Producto), manager.getRepository(ProductoDetalle), manager.getRepository(ProductoValor),
      manager.getRepository(Tracking), manager.getRepository(Venta), manager.getRepository(PersonalEshopex), manager.getRepository(Inventario), this.cache, this.appleCatalog);
    scoped.referenceTransaction = true;
    return scoped;
  }

  /** Rechaza un detalle incompatible con el catálogo Apple; en edición solo valida lo que cambia. */
  private async assertDetalleCatalogo(tipo: string, detalle: Record<string, any> | null | undefined, previous?: Record<string, any> | null) {
    if (!this.appleCatalog || !detalle) return;
    const { errors } = await this.appleCatalog.validateProductoDetalle(tipo, detalle, previous);
    if (errors.length) throw new BadRequestException(errors.join(' '));
  }

  /**
   * Apple Pencil, Magic Keyboard…: completa los iPad compatibles desde el nombre. Nunca pisa una selección propia:
   * al crear solo si no se envió lista; al renombrar, solo si la lista estaba vacía o era la sugerida para el nombre anterior.
   */
  private async completarCompatibilidad(detalle: Record<string, any>, previo?: Record<string, any> | null) {
    if (!this.appleCatalog) return;
    if (!previo) {
      if (detalle.modelosCompatibles !== undefined) return;
    } else {
      if (detalle.modelo === undefined || detalle.modelo === previo.modelo) return;
      const clave = (lista?: string[] | null) => [...(lista || [])].sort().join('|');
      const anterior = clave(previo.modelosCompatibles);
      if (detalle.modelosCompatibles !== undefined && clave(detalle.modelosCompatibles) !== anterior) return;
      if (anterior && anterior !== clave(await this.appleCatalog.accessorySuggestion(previo.modelo))) return;
    }
    const modelos = await this.appleCatalog.accessorySuggestion(detalle.modelo);
    if (modelos.length || previo?.modelosCompatibles?.length) detalle.modelosCompatibles = modelos;
  }

  private buildListCacheKey(estatus?: string | null): string {
    const normalized = normalizeEstado(estatus);
    return appCacheKey(this.cache, `productos:list:${normalized || 'all'}`);
  }

  private async invalidateListCache(): Promise<void> {
    await invalidateProductos(this.cache);
  }

  /** Crea un nuevo producto + detalle + valor + tracking inicial */
  private loteTransaction = false;
  private loteAccessoryCode: number | null | undefined;

  async create(data: CreateProductoDto): Promise<Producto> {
    const compraLima = data.compraLima === true;
    if (compraLima && (!data.valor || !Number.isFinite(data.valor.valorProducto) || data.valor.valorProducto < 0)) {
      throw new BadRequestException('Ingresa el precio de la compra en soles.');
    }
    if (compraLima && data.vincularCon) throw new BadRequestException('Una compra en Lima no se vincula a envíos.');
    if (data.soloInventario && !isAccessoryStock(data.tipo)) {
      throw new BadRequestException('Solo los accesorios pueden quedar exclusivamente en Inventario.');
    }
    // Una sola transacción: el alta queda completa o no queda, y evita un BEGIN/COMMIT por tabla.
    if (!this.referenceTransaction && !this.loteTransaction && this.productoRepo.manager) {
      const creado = await this.productoRepo.manager.transaction((em) => this.conManager(em).create(data));
      await this.invalidateListCache(); // tras el COMMIT
      return creado;
    }
    if (isAccessoryStock(data.tipo) && this.productoRepo.manager) {
      await lockAccessoryTopology(this.productoRepo.manager);
      await this.productoRepo.manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['accesorios:codigo-inventario']);
    }
    if (data.referenciaId) {
      await lockAccessoryTopology(this.productoRepo.manager);
      await this.productoRepo.manager.query('SELECT id FROM accesorio_referencia WHERE id = $1 FOR UPDATE', [data.referenciaId]);
      if (!isAccessoryStock(data.tipo)) throw new BadRequestException('La referencia solo corresponde a accesorios.');
      const reference = await this.productoRepo.manager.getRepository(AccesorioReferencia).findOneBy({ id: data.referenciaId });
      if (!reference?.activo) throw new BadRequestException('Referencia no encontrada o inactiva.');
    }
    const rawDetalle: any = data.detalle ? { ...(data.detalle as any) } : null;
    if (rawDetalle) {
      rawDetalle.tamano = rawDetalle.tamano ?? rawDetalle.tamanio ?? rawDetalle['tama\u00f1o'] ?? null;
      delete rawDetalle.tamanio;
      delete rawDetalle['tama\u00f1o'];
    }
    await this.assertDetalleCatalogo(data.tipo, rawDetalle);
    if (rawDetalle && isAccessoryStock(data.tipo)) await this.completarCompatibilidad(rawDetalle);

    const accessoryDisplayCode = isAccessoryStock(data.tipo)
      ? (this.loteAccessoryCode !== undefined ? this.loteAccessoryCode : await this.findAccessoryDisplayCode(data))
      : null;

    // 1) Guardar detalle
    let detalle: ProductoDetalle | null = null;
    if (rawDetalle) {
      detalle = this.detalleRepo.create(rawDetalle as any) as unknown as ProductoDetalle;
      detalle = (await this.detalleRepo.save(detalle as any)) as ProductoDetalle;
    }

    // 2) Guardar valor (con cÃ¡lculos)
    let valor: ProductoValor | null = null;
    if (data.valor) {
      const { valorProducto, fechaCompra } = data.valor;
      const valorDec = compraLima ? 0 : data.valor.valorDec;
      const peso = compraLima ? 0 : data.valor.peso;
      const monedaCompra = compraLima || String(data.valor.monedaCompra || 'USD').toUpperCase() === 'PEN' ? 'PEN' : 'USD';
      const purchaseRate = isAccessoryStock(data.tipo) && data.soloInventario && !data.referenciaId
        ? 3.7 : Number(data.valor.tipoCambioCompra ?? 3.7);
      const valorSoles = monedaCompra === 'PEN'
        ? Number(Number(valorProducto).toFixed(2))
        : Number((valorProducto * purchaseRate).toFixed(2));
      const costoEnvioInformado = Number((data.valor as any).costoEnvio);
      const costoEnvio = compraLima ? 0 : Number.isFinite(costoEnvioInformado)
        ? costoEnvioInformado
        : this.getCostoEnvio(peso, valorDec, fechaCompra);
      const costoTotal = Number((valorSoles + costoEnvio).toFixed(2));

      valor = this.valorRepo.create({
        valorProducto,
        valorDec,
        peso,
        fechaCompra,
        valorSoles,
        costoEnvio,
        costoTotal,
        monedaCompra,
        ...(monedaCompra === 'USD' ? { tipoCambioCompra: purchaseRate } : {}),
      });
      valor = await this.valorRepo.save(valor);
    }

    // 3) Vinculación opcional para prorratear envío
    let envioGrupoId: string | null = null;
    if ((data as any).vincularCon) {
      envioGrupoId = await this.ensureEnvioGrupo((data as any).vincularCon, undefined, null);
    }

    // 4) Crear y guardar producto
    const accessoryStock = isAccessoryStock(data.tipo);
    const cantidad = accessoryStock ? Number(data.cantidad || 1) : 1;
    const accesorios = normalizeIncludedAccessories(
      data.tipo,
      data.accesorios,
      (data.detalle as any)?.modelo,
      data.estado,
    );

    const producto = this.productoRepo.create({
      tipo: data.tipo,
      estado: data.estado,
      vendedor: normalizeVendedor((data as any).vendedor),
      accesorios,
      stockInicial: cantidad,
      stockActual: cantidad,
      codigoInventario: accessoryDisplayCode,
      referenciaId: data.referenciaId ?? null,
      empaqueAccesorio: accessoryStock ? accessoryPackagingFor(data.estado, data.detalle, data.empaqueAccesorio) : null,
      soloInventario: !!data.soloInventario,
      ...(compraLima ? { origen: 'compra_lima' } : {}),
      envioGrupoId: envioGrupoId || null,
      detalle: detalle || undefined,
      valor: valor || undefined,
      facturaDecSubida: !!data.facturaDecSubida,
    });
    const savedProducto = await this.productoRepo.save(producto);
    if (accessoryStock && !savedProducto.codigoInventario) {
      savedProducto.codigoInventario = savedProducto.id;
      await this.productoRepo.update(savedProducto.id, { codigoInventario: savedProducto.id });
    }

    // 5) Prorratear envío si corresponde
    if (envioGrupoId && valor) {
      await this.recalcEnvioGrupo(envioGrupoId);
    } else if (valor) {
      valor.costoEnvioProrrateado = valor.costoEnvio;
      valor.costoTotalProrrateado = valor.costoTotal;
      await this.valorRepo.update(valor.id, {
        costoEnvioProrrateado: valor.costoEnvio,
        costoTotalProrrateado: valor.costoTotal,
      });
    }

    // Los accesorios entran a Inventario de inmediato. Las compras simples
    // creadas alli no necesitan el tracking inicial de Productos.
    if (accessoryStock) {
      await this.inventarioRepo.save(this.inventarioRepo.create({
        productoId: savedProducto.id,
        enAlmacen: true,
        accesorios: [],
      }));
    }
    if (!data.soloInventario) {
      await this.trackingRepo.save(
        this.trackingRepo.create(compraLima
          ? { productoId: savedProducto.id, estado: 'recogido', fechaRecogido: data.valor!.fechaCompra }
          : { productoId: savedProducto.id, estado: 'comprado_sin_tracking' }),
      );
    }
    if (envioGrupoId) {
      await this.syncTrackingEnGrupo(envioGrupoId);
    }

    // 5) Retornar producto con todas las relaciones (incluye tracking)
    const finalProd = await this.cargarCompleto(savedProducto.id);
    if (!finalProd) throw new NotFoundException(`Producto con id ${savedProducto.id} no encontrado`);
    await this.invalidateListCache();
    return this.applyProrrateadoView(finalProd);
  }

  private async findAccessoryDisplayCode(
    data: CreateProductoDto,
  ): Promise<number | null> {
    if (data.referenciaId) {
      const previous = await this.productoRepo.findOne({ where: { referenciaId: data.referenciaId }, order: { id: 'ASC' }, loadEagerRelations: false });
      return previous ? Number(previous.codigoInventario || previous.id) : null;
    }
    // Cada alta independiente tiene su propio stock aunque repita el título.
    // Solo createLote y una referencia explícita pueden compartir código.
    const codes = await this.productoRepo.find({
      where: { tipo: data.tipo }, select: { id: true, codigoInventario: true }, loadEagerRelations: false,
    });
    const usedCodes = new Set(codes.map((p) => Number(p.codigoInventario || p.id)).filter((n) => Number.isInteger(n) && n > 0));
    let nextCode = 1;
    while (usedCodes.has(nextCode)) nextCode += 1;
    return nextCode;
  }

  async createLote(data: CreateProductoLoteDto): Promise<Producto[]> {
    if (data.producto.compraLima && (data.casillero || data.vincularTodos)) {
      throw new BadRequestException('Las compras en Lima no usan casillero ni envío compartido.');
    }
    if (!this.loteTransaction && this.productoRepo.manager) {
      return this.productoRepo.manager.transaction(async (manager) => {
        const scoped = new ProductoService(manager.getRepository(Producto), manager.getRepository(ProductoDetalle),
          manager.getRepository(ProductoValor), manager.getRepository(Tracking), manager.getRepository(Venta),
          manager.getRepository(PersonalEshopex), manager.getRepository(Inventario), this.cache, this.appleCatalog);
        scoped.loteTransaction = true;
        return scoped.createLote(data);
      });
    }
    const totalDistribuido = data.distribucion.reduce(
      (sum, item) => sum + Number(item.cantidad || 0),
      0,
    );
    if (totalDistribuido !== data.cantidad) {
      throw new BadRequestException(
        `La distribución debe sumar ${data.cantidad} productos`,
      );
    }

    if (isAccessoryStock(data.producto.tipo)) {
      if (this.productoRepo.manager) {
        await lockAccessoryTopology(this.productoRepo.manager);
        await this.productoRepo.manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['accesorios:codigo-inventario']);
      }
      this.loteAccessoryCode = await this.findAccessoryDisplayCode(data.producto);
    }
    const repartirImporte = (total: number, cantidad: number): number[] => {
      const totalCentavos = Math.round(Number(total || 0) * 100);
      const baseCentavos = Math.floor(totalCentavos / cantidad);
      const sobrante = totalCentavos - baseCentavos * cantidad;
      return Array.from(
        { length: cantidad },
        (_, index) => (baseCentavos + (index < sobrante ? 1 : 0)) / 100,
      );
    };
    const valoresProducto = data.producto.valor
      ? repartirImporte(data.producto.valor.valorProducto, data.cantidad)
      : [];
    const productos: Producto[] = [];
    let unidadIndex = 0;
    for (const item of data.distribucion) {
      for (let index = 0; index < item.cantidad; index += 1) {
        const producto = await this.create({
          ...data.producto,
          vendedor: item.vendedor || undefined,
          detalle: data.producto.detalle
            ? { ...data.producto.detalle }
            : undefined,
          valor: data.producto.valor
            ? {
                ...data.producto.valor,
                valorProducto: valoresProducto[unidadIndex],
              }
            : undefined,
          accesorios: Array.isArray(data.producto.accesorios)
            ? [...data.producto.accesorios]
            : undefined,
        });

        if (data.casillero) {
          await this.trackingRepo.update(
            { productoId: producto.id },
            { casillero: data.casillero },
          );
          if (Array.isArray(producto.tracking) && producto.tracking[0]) {
            producto.tracking[0].casillero = data.casillero;
          }
        }
        productos.push(producto);
        unidadIndex += 1;
      }
    }

    if (data.vincularTodos && productos.length > 1) {
      // Si el lote se vinculó a un producto existente, conserva ese grupo.
      // Solo crea uno nuevo cuando el lote todavía no pertenece a ninguno.
      const envioGrupoId = productos.find((producto) => producto.envioGrupoId)?.envioGrupoId
        || `grp-${crypto.randomUUID()}`;
      productos.forEach((producto) => {
        producto.envioGrupoId = envioGrupoId;
      });
      await this.productoRepo.save(productos);
      await this.recalcEnvioGrupo(envioGrupoId);
      await this.syncTrackingEnGrupo(envioGrupoId);

      const productosVinculados = await this.productoRepo.find({
        where: { envioGrupoId },
        relations: ['detalle', 'valor', 'tracking'],
        order: { id: 'ASC' },
      });
      await this.invalidateListCache();
      return productosVinculados.map((producto) =>
        this.applyProrrateadoView(producto),
      );
    }

    await this.invalidateListCache();
    return productos;
  }

  /** Devuelve todos los productos (opcionalmente filtrados por estatus) con sus relaciones */
  async findAll(estatus?: string): Promise<Producto[]> {
    const cacheKey = this.buildListCacheKey(estatus);
    const cached = await this.cache.get<Producto[]>(cacheKey);
    if (cached !== undefined && cached !== null) return cached;
    // Usar QueryBuilder con columnas explícitas para evitar problemas con nombres acentuados
    const qb = this.productoRepo
      .createQueryBuilder('p')
      .leftJoinAndSelect('p.detalle', 'd')
      .leftJoinAndSelect('p.valor', 'v')
      .leftJoinAndSelect('p.tracking', 't')
      .leftJoinAndSelect('p.accesoriosStock', 'accesoriosStock')
      .where('p.soloInventario = false')
      .andWhere('p."archivadoAt" IS NULL')
      .orderBy('p.id', 'DESC');

    let items: Producto[] = [];
    try {
      items = await qb.getMany();
    } catch (e: any) {
      console.error('[ProductoService.findAll] DB error:', e && e.stack ? e.stack : e);
      throw e;
    }

    const reembolsos = await reembolsosParcialesPorProducto(this.productoRepo.manager, items.map((p) => p.id));
    // Normalizar detalle y accesorios antes de retornar
    items = items.map((p) => {
      const prod = { ...p, reembolsoParcial: reembolsos.get(p.id) ?? null } as any;
      const det: any = prod.detalle || {};
      // Asegura clave ASCII 'tamano' (no mueve el valor en DB, solo en la respuesta)
      const tam = det.tamano ?? det.tamanio ?? det['tamaño'];
      if (tam !== undefined) {
        det.tamano = tam;
        delete det.tamanio;
        delete det['tamaño'];
      }
      prod.detalle = det;
      // Asegura accesorios como arreglo (no los borra)
      if (!Array.isArray(prod.accesorios)) prod.accesorios = [];
      return this.applyProrrateadoView(prod as Producto);
    });

    if (!estatus) {
      await this.cache.set(cacheKey, items, this.LIST_CACHE_TTL_MS);
      return items;
    }

    const target = normalizeEstado(estatus);

    // Filtro en memoria por producto.estado o ÃLTIMO tracking.estado
    const result = items.filter((p) => {
      const eProd = normalizeEstado((p as any).estado || (p as any).status);
      if (eProd === target) return true;

      const trk = Array.isArray((p as any).tracking)
        ? [...(p as any).tracking]
        : [];
      if (!trk.length) return false;

      trk.sort((a, b) => {
        if (a.createdAt && b.createdAt) {
          return (
            new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
          );
        }
        return (b.id || 0) - (a.id || 0);
      });

      const last = trk[0];
      return normalizeEstado(last?.estado) === target;
    });

    await this.cache.set(cacheKey, result, this.LIST_CACHE_TTL_MS);
    return result;
  }

  private applyProrrateadoView(p: Producto): Producto {
    if (Array.isArray(p?.tracking)) {
      p.tracking = this.sortTrackingDesc(p.tracking);
    }
    (p as any).despacho = Boolean((p as any).despachoCasillero);
    if (p?.valor && p.valor.costoEnvioProrrateado != null) {
      const v: any = { ...p.valor };
      const envio = Number(p.valor.costoEnvioProrrateado);
      const baseSoles = Number(v.valorSoles ?? v.valorProducto * 3.7 ?? 0);
      v.costoEnvio = envio;
      v.costoTotal = Number((baseSoles + envio).toFixed(2));
      p.valor = v;
    }
    return p;
  }

  /** Delivery de traer compras: un viaje con varios productos se reparte entre ellos. */
  async registrarEntrega({ productoIds, ...viaje }: EntregaCompraDto) {
    const { entregaMedio, entregaCosto } = entregaReal(viaje);
    const existentes = await this.productoRepo.find({ where: { id: In(productoIds) }, select: { id: true }, loadEagerRelations: false });
    if (existentes.length !== productoIds.length) throw new NotFoundException('Alguno de los productos ya no existe.');
    const partes = entregaCosto == null ? null : repartirEntrega(entregaCosto, productoIds.length);
    const productos = productoIds.map((id, i) => ({ id, entregaMedio, entregaCosto: partes ? partes[i] : null }));
    // Copias: TypeORM rellena con null, solo en memoria, los campos que no viajan.
    await this.productoRepo.save(productos.map((p) => ({ ...p })));
    await this.invalidateListCache();
    return productos;
  }

  /** Total gastado en traer compras; cuenta por fecha de recojo o, si no tiene, de compra. */
  async resumenEntregas({ from, to }: ResumenEntregaDto) {
    const fecha = `COALESCE((SELECT MAX(t."fechaRecogido") FROM tracking t WHERE t."productoId" = p.id), v."fechaCompra"::date)`;
    const qb = this.productoRepo.createQueryBuilder('p').leftJoin('p.valor', 'v')
      .select('COALESCE(SUM(p."entregaCosto"), 0)', 'total').where('p."entregaCosto" IS NOT NULL');
    if (from) qb.andWhere(`${fecha} >= :from`, { from });
    if (to) qb.andWhere(`${fecha} <= :to`, { to });
    return { total: Number((await qb.getRawOne())?.total ?? 0) };
  }

  async marcarDespachoCasillero(id: number): Promise<Producto> {
    const producto = await this.productoRepo.findOne({
      where: { id },
      relations: ['detalle', 'valor', 'tracking'],
    });
    if (!producto) {
      throw new NotFoundException(`Producto con id ${id} no encontrado`);
    }
    if (producto.origen === 'compra_lima') throw new BadRequestException('Una compra en Lima no usa casillero.');
    producto.despachoCasillero = true;
    producto.despachoCasilleroAt = new Date();
    await this.productoRepo.save(producto);
    await this.invalidateListCache();
    return this.applyProrrateadoView(producto);
  }

  async anularDespachoCasillero(id: number): Promise<Producto> {
    const producto = await this.productoRepo.findOne({
      where: { id },
      relations: ['detalle', 'valor', 'tracking'],
    });
    if (!producto) {
      throw new NotFoundException(`Producto con id ${id} no encontrado`);
    }
    producto.despachoCasillero = false;
    producto.despachoCasilleroAt = null;
    await this.productoRepo.save(producto);
    await this.invalidateListCache();
    return this.applyProrrateadoView(producto);
  }

  async findPersonalEshopex(): Promise<PersonalEshopex[]> {
    const items = await this.personalEshopexRepo
      .createQueryBuilder('personal')
      .addSelect('personal.valorDec')
      .orderBy('personal.id', 'DESC')
      .getMany();
    const staleCosts = items.filter((item) => {
      const peso = Number(item.peso);
      if (!(peso > 0)) return false;
      const stored = Number(item.costoEnvio || 0);
      const transportOnly = this.getTransporteConDescuento(peso);
      return stored <= transportOnly + 0.01;
    });
    if (staleCosts.length) {
      for (const item of staleCosts) {
        item.costoEnvio = this.getCostoEnvio(Number(item.peso), Number(item.valorDec || 0));
      }
      await this.personalEshopexRepo.save(staleCosts);
    }
    for (const item of items) delete (item as any).valorDec;
    return items;
  }

  async upsertPersonalEshopex(data: Partial<PersonalEshopex>): Promise<PersonalEshopex> {
    const trackingEshop = String((data as any)?.trackingEshop || (data as any)?.guia || '').trim();
    if (!trackingEshop) throw new BadRequestException('Tracking Eshopex requerido');
    const existing = await this.personalEshopexRepo.findOne({ where: { trackingEshop } });
    const patch: Partial<PersonalEshopex> = {
      trackingEshop,
      descripcion: String(data.descripcion || 'Personal').trim() || 'Personal',
      peso: data.peso == null ? null : Number(data.peso),
      // Usa la misma fórmula completa de Producto. El DEC solo participa en
      // este cálculo y nunca se asigna a la entidad Personal.
      costoEnvio: this.getCostoEnvio(Number(data.peso || 0), Number(data.valorDec || 0)),
      estatusEsho: data.estatusEsho ? String(data.estatusEsho).trim() : null,
      fechaRecepcion: data.fechaRecepcion || null,
      fechaRecepcionRaw: data.fechaRecepcionRaw || null,
      casillero: data.casillero ? String(data.casillero).trim() : null,
      account: data.account ? String(data.account).trim() : null,
    };
    if (existing) {
      Object.assign(existing, patch);
      return this.personalEshopexRepo.save(existing);
    }
    return this.personalEshopexRepo.save(
      this.personalEshopexRepo.create({
        ...patch,
        despacho: Boolean((data as any).despacho),
        despachoAt: (data as any).despacho ? new Date() : null,
        recogido: Boolean((data as any).recogido),
        fechaRecogido: (data as any).fechaRecogido || null,
      }),
    );
  }

  async updatePersonalEshopex(id: number, patch: Partial<PersonalEshopex>): Promise<PersonalEshopex> {
    const item = await this.personalEshopexRepo.findOne({ where: { id } });
    if (!item) throw new NotFoundException(`Personal Eshopex ${id} no encontrado`);
    if ((patch as any).despacho === true && (patch as any).recogido !== true && !item.despacho) {
      item.despachoAt = new Date();
    }
    Object.assign(item, patch);
    if (patch.peso !== undefined) {
      item.peso = patch.peso == null ? null : Number(patch.peso);
      item.costoEnvio = this.getCostoEnvio(Number(item.peso || 0), 0);
    }
    if ((patch as any).recogido === true) {
      item.despacho = false;
      item.despachoAt = null;
    }
    return this.personalEshopexRepo.save(item);
  }

  async removePersonalEshopex(id: number): Promise<void> {
    const res = await this.personalEshopexRepo.delete(id);
    if (!res.affected) throw new NotFoundException(`Personal Eshopex ${id} no encontrado`);
  }

  private sortTrackingDesc(trackings: Tracking[]): Tracking[] {
    return [...trackings].sort((a, b) => {
      if (a?.createdAt && b?.createdAt) {
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      }
      return (b?.id || 0) - (a?.id || 0);
    });
  }

  /** Una sola consulta: `findOne` con relaciones hace dos (primero el id y luego las filas). */
  private async cargarCompleto(id: number): Promise<Producto | null> {
    const [producto] = await this.productoRepo.find({ where: { id }, relations: ['detalle', 'valor', 'tracking'] });
    return producto ?? null;
  }

  /** Actualiza tipo, estado, accesorios, detalle y/o valor */
  async update(id: number, dto: UpdateProductoDto): Promise<Producto> {
    // 1) Cargar producto con relaciones
    const producto = await this.cargarCompleto(id);
    if (!producto) {
      throw new NotFoundException(`Producto con id ${id} no encontrado`);
    }
    // Se acumulan los cambios y se escribe una vez por tabla: cada consulta es un viaje a la base remota.
    const fotoProducto = fotoColumnas(this.productoRepo, producto);
    const fotoDetalle = fotoColumnas(this.detalleRepo, producto.detalle);
    const fotoValor = fotoColumnas(this.valorRepo, producto.valor);
    const guardarValor = () => guardarCambios(this.valorRepo, producto.valor, fotoValor);
    const compraLima = producto.origen === 'compra_lima';
    if (compraLima) {
      const valor = dto.valor;
      if (dto.vincularCon || dto.recalcularEnvio || (valor?.monedaCompra && valor.monedaCompra !== 'PEN') ||
        [valor?.peso, valor?.valorDec, valor?.costoEnvio, valor?.costoEnvioProrrateado].some((value) => value != null && value !== 0)) {
        throw new BadRequestException('Una compra en Lima solo tiene costo de producto en soles.');
      }
      if (valor?.valorProducto != null && valor.valorProducto < 0) throw new BadRequestException('Ingresa un precio válido en soles.');
    }
    const cambiaTipoStock = dto.tipo !== undefined && isAccessoryStock(dto.tipo) !== isAccessoryStock(producto.tipo);
    const tocaAccesorios = isAccessoryStock(producto.tipo) || cambiaTipoStock;
    const grupoParaActualizar = dto.valor ? producto.envioGrupoId : null;
    if (!this.referenceTransaction && this.productoRepo.manager && (tocaAccesorios || grupoParaActualizar)) {
      const updated = await this.productoRepo.manager.transaction(async (manager) => {
        if (tocaAccesorios) await lockAccessoryTopology(manager, true);
        if (grupoParaActualizar) {
          await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`producto-envio:${grupoParaActualizar}`]);
        }
        await manager.query('SELECT id FROM producto WHERE id = $1 FOR UPDATE', [id]);
        return this.conManager(manager).update(id, dto);
      });
      await this.invalidateListCache(); // tras el COMMIT: antes otra lectura podía guardar datos viejos
      return updated;
    }
    if (cambiaTipoStock) await liberarAccesoriosAlRetirarProducto(this.productoRepo.manager, producto);
    if (dto.empaqueAccesorio != null && !isAccessoryStock(dto.tipo ?? producto.tipo)) {
      throw new BadRequestException('El empaque corresponde a accesorios.');
    }
    if (producto.fusionAccesorioId && (
      cambiaTipoStock ||
      (dto.empaqueAccesorio != null && dto.empaqueAccesorio !== producto.empaqueAccesorio) ||
      (dto.estado !== undefined && dto.estado !== producto.estado) ||
      (dto.vendedor !== undefined && normalizeVendedor(dto.vendedor) !== normalizeVendedor(producto.vendedor)) ||
      (dto.detalle?.modelo !== undefined && dto.detalle.modelo !== producto.detalle?.modelo) ||
      (dto.detalle?.descripcionOtro !== undefined && dto.detalle.descripcionOtro !== producto.detalle?.descripcionOtro)
    )) throw new ConflictException('La identidad del accesorio debe coincidir en todos los lotes fusionados.');
    if (dto.detalle || (dto.tipo !== undefined && dto.tipo !== producto.tipo)) {
      const tipoCambia = dto.tipo !== undefined && dto.tipo !== producto.tipo;
      await this.assertDetalleCatalogo(
        dto.tipo ?? producto.tipo,
        (dto.detalle as any) || (producto.detalle as any) || {},
        tipoCambia ? null : (producto.detalle as any) || {},
      );
    }

    const pesoCambia = dto.valor?.peso !== undefined && Number(dto.valor.peso) !== Number(producto.valor?.peso || 0);
    const sincronizarPeso = pesoCambia || (dto.recalcularEnvio === true && dto.valor?.peso !== undefined);
    const decCambia = dto.valor?.valorDec !== undefined && Number(dto.valor.valorDec) !== Number(producto.valor?.valorDec || 0);
    const fechaCambia = dto.valor?.fechaCompra !== undefined
      && this.getFechaCompraIso(dto.valor.fechaCompra) !== this.getFechaCompraIso(producto.valor?.fechaCompra);
    const precioCambia = dto.valor?.valorProducto !== undefined && Number(dto.valor.valorProducto) !== Number(producto.valor?.valorProducto || 0);
    const recalcularDesdeTarifa = sincronizarPeso || decCambia || fechaCambia;
    let envioGrupoId: string | null = producto.envioGrupoId ?? null;
    const oldEnvioGrupo = producto.envioGrupoId || null;
    if ((dto as any).vincularCon) {
      const cas = this.getCasillero(producto);
      envioGrupoId = await this.ensureEnvioGrupo((dto as any).vincularCon, cas, oldEnvioGrupo);
      producto.envioGrupoId = envioGrupoId;
    }
    if ((dto as any).desvincularEnvio) {
      producto.envioGrupoId = null;
      envioGrupoId = null;
    }
    const justLinkedToGroup = !!envioGrupoId && envioGrupoId !== oldEnvioGrupo;
    const manualCostoEnvio = dto.valor?.costoEnvio !== undefined
      ? Number(dto.valor.costoEnvio)
      : undefined;
    const manualCostoEnvioProrrateado = dto.valor?.costoEnvioProrrateado !== undefined
      ? Number(dto.valor.costoEnvioProrrateado)
      : undefined;
    if (envioGrupoId && sincronizarPeso && Number(dto.valor?.peso) <= 0) {
      throw new BadRequestException('Peso inválido para sincronizar en grupo');
    }

    // 2) Actualizar campos principales si vienen
    if (dto.tipo !== undefined) producto.tipo = dto.tipo;
    if (cambiaTipoStock) producto.empaqueAccesorio = isAccessoryStock(producto.tipo) ? 'sin_indicar' : null;
    if (dto.empaqueAccesorio != null) producto.empaqueAccesorio = dto.empaqueAccesorio;
    if (dto.estado !== undefined) producto.estado = dto.estado;
    let vendedorActualizado: string | null | undefined;
    if ((dto as any).vendedor !== undefined) {
      vendedorActualizado = normalizeVendedor((dto as any).vendedor);
      producto.vendedor = vendedorActualizado;
    }
    if (dto.facturaDecSubida !== undefined) {
      producto.facturaDecSubida = !!dto.facturaDecSubida;
    }

    if (
      vendedorActualizado &&
      isPedidoVendedor(vendedorActualizado)
    ) {
      const ventas = await this.ventaRepo.find({
        where: { productoId: producto.id },
      });
      const ventasToSync = ventas.filter((venta) =>
        shouldSyncVentaVendedor((venta as any).vendedor),
      );
      if (ventasToSync.length) {
        await this.ventaRepo.save(
          ventasToSync.map((venta) => ({
            ...venta,
            vendedor: vendedorActualizado,
          })),
        );
      }
    }

    // Accesorios incluidos seleccionados; las variantes son excluyentes.
    if ((dto as any).accesorios !== undefined) {
      producto.accesorios = normalizeIncludedAccessories(
        producto.tipo,
        (dto as any).accesorios,
        (dto.detalle as any)?.modelo ?? (producto.detalle as any)?.modelo,
        producto.estado,
      );
    } else if (!isAccessoryStock(producto.tipo) && isNewEquipment(producto.estado)) {
      const conCaja = ensureNewEquipmentBox(producto.tipo, producto.estado, producto.accesorios || []);
      if (conCaja.join('|') !== (producto.accesorios || []).join('|')) {
        producto.accesorios = conCaja;
      }
    }

    if ((dto as any).cantidad !== undefined && isAccessoryStock(producto.tipo)) {
      const nextInitial = Number((dto as any).cantidad);
      const sold = Math.max(0, Number(producto.stockInicial || 0) - Number(producto.stockActual || 0));
      if (nextInitial < sold) throw new BadRequestException(`La cantidad no puede ser menor que las ${sold} unidades vendidas o reservadas.`);
      producto.stockInicial = nextInitial;
      producto.stockActual = nextInitial - sold;
    }

    // 3) Actualizar detalle
    if (dto.detalle && producto.detalle) {
      const d: any = { ...dto.detalle };
      // Normalizar variantes de tamaño hacia 'tamano' (ASCII)
      const nuevoTam = d.tamano ?? d.tamanio ?? d['tama\u00f1o'];
      if (nuevoTam !== undefined) {
        d.tamano = nuevoTam;
        delete d.tamanio;
        delete d['tama\u00f1o'];
      }
      if (isAccessoryStock(producto.tipo)) await this.completarCompatibilidad(d, producto.detalle);
      Object.assign(producto.detalle, d);
      await guardarCambios(this.detalleRepo, producto.detalle, fotoDetalle);
    }

    // Accesorio nuevo (no mica) siempre con caja; los lotes fusionados conservan su identidad.
    // Los lotes legados de catálogo (referencia sin empaque) mantienen su SKU agrupado.
    const legadoCatalogo = producto.referenciaId && producto.empaqueAccesorio == null;
    if (isAccessoryStock(producto.tipo) && !producto.fusionAccesorioId && !legadoCatalogo) {
      const empaque = accessoryPackagingFor(producto.estado, producto.detalle, producto.empaqueAccesorio);
      if (empaque !== producto.empaqueAccesorio && isNewEquipment(producto.estado)) {
        producto.empaqueAccesorio = empaque;
      }
    }
    // Antes de los recálculos de grupo, que releen productos y valores de la base.
    await guardarCambios(this.productoRepo, producto, fotoProducto);

    // 4) Actualizar valor + recÃ¡lculos
    if (dto.valor && producto.valor) {
      const v = producto.valor;
      const previousRate = Number(v.valorProducto) > 0 && Number.isFinite(Number(v.valorSoles)) && v.valorSoles != null ? Number(v.valorSoles) / Number(v.valorProducto) : 3.7;
      const { tipoCambioCompra, ...storedValue } = dto.valor as any;
      Object.assign(v, storedValue);

      v.monedaCompra = String((v as any).monedaCompra || 'USD').toUpperCase() === 'PEN' ? 'PEN' : 'USD';
      const purchaseRate = isAccessoryStock(producto.tipo) && producto.soloInventario && !producto.referenciaId
        ? 3.7 : Number(tipoCambioCompra ?? previousRate);
      v.valorSoles = v.monedaCompra === 'PEN'
        ? Number(Number(v.valorProducto).toFixed(2))
        : Number((v.valorProducto * purchaseRate).toFixed(2));
      v.costoEnvio = compraLima ? 0 : manualCostoEnvio ?? (recalcularDesdeTarifa || v.costoEnvio == null
        ? this.getCostoEnvio(v.peso, v.valorDec, v.fechaCompra)
        : Number(v.costoEnvio));
      v.costoTotal = Number((v.valorSoles + v.costoEnvio).toFixed(2));

      // Sin grupo de envío se guarda una sola vez, abajo, junto con el costo prorrateado.
      if (envioGrupoId || oldEnvioGrupo) await guardarValor();
    }

    // Si está en grupo y se modificó peso o valorDec, sincroniza a todos
    if (envioGrupoId && dto.valor && (sincronizarPeso || decCambia)) {
      const peers = await this.productoRepo.find({
        where: { envioGrupoId },
        relations: ['valor'],
      });
      for (const peer of peers) {
        if (!peer.valor) continue;
        if (sincronizarPeso) peer.valor.peso = Number(dto.valor.peso);
        if (decCambia) peer.valor.valorDec = Number(dto.valor.valorDec);
        peer.valor.costoEnvio = (peer.id === id ? manualCostoEnvio : undefined) ?? this.getCostoEnvio(
          Number(peer.valor.peso),
          Number(peer.valor.valorDec),
          peer.valor.fechaCompra,
        );
        const baseSoles = Number(peer.valor.valorSoles ?? peer.valor.valorProducto * 3.7 ?? 0);
        peer.valor.costoTotal = Number((baseSoles + (peer.valor.costoEnvio || 0)).toFixed(2));
        await this.valorRepo.save(peer.valor);
      }
    }

    // Metadata-only accessory edits must not recalculate saved lot costs.
    if (!isAccessoryStock(producto.tipo) || dto.valor || justLinkedToGroup || (dto as any).desvincularEnvio) {
      if (producto.envioGrupoId && recalcularDesdeTarifa) {
        await this.recalcEnvioGrupo(producto.envioGrupoId, undefined, undefined, true);
      }
      if (producto.envioGrupoId && manualCostoEnvioProrrateado !== undefined && producto.valor) {
        producto.valor.costoEnvioProrrateado = manualCostoEnvioProrrateado;
        producto.valor.costoTotalProrrateado = Number(
          (Number(producto.valor.valorSoles || 0) + manualCostoEnvioProrrateado).toFixed(2),
        );
        // El recálculo de grupo pudo escribir otro reparto en la base: se fija siempre el manual.
        await this.valorRepo.update(producto.valor.id, {
          costoEnvioProrrateado: producto.valor.costoEnvioProrrateado,
          costoTotalProrrateado: producto.valor.costoTotalProrrateado,
        });
      } else if (producto.envioGrupoId && manualCostoEnvio === undefined && !recalcularDesdeTarifa && (precioCambia || justLinkedToGroup)) {
        await this.recalcEnvioGrupo(producto.envioGrupoId);
      } else if (producto.envioGrupoId) {
        // Sin cambios que afecten el reparto, conserva el costo prorrateado guardado.
      } else if (oldEnvioGrupo) {
        await this.recalcEnvioGrupo(oldEnvioGrupo);
        if (producto.valor) {
          producto.valor.costoEnvioProrrateado = producto.valor.costoEnvio;
          producto.valor.costoTotalProrrateado = producto.valor.costoTotal;
          await guardarValor();
        }
      } else if (producto.valor) {
        producto.valor.costoEnvioProrrateado = manualCostoEnvioProrrateado ?? producto.valor.costoEnvio;
        producto.valor.costoTotalProrrateado = Number(
          (Number(producto.valor.valorSoles || 0) + Number(producto.valor.costoEnvioProrrateado || 0)).toFixed(2),
        );
        await guardarValor();
      }
    }
    if (justLinkedToGroup && producto.envioGrupoId) {
      await this.syncTrackingEnGrupo(producto.envioGrupoId);
    }

    // 5) Retornar entidad completa actualizada (incluye tracking)
    const leer = [
      () => this.cargarCompleto(id),
      () => reembolsosParcialesPorProducto(this.productoRepo.manager, [id]),
    ] as const;
    // Dentro de una transacción hay una sola conexión: en serie.
    const [updated, reembolsos] = await enGrupos(leer, this.referenceTransaction ? 1 : 2);
    if (!updated) throw new NotFoundException(`Producto con id ${id} no encontrado`);
    (updated as any).reembolsoParcial = reembolsos.get(id) ?? null;
    await this.invalidateListCache();
    return this.applyProrrateadoView(updated);
  }

  async cotizarEnvio(id: number, dto: CotizarEnvioProductoDto) {
    const producto = await this.productoRepo.findOne({ where: { id }, relations: ['valor'] });
    if (!producto?.valor) throw new NotFoundException(`Producto con id ${id} no encontrado`);
    if (producto.origen === 'compra_lima') return { costoEnvio: 0, costoEnvioProrrateado: 0 };
    const costoEnvio = this.getCostoEnvio(dto.peso, dto.valorDec, dto.fechaCompra);
    if (!producto.envioGrupoId) return { costoEnvio, costoEnvioProrrateado: costoEnvio };

    const siblings = await this.productoRepo.find({ where: { envioGrupoId: producto.envioGrupoId }, relations: ['valor'], order: { id: 'ASC' } });
    const pesoCambia = Number(producto.valor.peso) !== dto.peso;
    const decCambia = Number(producto.valor.valorDec) !== dto.valorDec;
    const group = siblings.filter((item) => item.valor).map((item) => {
      const valor = { ...item.valor };
      if (item.id === id) Object.assign(valor, dto);
      if (pesoCambia) valor.peso = dto.peso;
      if (decCambia) valor.valorDec = dto.valorDec;
      return { ...item, valor };
    });
    const position = group.findIndex((item) => item.id === id);
    if (position < 0 || group.length === 1) return { costoEnvio, costoEnvioProrrateado: costoEnvio };
    const shares = this.repartirCostoEnvio(group, this.getCostoEnvioGrupo(group));
    return { costoEnvio, costoEnvioProrrateado: shares[position] };
  }

  /**
   * Elimina definitivamente un producto junto con sus ventas, reservas, cobros, ingresos en
   * Gastos y reembolsos exclusivos, en una sola transacción (ver producto-eliminacion.ts).
   */
  async remove(id: number): Promise<EliminacionProducto> {
    const resumen = await this.productoRepo.manager.transaction(async (manager) => {
      // Borrar un lote cambia la topología de accesorios: requiere el bloqueo exclusivo.
      await lockAccessoryTopology(manager, true);
      await manager.query('SELECT id FROM producto WHERE id = $1 FOR UPDATE', [id]);
      const producto = await manager.getRepository(Producto).findOne({ where: { id }, relations: ['detalle', 'valor'] });
      if (!producto) throw new NotFoundException(`Producto con id ${id} no encontrado`);
      const eliminado = await eliminarProductoDefinitivo(manager, producto);
      if (producto.envioGrupoId) await this.recalcEnvioGrupo(producto.envioGrupoId, undefined, manager);
      return eliminado;
    });
    await this.invalidateListCache();
    return resumen;
  }

  async archivar(id: number, motivo: string) {
    if (!motivo || motivo.trim().length < 3) throw new BadRequestException('Indica el motivo del archivo.');
    const saved = await this.productoRepo.manager.transaction(async (manager) => {
      await lockAccessoryTopology(manager, true);
      const repo = manager.getRepository(Producto);
      const producto = await repo.findOneBy({ id });
      if (!producto) throw new NotFoundException('Producto no encontrado.');
      await liberarAccesoriosAlRetirarProducto(manager, producto);
      producto.archivadoAt = new Date(); producto.archivoMotivo = motivo.trim();
      return repo.save(producto);
    });
    await this.invalidateListCache();
    return saved;
  }

  async recalcularEnviosNuevaTarifa(cutoffDate = TARIFA_CUTOFF_DATE) {
    const productos = await this.productoRepo.find({
      relations: ['valor'],
    });
    const afectados = productos.filter((producto) => {
      if (producto.origen === 'compra_lima') return false;
      const fecha = this.getFechaCompraIso(producto.valor?.fechaCompra);
      return !!fecha && fecha > cutoffDate;
    });
    const grupos = new Set<string>();
    let individuales = 0;

    for (const producto of afectados) {
      if (!producto.valor) continue;
      if (producto.envioGrupoId) {
        grupos.add(producto.envioGrupoId);
        continue;
      }
      const v = producto.valor;
      v.valorSoles = Number((Number(v.valorProducto) * 3.7).toFixed(2));
      v.costoEnvio = this.getCostoEnvio(Number(v.peso), Number(v.valorDec), v.fechaCompra);
      v.costoTotal = Number((Number(v.valorSoles) + Number(v.costoEnvio || 0)).toFixed(2));
      v.costoEnvioProrrateado = v.costoEnvio;
      v.costoTotalProrrateado = v.costoTotal;
      await this.valorRepo.save(v);
      individuales += 1;
    }

    for (const grupoId of grupos) {
      await this.recalcEnvioGrupo(grupoId);
    }

    await this.invalidateListCache();
    return {
      ok: true,
      cutoffDate,
      afectados: afectados.length,
      individuales,
      grupos: grupos.size,
    };
  }


  private getCostoEnvio(peso: number, valorDec: number, fechaCompra?: Date | string | null): number {
    const tarifaFinal = this.getTransporteConDescuento(Number(peso), fechaCompra);
    const honorarios = this.getHonorarios(valorDec, fechaCompra);
    const seguro = this.getSeguro(valorDec);
    return Number((tarifaFinal + honorarios + seguro).toFixed(2));
  }

  private getTransporteConDescuento(peso: number, fechaCompra?: Date | string | null): number {
    if (!Number.isFinite(peso) || peso <= 0) return 0;
    const tarifaBase = this.getTarifa(peso, fechaCompra);
    const hasta3kg = this.getTarifa(Math.min(peso, 3), fechaCompra);
    const descuento = Math.min(Number((hasta3kg * 0.35).toFixed(2)), 41.99);
    return Number(Math.max(0, tarifaBase - descuento).toFixed(2));
  }

  private usesLegacyTarifa(fechaCompra?: Date | string | null): boolean {
    const isoDate = this.getFechaCompraIso(fechaCompra);
    return /^\d{4}-\d{2}-\d{2}$/.test(isoDate) && isoDate <= TARIFA_CUTOFF_DATE;
  }

  private getFechaCompraIso(fechaCompra?: Date | string | null): string {
    if (!fechaCompra) return '';
    if (fechaCompra instanceof Date && !Number.isNaN(fechaCompra.getTime())) {
      return fechaCompra.toISOString().slice(0, 10);
    }
    return String(fechaCompra).slice(0, 10);
  }

  private getTarifa(peso: number, fechaCompra?: Date | string | null): number {
    const tablaLegacy: [number, number][] = [
      [0.5, 30.6],
      [1.0, 55],
      [1.5, 74],
      [2.0, 90],
      [2.5, 110],
      [3.0, 120],
      [3.5, 130],
      [4.0, 140],
      [4.5, 150],
      [5.0, 160],
      [5.5, 170],
      [6.0, 180],
      [6.5, 190],
      [7.0, 200],
      [7.5, 210],
      [8.0, 220],
      [8.5, 230],
      [9.0, 240],
      [9.5, 250],
      [10.0, 260],
    ];
    const tablaNueva: [number, number][] = [
      [0.5, 31.79],
      [1.0, 56.19],
      [1.5, 75.86],
      [2.0, 91.86],
      [2.5, 112.53],
      [3.0, 122.53],
      [3.5, 133.2],
      [4.0, 143.2],
      [4.5, 153.87],
      [5.0, 163.87],
      [5.5, 174.54],
      [6.0, 184.54],
      [6.5, 195.21],
      [7.0, 205.21],
      [7.5, 215.88],
      [8.0, 225.88],
      [8.5, 236.55],
      [9.0, 246.55],
      [9.5, 257.22],
      [10.0, 267.22],
    ];
    const tabla = this.usesLegacyTarifa(fechaCompra) ? tablaLegacy : tablaNueva;
    const adicional05kg = this.usesLegacyTarifa(fechaCompra) ? 10 : 10.52;
    for (const [max, tarifa] of tabla) {
      if (peso <= max) return tarifa;
    }
    const [maxPeso, tarifaBase] = tabla[tabla.length - 1];
    const extraKg = peso - maxPeso;
    return tarifaBase + Math.ceil(extraKg / 0.5) * adicional05kg;
  }

  private getHonorarios(fobUsd: number, fechaCompra?: Date | string | null): number {
    if (this.usesLegacyTarifa(fechaCompra)) {
      if (fobUsd <= 100) return 16.3;
      if (fobUsd <= 200) return 25.28;
      if (fobUsd <= 1000) return 39.76;
      return 60.16;
    }
    if (fobUsd <= 100) return 23.5;
    if (fobUsd <= 200) return 28.8;
    if (fobUsd <= 1000) return 39.76;
    return 60.16;
  }

  private getSeguro(fobUsd: number): number {
    if (fobUsd <= 100) return 8.86;
    if (fobUsd <= 200) return 15.98;
    return 21.1;
  }

  // Nuevas utilidades para sincronizar con CatÃ¡logo
  // SincronizaciÃ³n con CatÃ¡logo (mÃ©todos agregados al mismo servicio)

  private getUltimoTrackingEstado(prod: any): string {
    const trk = Array.isArray((prod as any).tracking) ? [...(prod as any).tracking] : [];
    if (!trk.length) return '';
    trk.sort((a, b) => {
      if (a.createdAt && b.createdAt) {
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      }
      return (b.id || 0) - (a.id || 0);
    });
    return String(trk[0]?.estado || '').toLowerCase();
  }

  private isLinkable(prod: any): boolean {
    if (prod.origen === 'compra_lima') return false;
    const estado = this.getUltimoTrackingEstado(prod);
    return ['comprado_sin_tracking', 'comprado_en_camino', 'en_eshopex'].includes(estado);
  }

  private getCasillero(prod: any): string | null {
    const trk = Array.isArray((prod as any).tracking) ? [...(prod as any).tracking] : [];
    if (!trk.length) return null;
    trk.sort((a, b) => {
      if (a.createdAt && b.createdAt) {
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      }
      return (b.id || 0) - (a.id || 0);
    });
    return trk[0]?.casillero ?? null;
  }

  private async ensureEnvioGrupo(
    targetId: number,
    requiredCasillero?: string | null,
    preferGroupId?: string | null,
  ): Promise<string> {
    const target = await this.productoRepo.findOne({
      where: { id: targetId },
      relations: ['tracking', 'valor'],
    });
    if (!target) throw new NotFoundException(`Producto con id ${targetId} no encontrado para vincular`);
    if (!this.isLinkable(target)) {
      throw new BadRequestException('Solo se pueden vincular productos sin tracking / en camino / en eshopex');
    }

    const targetCas = this.getCasillero(target);
    if (requiredCasillero && targetCas && targetCas !== requiredCasillero) {
      throw new BadRequestException(`Solo se pueden vincular productos del casillero ${requiredCasillero}`);
    }

    let envioGrupoId = preferGroupId || target.envioGrupoId || `grp-${crypto.randomUUID()}`;
    if (!target.envioGrupoId || target.envioGrupoId !== envioGrupoId) {
      target.envioGrupoId = envioGrupoId;
      await this.productoRepo.save(target);
    }
    return envioGrupoId;
  }

  private getCostoEnvioGrupo(productos: Producto[]) {
    const { peso, fechaCompra } = productos[0].valor!;
    const valorDec = productos.reduce((max, producto) => Math.max(max, Number(producto.valor?.valorDec || 0)), 0);
    return this.getCostoEnvio(peso, valorDec, fechaCompra);
  }

  private repartirCostoEnvio(productos: Producto[], total: number) {
    const totalPrecio = productos.reduce((sum, p) => sum + Number(p.valor?.valorProducto || 0), 0);
    const totalUnits = productos.reduce((sum, p) => sum + Number(p.stockInicial || 1), 0);
    let acumulado = 0;
    return productos.map((producto, index) => {
      if (index === productos.length - 1) return Number((total - acumulado).toFixed(2));
      const factor = totalPrecio ? Number(producto.valor?.valorProducto || 0) / totalPrecio : Number(producto.stockInicial || 1) / totalUnits;
      const share = Number((total * factor).toFixed(2));
      acumulado += share;
      return share;
    });
  }

  async recalcEnvioGrupo(envioGrupoId: string, costoLogistica?: number, manager?: EntityManager, recalcularDesdeTarifa = false) {
    // Dentro de una transacción se recalcula con sus repositorios para revertirse junto con ella.
    const productoRepo = manager ? manager.getRepository(Producto) : this.productoRepo;
    const valorRepo = manager ? manager.getRepository(ProductoValor) : this.valorRepo;
    const prods = await productoRepo.find({
      where: { envioGrupoId },
      relations: ['valor'],
      order: { id: 'ASC' },
    });
    const conValor = prods.filter((p) => p.valor);
    if (!conValor.length) return;

    // Si queda solo 1 producto, se elimina el grupo y se dejan valores individuales
    if (conValor.length < 2 && costoLogistica === undefined && !envioGrupoId.startsWith('acc-')) {
      for (const p of conValor) {
        const v = p.valor!;
        (v as any).costoEnvioProrrateado = null;
        (v as any).costoTotalProrrateado = null;
        p.envioGrupoId = null;
        await valorRepo.save(v);
        await productoRepo.save(p);
      }
      return;
    }

    const costoGuardado = envioGrupoId.startsWith('acc-') && !recalcularDesdeTarifa
      ? conValor.reduce((sum, p) => sum + Number(p.valor?.costoEnvioProrrateado ?? p.valor?.costoEnvio ?? 0), 0)
      : undefined;
    const totalEnvio = costoLogistica ?? costoGuardado ?? this.getCostoEnvioGrupo(conValor);
    if (!conValor.some((p) => Number(p.valor?.valorProducto)) && costoLogistica === undefined && !recalcularDesdeTarifa) return;
    const shares = this.repartirCostoEnvio(conValor, totalEnvio);
    for (const [idx, p] of conValor.entries()) {
      const v = p.valor!;
      if (!isAccessoryStock(p.tipo) && v.valorSoles == null) {
        v.valorSoles = Number((Number(v.valorProducto) * (v.monedaCompra === 'PEN' ? 1 : 3.7)).toFixed(2));
      }
      v.costoEnvioProrrateado = shares[idx];
      const baseSoles = Number(v.valorSoles ?? 0);
      v.costoTotalProrrateado = Number((baseSoles + shares[idx]).toFixed(2));
      await valorRepo.save(v);
    }
  }

  
  // SWR cache para KPIs de gestión de productos
  private readonly inflight = new Set<string>();

  async statsCached() {
    const key = appCacheKey(this.cache, 'productos:stats');
    const cached: any = await this.cache.get(key);
    const now = Date.now();
    const revalidateMs = 60_000; // refresco en background cada 1 min
    const CACHE_TTL_MS = 300_000; // mantener 5 min en cache
    if (cached?.data) {
      const age = now - (cached.cachedAt || 0);
      if (age > revalidateMs && !this.inflight.has(key)) {
        this.inflight.add(key);
        this.stats()
          .then((data) => this.cache.set(key, { data, cachedAt: Date.now() }, CACHE_TTL_MS))
          .finally(() => this.inflight.delete(key));
      }
      return cached.data;
    }
    const data = await this.stats();
    await this.cache.set(key, { data, cachedAt: now }, CACHE_TTL_MS);
    return data;
  }

  /** KPIs: disponibles, vendidos, totalVentas, gananciaTotal */
  async stats() {
    // vendidos y sumas de venta/ganancia
    const [vendidos, sumVentaRaw, sumGanRaw] = await Promise.all([
      this.ventaRepo
        .createQueryBuilder('v')
        .innerJoin('v.producto', 'p')
        .where("LOWER(p.tipo) <> 'accesorios'").andWhere(ventaActivaSql())
        .getCount(),
      this.ventaRepo
        .createQueryBuilder('v')
        .select('COALESCE(SUM(v."precioVenta" - COALESCE(v."precioDevuelto", 0)),0)', 's').andWhere(ventaActivaSql())
        .getRawOne(),
      this.ventaRepo
        .createQueryBuilder('v')
        .innerJoin('v.producto', 'p')
        .select('COALESCE(SUM(CASE WHEN v."costoPendiente" THEN 0 ELSE v.ganancia + COALESCE(v."costoDevuelto", 0) - COALESCE(v."precioDevuelto", 0) END),0)', 's')
        .where("LOWER(p.tipo) <> 'accesorios'").andWhere(ventaActivaSql())
        .getRawOne(),
    ]);

    // disponibles: tracking recogido o fechaRecogido y sin ventas
    const disponibles = await this.productoRepo
      .createQueryBuilder('p')
      .where("LOWER(p.tipo) <> 'accesorios'")
      .andWhere('EXISTS (SELECT 1 FROM tracking t WHERE t."productoId" = p.id AND (t.estado = :rec OR t."fechaRecogido" IS NOT NULL))', { rec: 'recogido' })
      .andWhere(`NOT EXISTS (SELECT 1 FROM venta v WHERE v."productoId" = p.id AND ${ventaActivaSql()})`)
      .andWhere('p."archivadoAt" IS NULL').andWhere("COALESCE(p.\"cierreMotivo\", '') <> 'no_comercializable'")
      .andWhere(`NOT EXISTS (SELECT 1 FROM venta_adelanto va WHERE va."productoId" = p.id AND ${reservaActivaSql()})`)
      .getCount();

    const totalVentas = Number((sumVentaRaw as any)?.s ?? 0);
    const gananciaTotal = Number((sumGanRaw as any)?.s ?? 0);

    return { disponibles, vendidos, totalVentas, gananciaTotal };
  }

  async resumenCached(refresh?: boolean, anio?: string) {
    const year = normalizeResumenYear(anio);
    if (refresh) return this.resumen(year);
    const key = appCacheKey(this.cache, year ? `productos:resumen:${year}` : 'productos:resumen');
    const cached: any = await this.cache.get(key);
    const now = Date.now();
    const revalidateMs = 60_000;
    const CACHE_TTL_MS = 300_000;
    if (cached?.data) {
      const age = now - (cached.cachedAt || 0);
      if (age > revalidateMs && !this.inflight.has(key)) {
        this.inflight.add(key);
        this.resumen(year)
          .then((data) => this.cache.set(key, { data, cachedAt: Date.now() }, CACHE_TTL_MS))
          .finally(() => this.inflight.delete(key));
      }
      return cached.data;
    }
    const data = await this.resumen(year);
    await this.cache.set(key, { data, cachedAt: now }, CACHE_TTL_MS);
    return data;
  }

  /** Resumen de productos; con `anio` ('2026' o 'sin-fecha') solo cuenta productos comprados ese año. */
  async resumen(anio?: string | null) {
    const todos = await this.productoRepo.find({
      relations: ['valor', 'tracking'],
      order: { id: 'DESC' },
    });
    const visibles = todos.filter((p) => !p.archivadoAt && !['perdido', 'cancelado', 'no_comercializable'].includes(p.cierreMotivo || ''));
    const productos = anio
      ? visibles.filter((p: any) => (purchaseYearOf(p?.valor?.fechaCompra) ?? 'sin-fecha') === anio)
      : visibles;
    const ventasMin = await this.ventaRepo.find({ select: { productoId: true } as any, where: { estadoComercial: Not('cancelada') } });
    const vendidosSet = new Set<number>(ventasMin.map((v: any) => v.productoId));
    const [sumVentaRaw, sumGanRaw] = anio
      ? await this.sumVentasDeProductos(productos)
      : await Promise.all([
        this.ventaRepo
          .createQueryBuilder('v')
          .select('COALESCE(SUM(v."precioVenta" - COALESCE(v."precioDevuelto", 0)),0)', 's').andWhere(ventaActivaSql())
          .getRawOne(),
        this.ventaRepo
          .createQueryBuilder('v')
          .innerJoin('v.producto', 'p')
          .select('COALESCE(SUM(CASE WHEN v."costoPendiente" THEN 0 ELSE v.ganancia + COALESCE(v."costoDevuelto", 0) - COALESCE(v."precioDevuelto", 0) END),0)', 's')
          .where("LOWER(p.tipo) <> 'accesorios'").andWhere(ventaActivaSql())
          .getRawOne(),
      ]);

    const reservedRows = await this.productoRepo.createQueryBuilder('p').select('p.id', 'id')
      .where(`EXISTS (SELECT 1 FROM venta_adelanto va WHERE va."productoId" = p.id AND ${reservaActivaSql()})`).getRawMany();
    const reservados = new Set(reservedRows.map((row: any) => Number(row.id)));
    const reembolsos = await reembolsosParcialesPorProducto(this.productoRepo.manager, productos.map((p) => p.id));
    let total = 0;
    let sinTracking = 0;
    let enCamino = 0;
    let enEshopex = 0;
    let disponible = 0;
    let totalGastadoUsd = 0;
    let totalEnvioPen = 0;
    let totalDecUsd = 0;
    let totalCostoPen = 0;

    const latestEstado = (p: any) => {
      const trk = Array.isArray(p.tracking) ? [...p.tracking] : [];
      if (!trk.length) return '';
      trk.sort((a, b) => {
        if (a.createdAt && b.createdAt) {
          return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
        }
        return (b.id || 0) - (a.id || 0);
      });
      return String(trk[0]?.estado || '').toLowerCase();
    };

    for (const raw of productos) {
      if (String(raw.tipo || '').trim().toLowerCase() === 'accesorios') continue;
      const p = this.applyProrrateadoView(raw);
      total += 1;
      const estado = latestEstado(p);
      if (!estado || estado === 'comprado_sin_tracking') sinTracking += 1;
      if (estado === 'comprado_en_camino') enCamino += 1;
      if (estado === 'en_eshopex') enEshopex += 1;
      if (estado === 'recogido' && !vendidosSet.has(p.id) && !reservados.has(p.id)) disponible += 1;

      const v: any = p.valor || {};
      const reembolsoUsd = reembolsos.get(p.id)?.usd ?? 0;
      if (v.monedaCompra !== 'PEN') totalGastadoUsd += (Number(v.valorProducto ?? 0) || 0) - reembolsoUsd;
      totalEnvioPen += Number(v.costoEnvio ?? 0) || 0;
      totalDecUsd += Number(v.valorDec ?? 0) || 0;
      totalCostoPen += Math.max(0, (Number(v.costoTotal ?? 0) || 0) - (reembolsoUsd ? reembolsoEnSoles(v, reembolsoUsd) : 0));
    }

    const totalVentaPen = Number((sumVentaRaw as any)?.s ?? 0);
    const gananciaPen = Number((sumGanRaw as any)?.s ?? 0);

    return {
      total,
      sinTracking,
      enCamino,
      enEshopex,
      disponible,
      vendido: productos.filter((p) => String(p.tipo || '').trim().toLowerCase() !== 'accesorios' && vendidosSet.has(p.id)).length,
      totalGastadoUsd,
      totalEnvioPen,
      totalDecUsd,
      totalCostoPen,
      totalVentaPen,
      gananciaPen,
    };
  }

  /** Mismas sumas que el resumen general, limitadas a las ventas de los productos dados. */
  private async sumVentasDeProductos(productos: any[]): Promise<[{ s: number }, { s: number }]> {
    const tipoPorId = new Map<number, string>(productos.map((p: any) => [p.id, String(p.tipo || '').trim().toLowerCase()]));
    if (!tipoPorId.size) return [{ s: 0 }, { s: 0 }];
    const ventas = await this.ventaRepo.find({
      select: { productoId: true, precioVenta: true, ganancia: true, precioDevuelto: true, costoDevuelto: true, costoPendiente: true } as any,
      where: { productoId: In([...tipoPorId.keys()]), estadoComercial: Not('cancelada') } as any,
    });
    let venta = 0;
    let ganancia = 0;
    for (const v of ventas as any[]) {
      venta += Number(v.precioVenta || 0) - Number(v.precioDevuelto || 0);
      if (tipoPorId.get(v.productoId) !== 'accesorios' && !v.costoPendiente) ganancia += Number(v.ganancia || 0) + Number(v.costoDevuelto || 0) - Number(v.precioDevuelto || 0);
    }
    return [{ s: venta }, { s: ganancia }];
  }

  private buildTitle(p: any): string {
    const tipo = (p.tipo || '').toString();
    const d: any = p.detalle || {};
    const numero = d?.numero ? String(d.numero) : '';
    const modelo = (d?.modelo || '').toString();
    const gama = (d?.gama || '').toString();
    const proc = (d?.procesador || '').toString();
    const generacion = (d?.generacion || '').toString();
    const tam = ((d as any)?.tamano || '').toString();
    if (tipo.toLowerCase() === 'iphone') {
      const base = ['iPhone', numero, modelo].filter(Boolean).join(' ').trim();
      return base || `Producto ${p.id}`;
    }
    if (tipo.toLowerCase() === 'ipad') {
      // La generación (p. ej. 11) no es la pantalla: se rotula como generación y la pantalla en pulgadas.
      const linea = gama === 'Normal' ? '' : gama === 'Mini' ? 'mini' : gama;
      const generacionLabel = /^\d+$/.test(generacion) ? `${generacion}.ª gen.` : generacion;
      const modeloIpad = gama === 'Normal' || gama === 'Mini' ? generacionLabel : proc;
      const pantalla = tam ? `${tam.replace(/["”″]+$/, '')}″` : '';
      return ['iPad', linea, modeloIpad, pantalla].filter(Boolean).join(' ').trim() || `Producto ${p.id}`;
    }
    if (tipo.toLowerCase() === 'airpods') {
      // Edición completa del catálogo (con/sin ANC, estuche, USB-C).
      return modelo || 'AirPods';
    }
    if (tipo.toLowerCase() === 'watch') {
      const linea = gama || (/ultra/i.test(generacion) ? 'Ultra' : 'Series');
      const serie = generacion.replace(/^(?:series|ultra|se)\s*/i, '').trim();
      const tamano = tam ? (/mm$/i.test(tam.trim()) ? tam.trim() : `${tam.trim()} mm`) : '';
      const conexion = String(d?.conexion || '').trim();
      return ['Apple Watch', linea, serie, tamano, conexion].filter(Boolean).join(' ').trim() || `Producto ${p.id}`;
    }
    if (tipo.toLowerCase() === 'accesorios') {
      return modelo || gama || `Producto ${p.id}`;
    }
    return [tipo, gama, modelo, proc, tam].filter(Boolean).join(' ').trim() || `Producto ${p.id}`;
  }

  private buildCatalogDetalle(d: any, tipo?: string | null) {
    // RAM solo es dato comercial en Mac (matriz del catálogo Apple); en iPhone/iPad/Watch/AirPods no se publica.
    const ramComercial = ['macbook', 'imac', 'macmini', 'otro'].includes(String(tipo || '').toLowerCase());
    return {
      id: d?.id ?? null,
      esim: d?.esim ?? d?.sim ?? null,
      gama: d?.gama ?? null,
      procesador: d?.procesador ?? null,
      generacion: d?.generacion ?? null,
      numero: d?.numero ?? null,
      modelo: d?.modelo ?? null,
      tamano: d?.tamano ?? d?.tamanio ?? d?.['tama\u00f1o'] ?? null,
      almacenamiento: d?.almacenamiento ?? null,
      ram: ramComercial ? d?.ram ?? null : null,
      conexion: d?.conexion ?? null,
      descripcionOtro: d?.descripcionOtro ?? null,
    };
  }

  private buildPayload(p: any) {
    const price = p?.valor?.costoTotal ?? p?.valor?.valorSoles ?? 0;
    const d: any = p.detalle || {};
    // Ãºltimo tracking (si existe)
    const trk = Array.isArray(p.tracking) ? [...p.tracking] : [];
    trk.sort((a, b) => {
      if (a.createdAt && b.createdAt) {
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      }
      return (b.id || 0) - (a.id || 0);
    });
    const last = trk[0] || null;

    return {
      id: p.id,
      sku: `svc-${p.id}`,
      title: this.buildTitle(p),
      price: String(price ?? '0'),
      status: 'listed',
      stock: isAccessoryStock(p.tipo) ? Math.max(0, Number(p.stockActual || 0)) : 1,
      // Enviamos especificaciones completas para que el catÃ¡logo pueda mostrarlas
      specs: {
        tipo: p.tipo ?? null,
        estado: p.estado ?? null,
        accesorios: p.accesorios ?? null,
        detalle: this.buildCatalogDetalle(d, p?.tipo),
        valor: p.valor ?? null,
        tracking_last: last,
      },
    };
  }

  /** Cuando se vincula un producto, replica el tracking mÃ¡s completo del grupo hacia todos */
  private async syncTrackingEnGrupo(envioGrupoId: string): Promise<void> {
    if (!envioGrupoId) return;
    const peers = await this.productoRepo.find({
      where: { envioGrupoId },
    });
    if (!peers.length) return;

    const latestByPeer: Tracking[] = [];
    for (const peer of peers) {
      const t = await this.trackingRepo.find({
        where: { productoId: peer.id },
        order: { id: 'DESC' },
        take: 1,
      });
      if (t[0]) latestByPeer.push(t[0]);
    }
    const source = this.pickBestTracking(latestByPeer);
    if (!source) return;

    const payload: Partial<Tracking> = {
      trackingUsa: source.trackingUsa ?? undefined,
      transportista: source.transportista ?? undefined,
      casillero: source.casillero ?? undefined,
      trackingEshop: source.trackingEshop ?? undefined,
      estatusEsho: (source as any)?.estatusEsho ?? undefined,
      fechaRecepcion: (source as any)?.fechaRecepcion ?? null,
      fechaRecogido: (source as any)?.fechaRecogido ?? null,
    };
    const estado = this.calcularEstadoTracking(payload);

    for (const peer of peers) {
      const existing = await this.trackingRepo.find({
        where: { productoId: peer.id },
        order: { id: 'DESC' },
        take: 1,
      });
      if (existing[0]) {
        Object.assign(existing[0], payload, { estado });
        await this.trackingRepo.save(existing[0]);
      } else {
        const created = this.trackingRepo.create({
          ...payload,
          productoId: peer.id,
          estado,
        } as any);
        await this.trackingRepo.save(created);
      }
      await this.syncFacturaFlagLocal(peer.id, estado);
    }
  }

  private pickBestTracking(trackings: Tracking[]): Tracking | null {
    if (!Array.isArray(trackings) || !trackings.length) return null;
    const scored = trackings
      .filter(Boolean)
      .map((t) => ({
        t,
        score: [
          t.trackingUsa,
          t.transportista,
          t.casillero,
          t.trackingEshop,
          (t as any)?.estatusEsho,
          (t as any)?.fechaRecepcion,
          (t as any)?.fechaRecogido,
        ].filter((v) => v !== null && v !== undefined && String(v).trim().length).length,
        ts: new Date((t as any)?.updatedAt || (t as any)?.createdAt || 0).getTime(),
        id: t.id || 0,
      }))
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        if (b.ts !== a.ts) return b.ts - a.ts;
        return b.id - a.id;
      });
    return scored[0]?.t ?? null;
  }

  private calcularEstadoTracking(input: {
    trackingUsa?: string | null;
    transportista?: string | null;
    casillero?: string | null;
    trackingEshop?: string | null;
    fechaRecepcion?: string | null;
    fechaRecogido?: string | null;
  }): EstadoTracking {
    const clean = (v?: string | null) => {
      if (v == null) return null;
      const s = String(v).trim();
      return s.length ? s : null;
    };
    const hasUsa = !!clean(input.trackingUsa) || !!clean(input.transportista);
    const hasEshop = !!clean(input.trackingEshop) || !!clean(input.fechaRecepcion);
    if (clean(input.fechaRecogido)) return 'recogido';
    if (hasEshop) return 'en_eshopex';
    if (hasUsa) return 'comprado_en_camino';
    return 'comprado_sin_tracking';
  }

  private async syncFacturaFlagLocal(productoId: number, estado: EstadoTracking): Promise<void> {
    if (!productoId) return;
    if (estado !== 'en_eshopex' && estado !== 'recogido') return;
    await this.productoRepo.update(
      { id: productoId, facturaDecSubida: false },
      { facturaDecSubida: true },
    );
  }

  async findPendientesCatalogo(includeAlreadySent = false, showLocalPending = false) {
    const ventasMin = await this.ventaRepo.find({ select: { productoId: true } as any, where: { estadoComercial: Not('cancelada') } });
    const vendidosSet = new Set<number>(ventasMin.map((v: any) => v.productoId));
    const productos = await this.productoRepo.find({
      where: includeAlreadySent
        ? { soloInventario: false }
        : { catalogoEnviado: false, soloInventario: false },
      relations: ['detalle', 'valor', 'tracking', 'accesoriosStock'],
      order: { id: 'DESC' },
    });
    const candidatos = productos.filter((producto) => !producto.soloInventario && !isAccessoryStock(producto.tipo)
      && !producto.archivadoAt && !['perdido', 'cancelado', 'no_comercializable'].includes(producto.cierreMotivo || '')
      && !vendidosSet.has(producto.id)
      && (producto.origen === 'compra_lima' || this.getUltimoTrackingEstado(producto) === 'recogido'));
    const fichas = candidatos.length
      ? await this.inventarioRepo.find({
          where: { productoId: In(candidatos.map((producto) => producto.id)) },
          select: { productoId: true, enAlmacen: true, fotosTomadas: true },
        })
      : [];
    const fichasPorProducto = new Map(fichas.map((ficha) => [ficha.productoId, ficha]));
    return candidatos.flatMap((producto) => {
      const ficha = fichasPorProducto.get(producto.id);
      if (ficha?.enAlmacen && ficha.fotosTomadas) return [this.applyProrrateadoView(producto)];
      if (!showLocalPending || producto.origen !== 'compra_lima') return [];
      const catalogoFaltantes = [
        ...(!ficha?.enAlmacen ? ['confirmar almacén'] : []),
        ...(!ficha?.fotosTomadas ? ['terminar las fotos'] : []),
      ];
      return [{ ...this.applyProrrateadoView(producto), catalogoFaltantes }];
    });
  }

  async syncDisponiblesConCatalogo(recalculateExisting = false) {
    const url = process.env.CATALOG_SYNC_URL;
    if (!url) {
      return { ok: false, message: 'CATALOG_SYNC_URL no configurado' };
    }
    const apiBase = (() => { try { const u = new URL(url); return `${u.protocol}//${u.host}`; } catch { return ''; } })();

    const prods = await this.findPendientesCatalogo(recalculateExisting);
    const fichas = prods.length
      ? await this.inventarioRepo.find({ where: { productoId: In(prods.map((p) => p.id)) } })
      : [];
    const fichaByProducto = new Map(fichas.map((ficha) => [ficha.productoId, ficha]));
    const lotesAccesorios = await lotesDeAccesoriosStock(this.productoRepo.manager,
      prods.flatMap((producto) => producto.accesoriosStock?.accesorios || []));

    let enviados = 0;
    let marcados = 0;
    let omitidosProtegidos = 0;
    const candidatos = prods.map((producto) => producto.id);
    const errores: Array<{ id: number; error: string }> = [];

    for (const p of prods) {
      try {
        // Evitar duplicados consultando el catÃ¡logo por SKU
        const sku = `svc-${p.id}`;
        if (apiBase) {
          try {
            const r = await fetch(`${apiBase}/api/sync/exists?sku=${encodeURIComponent(sku)}`, {
              headers: catalogSyncHeaders(),
            });
            const j = await r.json().catch(() => ({} as any));
            if (j && j.exists && (!recalculateExisting || !j.canRecalculate)) {
              await this.productoRepo.update(
                { id: p.id },
                { catalogoEnviado: true, catalogoEnviadoAt: new Date() } as any,
              );
              marcados++;
              if (recalculateExisting) omitidosProtegidos++;
              continue;
            }
          } catch {}
        }
        const payload = ((): any => {
          const ficha = fichaByProducto.get(p.id);
          const inventoryPrices = [ficha?.primerPrecioSoles, ficha?.ultimoPrecioSoles]
            .map((value) => Number(value))
            .filter((value) => Number.isFinite(value) && value >= 0);
          const basePrice = inventoryPrices.length
            ? Math.max(...inventoryPrices)
            : (p?.valor?.costoTotal ?? p?.valor?.valorSoles ?? 0);
          const price = Math.max(0, Number((Number(basePrice) - 0.01).toFixed(2)));
          const minOfferPrice = null;
          const d: any = (p as any).detalle || {};
          const isNew = String(p?.estado || '').trim().toLowerCase() === 'nuevo';
          const selectedIncludes = Array.from(new Set([
            ...(Array.isArray(p?.accesorios) ? p.accesorios : []),
            ...(Array.isArray(ficha?.accesorios) ? ficha.accesorios : []),
          ].map((value) => String(value || '').trim()).filter(Boolean)));
          const includes = (() => {
            if (!isNew) return selectedIncludes;
            const type = String(p?.tipo || '').trim().toLowerCase();
            if (type === 'watch') {
              const hasCableFake = selectedIncludes.some((value) => /cable\s*(?:fake|gen[eé]rico)/i.test(value));
              const hasStrapFake = selectedIncludes.some((value) => /correa\s*(?:fake|gen[eé]rica)/i.test(value));
              return ['Caja', hasCableFake ? 'Cable fake' : 'Cable', hasStrapFake ? 'Correa fake' : 'Correa'];
            }
            if (['macbook', 'ipad', 'iphone'].includes(type)) return ['Caja', 'Cubo original', 'Cable original'];
            if (type === 'macmini') return ['Caja', 'Cable de poder original'];
            if (type === 'airpods') return ['Caja', 'Cable'];
            return ['Caja'];
          })();
          const warrantyEnabled = isNew ? true : Boolean(ficha?.tieneGarantia);
          const warrantyType = warrantyEnabled
            ? (String(ficha?.tipoGarantia || '').toLowerCase() === 'applecare'
              ? 'AppleCare'
              : 'Garantía limitada de Apple')
            : null;
          const warrantyDate = warrantyEnabled
            ? (isNew
              ? '1 año de garantía'
              : (ficha?.garantiaHasta ?? null))
            : null;
          const isWatch = String(p?.tipo || '').toLowerCase() === 'watch';
          const watchLine = String(d?.gama || '').trim();
          const watchGeneration = String(d?.generacion || '').replace(/^(?:series|ultra|se)\s*/i, '').trim() || null;
          const watchType = isWatch ? (/ultra/i.test(watchLine) ? 'Ultra' : 'Normal') : null;
          const watchConnection = isWatch
            ? (/cel/i.test(String(d?.conexion || '')) ? 'GPS + Cellular' : (d?.conexion ? 'GPS' : null))
            : null;
          const watchSize = isWatch ? (String(d?.tamano || '').match(/\b(\d+(?:\.\d+)?)\b/)?.[1] ?? null) : null;
          return {
            id: p.id,
            sku: `svc-${p.id}`,
            title: this.buildTitle(p),
            price: String(price ?? '0'),
            status: 'listed',
            stock: isAccessoryStock(p.tipo) ? Math.max(0, Number(p.stockActual || 0)) : 1,
            saleType: 'VENTA_SIMPLE',
            minOfferPrice,
            color: ficha?.color ?? null,
            batteryCycles: ficha?.ciclosBateria ?? null,
            batteryHealth: ficha?.saludBateria ?? null,
            productCondition: p.estado ?? null,
            includes,
            accesoriosStock: (p.accesoriosStock?.accesorios ?? []).map((item) => accesorioParaCatalogo(item, lotesAccesorios.get(item.productoId))),
            accesoriosStockRevision: p.accesoriosStock?.revision ?? 0,
            includesExtra: ficha?.observaciones ?? null,
            warrantyEnabled,
            warrantyType,
            warrantyDate,
            watchType,
            watchSeries: watchType === 'Normal' ? watchGeneration : null,
            watchVersion: watchType === 'Ultra' ? watchGeneration : null,
            watchConnection,
            watchSize,
            warranty: {
              enabled: warrantyEnabled,
              type: warrantyType,
              date: warrantyDate,
              detail: ficha?.garantiaDetalle ?? null,
            },
            specs: {
              tipo: p.tipo ?? null,
              estado: p.estado ?? null,
              accesorios: includes,
              includes,
              warrantyEnabled,
              warrantyType,
              warrantyDate,
              detalle: this.buildCatalogDetalle(d, p?.tipo),
              valor: { costoTotal: p?.valor?.costoTotal ?? null },
            },
          };
        })();
        const body = JSON.stringify({ event: 'product.listed', product: payload });
        const idem = crypto.randomUUID();

        const response = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-idempotency-key': idem,
            ...catalogSyncHeaders(),
          },
          body,
        });
        if (!response.ok) {
          throw new Error(`Catalog sync HTTP ${response.status}`);
        }
        const syncResult = typeof (response as any).json === 'function'
          ? await (response as any).json().catch(() => ({} as any))
          : {};
        await this.productoRepo.update(
          { id: p.id },
          { catalogoEnviado: true, catalogoEnviadoAt: new Date() } as any,
        );
        if (syncResult?.skipped === 'protected') {
          omitidosProtegidos++;
          marcados++;
          continue;
        }
        enviados++;
        marcados++;
      } catch (e: any) {
        errores.push({ id: (p as any).id, error: String(e?.message || e) });
      }
    }

    if (marcados > 0) await this.invalidateListCache();
    return { ok: true, total: candidatos.length, enviados, marcados, omitidosProtegidos, candidatos, errores };
  }
}
