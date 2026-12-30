import { addMonth } from '../schedules/month-date';
import { LOAN_PAYMENT_CONCEPT } from '../schedules/loan-payment';
﻿import { Injectable, NotFoundException, ForbiddenException, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ConflictException } from '@nestjs/common';
import { In, LessThanOrEqual, MoreThan, Repository } from 'typeorm';
import { Gasto } from './entities/gasto.entity';
import { GastoBudget } from './entities/gasto-budget.entity';
import { BolsaInvestment } from './entities/bolsa-investment.entity';
import { UpsertBolsaInvestmentDto } from './dto/upsert-bolsa-investment.dto';
import { CreateGastoDto } from './dto/create-gasto.dto';
import { UpdateGastoDto } from './dto/update-gasto.dto';
import { UpsertGastoBudgetDto } from './dto/upsert-gasto-budget.dto';
import { Role } from '../auth/entities/user.entity';
import { ScheduledCharge } from '../schedules/scheduled-charge.entity';
import { CatalogService } from '../catalog/catalog.service';
import { validarVinculos } from '../finanzas/finanzas-vinculos';
import { CreateDevolucionPrestamoDto, CreatePrestamoClienteDto } from './dto/prestamo-cliente.dto';
import { CrearDeudaManualDto, PagoDeudaManualDto } from './dto/deuda-manual.dto';
import { DEUDA_MANUAL, DEUDA_RECUPERABLE_MS } from './deuda-manual';
import { DEVOLUCION_PRESTAMO_CONCEPT, PRESTAMO_BANCOS, PRESTAMO_CLIENTE_CONCEPT, PRESTAMO_CLIENTE_CONCEPTS, isPrestamoClienteConcept, isPrestamoClientePrincipal, toMoneyCents } from './prestamo-cliente';
import { User } from '../auth/entities/user.entity';

function normConcept(con?: string) {
  const raw = String(con || '').trim().toLowerCase();
  const s = raw.replace(/\s+/g, ' ');
  const map: Record<string, string> = {
    comida: 'comida',
    gusto: 'gusto',
    gustos: 'gusto',
    transporte: 'transporte',
    reinicio: 'reinicio',
    cashback: 'cashback',
    'cash back': 'cashback',
    devolucion: 'cashback',
    devolución: 'cashback',
    bolsa: 'bolsa',
    ingreso: 'ingreso',
    ingresos: 'ingreso',
    itf: 'itf',
    'pago tarjeta': 'pago_tarjeta',
    'pago de tarjeta': 'pago_tarjeta',
    pago_tarjeta: 'pago_tarjeta',
    'pago envios': 'pago_envios',
    pago_envios: 'pago_envios',
    inversion: 'inversion',
    inversiones: 'inversion',
    'deuda en cuotas': 'deuda_cuotas',
    deuda_en_cuotas: 'deuda_cuotas',
    'compras cuotas': 'deuda_cuotas',
    compras_cuotas: 'deuda_cuotas',
    'gastos recurrentes': 'gastos_recurrentes',
    'gasto recurrente': 'gastos_recurrentes',
    'gastos mensuales': 'gastos_recurrentes',
    'gasto mensual': 'gastos_recurrentes',
  };
  const m = map[s] || s.replace(/\s+/g, '_');
  return m;
}

export function calculateIncomeItf(monto: number, cantidad500?: number | null): number {
  if (!Number.isFinite(monto) || monto <= 1000 || cantidad500) return 0;
  return Number((monto * 0.00005).toFixed(2));
}

@Injectable()
export class GastosService {
  constructor(
    @InjectRepository(Gasto) private readonly repo: Repository<Gasto>,
    @InjectRepository(GastoBudget) private readonly budgetsRepo: Repository<GastoBudget>,
    @InjectRepository(BolsaInvestment) private readonly bolsaRepo: Repository<BolsaInvestment>,
    @InjectRepository(ScheduledCharge) private readonly schedulesRepo: Repository<ScheduledCharge>,
    private readonly catalogService: CatalogService,
  ) {}

  private validateCantidad500(
    concepto: string, metodoPago: string, moneda: string, monto: number,
    cantidad500?: number | null, destinatario500?: string | null,
  ) {
    if (cantidad500 == null) {
      if (destinatario500) throw new BadRequestException('Selecciona x500 para indicar a quién se le dio.');
      return null;
    }
    if (concepto !== 'ingreso' || metodoPago !== 'debito' || moneda !== 'PEN') {
      throw new BadRequestException('La opción x500 solo corresponde a ingresos en soles.');
    }
    if (!Number.isInteger(cantidad500) || cantidad500 < 1 || cantidad500 * 500 > monto) {
      throw new BadRequestException('La cantidad x500 no puede superar el monto del ingreso.');
    }
    if (!['yo', 'renato'].includes(String(destinatario500 || ''))) {
      throw new BadRequestException('Indica si los depósitos x500 se dieron a ti o a Renato.');
    }
    return cantidad500;
  }

  private async syncIncomeItf(ingreso: Gasto, repo: Repository<Gasto> = this.repo) {
    if (!ingreso?.id) return;
    const amount = ingreso.concepto === 'ingreso' && ingreso.metodoPago === 'debito' && ingreso.moneda === 'PEN'
      ? calculateIncomeItf(Number(ingreso.monto), ingreso.cantidad500)
      : 0;
    const existing = await repo.findOne({ where: { itfIngresoId: ingreso.id } });
    if (!amount) {
      if (existing) await repo.remove(existing);
      return;
    }
    const itf = existing || repo.create({
      userId: ingreso.userId,
      concepto: 'itf',
      metodoPago: 'debito',
      moneda: 'PEN',
      itfIngresoId: ingreso.id,
    });
    itf.monto = amount.toFixed(2);
    itf.montoPen = itf.monto;
    itf.fecha = ingreso.fecha;
    itf.tarjeta = ingreso.tarjeta;
    itf.notas = `ITF del ingreso #${ingreso.id}`;
    await repo.save(itf);
  }

  private applyExchange(g: Gasto, rate: unknown) {
    const tc = Number(rate);
    if (g.metodoPago !== 'debito' || g.moneda !== 'PEN') {
      throw new BadRequestException('El cambio de dólares se registra en débito con soles.');
    }
    if (!(tc > 0 && tc < 10000) || Number(tc.toFixed(4)) !== tc) {
      throw new BadRequestException('Ingresa un tipo de cambio positivo de hasta cuatro decimales.');
    }
    // Centavos de PEN y tasa en diezmilésimas para redondear una sola vez.
    const usdCents = Math.round(Math.round(Number(g.monto) * 100) * 10000 / Math.round(tc * 10000));
    if (!(usdCents > 0 && usdCents < 1e12)) {
      throw new BadRequestException('Monto en dólares fuera de rango.');
    }
    g.clasificacionFinanciera = null;
    g.ventaVinculadaId = null;
    g.productoVinculadoId = null;
    g.tarjeta = 'efectivo';
    g.tasaUsdPen = tc.toFixed(4);
    g.pagoObjetivo = 'USD';
    g.montoUsdAplicado = (usdCents / 100).toFixed(2);
  }

  private async isConceptAllowed(concepto: string, metodoPago: 'debito' | 'credito', userId: number) {
    if (concepto === 'tipocambio') return metodoPago === 'debito';
    const allowedDeb = new Set(['comida', 'gusto', 'ingreso', 'itf', 'pago_tarjeta', 'retiro_agente', 'gastos_recurrentes', 'transporte', 'pago_envios', 'cashback', 'bolsa', 'inversion']);
    const allowedCred = new Set(['comida', 'gusto', 'inversion', 'pago_envios', 'deuda_cuotas', 'gastos_recurrentes', 'desgravamen', 'intereses', 'transporte', 'reinicio', 'cashback']);
    if (metodoPago === 'debito' && allowedDeb.has(concepto)) return true;
    if (metodoPago === 'credito' && allowedCred.has(concepto)) return true;
    return this.catalogService.isExpenseConceptAllowed(concepto, metodoPago, userId);
  }

  private addMonth(dateStr: string, anchorDay?: number): string { return addMonth(dateStr, anchorDay); }

  async create(userId: number, dto: CreateGastoDto) {
    const metodoPago: 'debito' | 'credito' = dto.metodoPago === 'credito' ? 'credito' : 'debito';
    const isLoan = metodoPago === 'debito' && isPrestamoClientePrincipal(dto.concepto);
    const concepto = isLoan ? PRESTAMO_CLIENTE_CONCEPT : normConcept(dto.concepto);
    if (concepto === DEUDA_MANUAL) throw new BadRequestException('Registra las deudas desde D.Extra.');
    const prestamoPersona = isLoan ? this.requirePrestamoPersona(dto.prestamoPersona) : null;
    // Si es crédito, forzamos USD (los consumos de tarjeta se guardan en USD)
    const moneda: 'PEN' | 'USD' = dto.moneda === 'USD' ? 'USD' : 'PEN';
    if (isLoan) this.assertPrestamoGenerico(moneda, dto.tarjeta);

    if (!isLoan && !(await this.isConceptAllowed(concepto, metodoPago, userId))) {
      throw new BadRequestException(`Concepto no permitido para ${metodoPago}`);
    }

    const notas =
      dto.notas != null
        ? dto.notas
        : (dto as any).detalleGusto != null && concepto === 'gusto'
          ? (dto as any).detalleGusto
          : null;

    const montoNum = Number(dto.monto);
    const montoSigned = concepto === 'cashback' ? -Math.abs(montoNum) : montoNum;
    const cantidad500 = this.validateCantidad500(concepto, metodoPago, moneda, montoNum, dto.cantidad500, dto.destinatario500);

    if (concepto !== 'gastos_recurrentes' && !dto.allowDuplicate) {
      const sameDayRows = await this.repo.find({
        where: { userId, fecha: dto.fecha, concepto: isLoan ? In(PRESTAMO_CLIENTE_CONCEPTS) : concepto, metodoPago, moneda },
        order: { id: 'DESC' },
      });
      const card = concepto === 'tipocambio' ? 'efectivo' : String(dto.tarjeta || '');
      const paymentCard = metodoPago === 'debito' && concepto === 'pago_tarjeta'
        ? String(dto.tarjetaPago || '')
        : '';
      const duplicates = sameDayRows.filter((row) => (
        Math.abs(Number(row.monto)) === Math.abs(montoSigned)
        && String(row.tarjeta || '') === card
        && String(row.tarjetaPago || '') === paymentCard
      ));
      if (duplicates.length) {
        throw new ConflictException({
          code: 'DUPLICATE_GASTO',
          message: 'Se encontraron gastos o pagos posiblemente duplicados.',
          duplicates,
        });
      }
    }

    // Los préstamos descartan vínculos; no se validan.
    if (!isLoan) await validarVinculos(this.repo.manager, dto);
    const gasto = this.repo.create({
      userId,
      concepto,
      prestamoPersona,
      // Un préstamo es movimiento de capital: nunca costo de venta ni vinculado a una venta/producto.
      clasificacionFinanciera: isLoan ? null : dto.clasificacionFinanciera ?? null,
      ventaVinculadaId: isLoan ? null : dto.ventaVinculadaId ?? null,
      productoVinculadoId: isLoan ? null : dto.productoVinculadoId ?? null,
      // detalleGusto eliminado: se usa notas
      cuotasMeses: concepto === 'deuda_cuotas' ? (dto.cuotasMeses ?? null) : null,
      moneda,
      monto: montoSigned.toFixed(2),
      cantidad500,
      destinatario500: cantidad500 ? dto.destinatario500 : null,
      fecha: dto.fecha,
      metodoPago,
      cicloOverride: metodoPago === 'credito' ? (dto.cicloOverride ?? null) : null,
      // Guardamos la "tarjeta" para ambos métodos (débito=banco, crédito=tarjeta)
      tarjeta: isLoan ? String(dto.tarjeta).trim().toLowerCase() : dto.tarjeta ?? null,
      // si es pago a tarjeta hecho desde DÉBITO: destino a quien se paga
      tarjetaPago: metodoPago === 'debito' && concepto === 'pago_tarjeta' ? (dto.tarjetaPago ?? null) : null,
      notas: notas ?? null,
      // Nuevos campos opcionales para conversión / objetivo de pago
      tasaUsdPen:
        ((): any => {
          const DEFAULT_USD_RATE = 3.7;
          const tc = dto.tipoCambioDia != null && isFinite(Number(dto.tipoCambioDia)) ? Number(dto.tipoCambioDia) : null;
          if (moneda === 'USD') return ((tc ?? DEFAULT_USD_RATE).toFixed(4) as any);
          return (tc != null ? (tc.toFixed(4) as any) : null);
        })(),
      montoPen:
        ((): any => {
          const DEFAULT_USD_RATE = 3.7;
          if (moneda === 'PEN') return (montoSigned.toFixed(2) as any);
          const tc = dto.tipoCambioDia != null && isFinite(Number(dto.tipoCambioDia)) ? Number(dto.tipoCambioDia) : DEFAULT_USD_RATE;
          return ((montoSigned * tc).toFixed(2) as any);
        })(),
      pagoObjetivo:

        metodoPago === 'debito' && (concepto === 'pago_tarjeta' || concepto === 'bolsa') && (dto.pagoObjetivo === 'USD' || dto.pagoObjetivo === 'PEN')
          ? (dto.pagoObjetivo as any)
          : null,
      montoUsdAplicado:
        metodoPago === 'debito' && (concepto === 'pago_tarjeta' || concepto === 'bolsa') && dto.pagoObjetivo === 'USD'
          ? (Number(
              dto.montoUsdAplicado != null
                ? dto.montoUsdAplicado
                : (dto.moneda === 'PEN'
                    ? Number(dto.monto) / Number((dto.tipoCambioDia != null ? dto.tipoCambioDia : 3.7))
                    : Number(dto.monto))
            ).toFixed(2) as any)
          : null,
    });

    if (concepto === 'tipocambio') this.applyExchange(gasto, dto.tipoCambioDia);
    const saved = concepto === 'ingreso'
      ? await this.repo.manager.transaction(async (manager) => {
          const repo = manager.getRepository(Gasto);
          const ingreso = await repo.save(gasto);
          await this.syncIncomeItf(ingreso, repo);
          return ingreso;
        })
      : await this.repo.save(gasto, { transaction: false });

    // Auto-upsert de programación para gastos mensuales/recurrentes
    if (gasto.concepto === 'gastos_recurrentes') {
      try {
        const key = {
          userId,
          tipo: 'recurrente' as const,
          concepto: 'gastos_recurrentes',
          metodoPago,
          moneda,
          monto: Number(dto.monto).toFixed(2),
          tarjeta: dto.tarjeta ?? null,
          tarjetaPago: metodoPago === 'debito' ? (dto.tarjetaPago ?? null) : null,
        };

        const existing = await this.schedulesRepo.findOne({
          where: {
            userId: key.userId,
            tipo: key.tipo,
            concepto: key.concepto,
            metodoPago: key.metodoPago as any,
            moneda: key.moneda as any,
            monto: key.monto as any,
            tarjeta: key.tarjeta as any,
            tarjetaPago: key.tarjetaPago as any,
          },
        });

        if (!existing) {
          const sc = this.schedulesRepo.create({
            userId: key.userId,
            tipo: 'recurrente',
            concepto: key.concepto,
            metodoPago: key.metodoPago as any,
            moneda: key.moneda as any,
            monto: key.monto as any,
            nextDate: this.addMonth(dto.fecha),
            anchorDay: Number(dto.fecha.slice(8, 10)),
            lastDate: dto.fecha,
            remaining: null,
            tarjeta: key.tarjeta as any,
            tarjetaPago: key.tarjetaPago as any,
            active: true,
          });
          await this.schedulesRepo.save(sc);
        } else {
          existing.lastDate = dto.fecha;
          if (!existing.nextDate || existing.nextDate <= dto.fecha) {
            existing.anchorDay = existing.anchorDay || Number(dto.fecha.slice(8, 10));
            existing.nextDate = this.addMonth(dto.fecha, existing.anchorDay);
          }
          existing.active = true;
          await this.schedulesRepo.save(existing);
        }
      } catch {
        // No bloquear la creación del gasto si falla schedules
      }
    }

    return saved;
  }

  findAllByUser(userId: number) {
    return this.repo.find({ where: { userId }, order: { fecha: 'DESC', id: 'DESC' } });
  }

  private normalizeBudgetMonth(month?: string) {
    const value = String(month || '').trim();
    if (!/^\d{4}-\d{2}$/.test(value)) {
      throw new BadRequestException('Mes invalido. Usa formato YYYY-MM.');
    }
    return value;
  }

  private resolveBudgetUserId(userId: number, role: Role, targetUserId?: number) {
    if (role === 'admin' && targetUserId && Number.isFinite(targetUserId) && targetUserId > 0) {
      return targetUserId;
    }
    return userId;
  }

  findBolsaInvestments(userId: number, role: Role, targetUserId?: number) {
    const resolvedUserId = this.resolveBudgetUserId(userId, role, targetUserId);
    return this.bolsaRepo.find({ where: { userId: resolvedUserId }, order: { month: 'ASC' } });
  }

  async upsertBolsaInvestment(
    userId: number,
    role: Role,
    dto: UpsertBolsaInvestmentDto,
    targetUserId?: number,
  ) {
    const month = this.normalizeBudgetMonth(dto.month);
    const [year, monthNumber] = month.split('-').map(Number);
    const minimumDate = `${month}-01`;
    const nextMonthLastDate = new Date(Date.UTC(year, monthNumber + 1, 0));
    const maximumDate = nextMonthLastDate.toISOString().slice(0, 10);
    if (dto.date < minimumDate || dto.date > maximumDate) {
      throw new BadRequestException('La fecha debe estar en el mes indicado o, como maximo, en el mes siguiente.');
    }
    const resolvedUserId = this.resolveBudgetUserId(userId, role, targetUserId);
    const amount = Number(dto.amount);
    const hasPlatformAmounts = dto.hapiAmount !== undefined || dto.triiAmount !== undefined;
    const hapiAmount = hasPlatformAmounts ? Number(dto.hapiAmount || 0) : Number((amount * 0.7).toFixed(2));
    const triiAmount = hasPlatformAmounts ? Number(dto.triiAmount || 0) : Number((amount - hapiAmount).toFixed(2));
    const totalAmount = Number((hapiAmount + triiAmount).toFixed(2));
    let row = await this.bolsaRepo.findOne({ where: { userId: resolvedUserId, month } });
    if (!row) {
      row = this.bolsaRepo.create({
        userId: resolvedUserId,
        month,
        amount: totalAmount.toFixed(2),
        hapiAmount: hapiAmount.toFixed(2),
        triiAmount: triiAmount.toFixed(2),
        date: dto.date,
      });
    } else {
      row.amount = totalAmount.toFixed(2);
      row.hapiAmount = hapiAmount.toFixed(2);
      row.triiAmount = triiAmount.toFixed(2);
      row.date = dto.date;
    }
    return this.bolsaRepo.save(row);
  }

  async removeBolsaInvestment(userId: number, role: Role, monthValue: string, targetUserId?: number) {
    const month = this.normalizeBudgetMonth(monthValue);
    const resolvedUserId = this.resolveBudgetUserId(userId, role, targetUserId);
    const row = await this.bolsaRepo.findOne({ where: { userId: resolvedUserId, month } });
    if (!row) throw new NotFoundException('No se encontro el registro de Bolsa.');
    await this.bolsaRepo.remove(row);
    return { ok: true };
  }

  async getBudget(userId: number, role: Role, month: string, targetUserId?: number) {
    const budgetMonth = this.normalizeBudgetMonth(month);
    const budgetUserId = this.resolveBudgetUserId(userId, role, targetUserId);
    const row = await this.budgetsRepo.findOne({ where: { userId: budgetUserId, month: budgetMonth } });
    return {
      userId: budgetUserId,
      month: budgetMonth,
      amount: Number(row?.amount || 0),
    };
  }

  async upsertBudget(userId: number, role: Role, dto: UpsertGastoBudgetDto, targetUserId?: number) {
    const budgetMonth = this.normalizeBudgetMonth(dto.month);
    const budgetUserId = this.resolveBudgetUserId(userId, role, targetUserId ?? dto.userId);
    const amount = Math.max(0, Number(dto.amount) || 0);
    let row = await this.budgetsRepo.findOne({ where: { userId: budgetUserId, month: budgetMonth } });
    if (!row) {
      row = this.budgetsRepo.create({
        userId: budgetUserId,
        month: budgetMonth,
        amount: amount.toFixed(2),
      });
    } else {
      row.amount = amount.toFixed(2);
    }
    const saved = await this.budgetsRepo.save(row);
    return {
      userId: saved.userId,
      month: saved.month,
      amount: Number(saved.amount || 0),
    };
  }

  /** Admin */
  findAll() {
    return this.repo.find({ order: { userId: 'ASC', fecha: 'DESC', id: 'DESC' } });
  }

  private async getOrThrow(id: number) {
    const g = await this.repo.findOne({ where: { id } });
    if (!g) throw new NotFoundException('Gasto no encontrado');
    return g;
  }

  async findOneAuth(userId: number, role: Role, id: number) {
    const g = await this.getOrThrow(id);
    if (role !== 'admin' && g.userId !== userId) {
      throw new ForbiddenException('No autorizado');
    }
    return g;
  }

  async ajustarPago(userId: number, role: Role, id: number, ciclo: string, accion: string) {
    const g = await this.findOneAuth(userId, role, id);
    const cashback = g.metodoPago === 'credito' && g.concepto === 'cashback' && g.tarjeta
      && !/__REFUND__|devoluci[oó]n|reembols|refund/i.test(g.notas || '');
    if (!cashback && (g.metodoPago !== 'debito' || g.concepto !== 'pago_tarjeta' || !g.tarjetaPago)) {
      throw new BadRequestException('Selecciona un pago de tarjeta.');
    }
    if (typeof ciclo !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(ciclo)) {
      throw new BadRequestException('Ciclo inválido.');
    }
    if (cashback && (accion === 'mover' || accion === 'restaurar')) g.cicloOverride = null;
    if (accion === 'mover') {
      g.ajustePago = { ciclo };
    } else if (accion === 'restaurar') {
      const tipos = { ...g.ajustePago?.tipos };
      delete tipos[ciclo];
      g.ajustePago = Object.keys(tipos).length ? { tipos } : null;
    } else if (accion === 'normal' || accion === 'anticipado') {
      g.ajustePago = { ...g.ajustePago, tipos: { ...g.ajustePago?.tipos, [ciclo]: accion } };
    } else {
      throw new BadRequestException('Acción de pago inválida.');
    }
    return this.repo.save(g);
  }

  async setCicloOverride(userId: number, role: Role, id: number, cicloOverride: string | null) {
    const g = await this.findOneAuth(userId, role, id);
    if (g.metodoPago !== 'credito') {
      throw new BadRequestException('Solo las compras con crédito pertenecen a un ciclo de facturación.');
    }
    if (cicloOverride != null && !/^\d{4}-(0[1-9]|1[0-2])$/.test(cicloOverride)) {
      throw new BadRequestException('El ciclo debe tener el formato YYYY-MM.');
    }
    g.cicloOverride = cicloOverride ?? null;
    return this.repo.save(g);
  }

  // ——— Préstamos a clientes (movimientos de capital; ver prestamo-cliente.ts) ———
  private resolveDebitOwner(userId: number, role: Role, targetUserId?: number) {
    return role === 'admin' && targetUserId && targetUserId > 0 && Number.isInteger(targetUserId) ? targetUserId : userId;
  }

  async createDeudaManual(userId: number, role: Role, dto: CrearDeudaManualDto, targetUserId?: number) {
    this.assertValidDate(dto.fecha);
    const owner = this.resolveDebitOwner(userId, role, targetUserId);
    const totalCentavos = toMoneyCents(dto.monto);
    if (!Number.isSafeInteger(totalCentavos) || totalCentavos < 1) throw new BadRequestException('Ingresa un monto válido.');
    if (owner !== userId && !(await this.repo.manager.getRepository(User).existsBy({ id: owner }))) {
      throw new NotFoundException('Usuario destino no encontrado.');
    }
    return this.repo.save(this.repo.create({
      userId: owner, concepto: DEUDA_MANUAL, metodoPago: 'debito', moneda: dto.moneda, fecha: dto.fecha,
      monto: '0.00', montoPen: '0.00', deudaManual: { totalCentavos, pagos: [] },
    }));
  }

  async addPagoDeudaManual(userId: number, role: Role, id: number, dto: PagoDeudaManualDto) {
    this.assertValidDate(dto.fecha);
    return this.repo.manager.transaction(async (manager) => {
      const repo = manager.getRepository(Gasto);
      const row = await repo.findOne({ where: { id, concepto: DEUDA_MANUAL }, lock: { mode: 'pessimistic_write' } });
      if (!row?.deudaManual) throw new NotFoundException('Deuda no encontrada.');
      if (role !== 'admin' && row.userId !== userId) throw new ForbiddenException('No autorizado');
      if (dto.fecha < String(row.fecha).slice(0, 10)) throw new BadRequestException('El pago no puede ser anterior a la deuda.');
      const centavos = toMoneyCents(dto.monto);
      const pagado = row.deudaManual.pagos.reduce((sum, pago) => sum + pago.centavos, 0);
      if (!Number.isSafeInteger(centavos) || centavos < 1 || centavos > row.deudaManual.totalCentavos - pagado) {
        throw new BadRequestException('El pago debe ser mayor a cero y no superar la deuda pendiente.');
      }
      row.deudaManual.pagos.push({ centavos, fecha: dto.fecha });
      return repo.save(row);
    });
  }

  async removePagoDeudaManual(userId: number, role: Role, id: number, index: number) {
    if (!Number.isInteger(index) || index < 0) throw new BadRequestException('Índice de pago inválido.');
    return this.repo.manager.transaction(async (manager) => {
      const repo = manager.getRepository(Gasto);
      const row = await repo.findOne({ where: { id, concepto: DEUDA_MANUAL }, lock: { mode: 'pessimistic_write' } });
      if (!row?.deudaManual) throw new NotFoundException('Deuda no encontrada.');
      if (role !== 'admin' && row.userId !== userId) throw new ForbiddenException('No autorizado');
      if (index >= row.deudaManual.pagos.length) throw new NotFoundException('Pago no encontrado.');
      row.deudaManual.pagos.splice(index, 1);
      return repo.save(row);
    });
  }

  async removeDeudaManual(userId: number, role: Role, id: number) {
    return this.repo.manager.transaction(async (manager) => {
      const repo = manager.getRepository(Gasto);
      const row = await repo.findOne({ where: { id, concepto: DEUDA_MANUAL }, lock: { mode: 'pessimistic_write' } });
      if (!row?.deudaManual) throw new NotFoundException('Deuda no encontrada.');
      if (role !== 'admin' && row.userId !== userId) throw new ForbiddenException('No autorizado');
      row.deletedAt = new Date();
      await repo.save(row);
      return { ok: true };
    });
  }

  private limiteRecuperacion() {
    return new Date(Date.now() - DEUDA_RECUPERABLE_MS);
  }

  /** Papelera de D.Extra: deudas manuales y préstamos (con sus devoluciones). */
  async findDeudasEliminadas(userId: number, role: Role) {
    const rows = await this.repo.find({
      where: { deletedAt: MoreThan(this.limiteRecuperacion()), ...(role === 'admin' ? {} : { userId }) },
      withDeleted: true, relations: { user: true }, order: { deletedAt: 'DESC' },
    });
    const devuelto = new Map<number, number>();
    for (const row of rows) {
      if (row.concepto !== DEVOLUCION_PRESTAMO_CONCEPT || !row.prestamoId) continue;
      devuelto.set(row.prestamoId, (devuelto.get(row.prestamoId) ?? 0) + toMoneyCents(row.monto));
    }
    // Forma explícita: la relación de usuario incluye datos que no deben salir por la API.
    return rows.filter((row) => row.deletedAt && row.concepto !== DEVOLUCION_PRESTAMO_CONCEPT).map((row) => ({
      id: row.id, tipo: row.deudaManual ? 'deuda' : 'prestamo', persona: row.prestamoPersona ?? null,
      userId: row.userId, username: row.user?.username ?? null, moneda: row.moneda, fecha: row.fecha,
      totalCentavos: row.deudaManual?.totalCentavos ?? toMoneyCents(row.monto),
      pagadoCentavos: row.deudaManual
        ? row.deudaManual.pagos.reduce((sum, pago) => sum + pago.centavos, 0) : devuelto.get(row.id) ?? 0,
      expiraAt: new Date(row.deletedAt!.getTime() + DEUDA_RECUPERABLE_MS),
    }));
  }

  async restaurarDeuda(userId: number, role: Role, id: number) {
    return this.repo.manager.transaction(async (manager) => {
      const repo = manager.getRepository(Gasto);
      const row = await repo.findOne({
        where: { id, deletedAt: MoreThan(this.limiteRecuperacion()) },
        withDeleted: true, lock: { mode: 'pessimistic_write' },
      });
      if (!row || row.concepto === DEVOLUCION_PRESTAMO_CONCEPT) {
        throw new NotFoundException('La deuda o el préstamo no existe o ya venció el plazo de 24 horas para restaurarlo.');
      }
      if (role !== 'admin' && row.userId !== userId) throw new ForbiddenException('No autorizado');
      const devoluciones = row.deudaManual ? [] : await repo.find({
        where: { prestamoId: id, concepto: DEVOLUCION_PRESTAMO_CONCEPT }, withDeleted: true,
      });
      for (const item of [row, ...devoluciones]) item.deletedAt = null;
      await repo.save([row, ...devoluciones]);
      return row;
    });
  }

  async purgarDeudasEliminadas() {
    const vencidas = { deletedAt: LessThanOrEqual(this.limiteRecuperacion()) };
    // Un DELETE vacío también invalidaría la caché de la aplicación.
    if (!(await this.repo.exists({ where: vencidas, withDeleted: true }))) return;
    await this.repo.delete(vencidas);
  }

  private assertValidDate(fecha: string) {
    const d = new Date(`${fecha}T00:00:00Z`);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== fecha) {
      throw new BadRequestException('La fecha no es válida.');
    }
  }

  /** Mismas reglas que POST /gastos/prestamos-cliente: soles y un banco de la lista. */
  private assertPrestamoGenerico(moneda: string, tarjeta?: string | null) {
    if (moneda !== 'PEN') throw new BadRequestException('La moneda de los préstamos debe ser soles (PEN).');
    const banco = String(tarjeta || '').trim().toLowerCase();
    if (!(PRESTAMO_BANCOS as readonly string[]).includes(banco)) {
      throw new BadRequestException(`Elige el banco del préstamo: ${PRESTAMO_BANCOS.join(', ')}.`);
    }
  }

  private async assertPrestamoOwnerExists(ownerId: number) {
    const owner = await this.repo.manager.getRepository(User).findOne({ where: { id: ownerId }, select: { id: true } });
    if (!owner) throw new BadRequestException('El usuario destino no existe.');
  }

  private requirePrestamoPersona(value?: string) {
    const name = String(value || '').trim();
    if (!name || name.length > 80) throw new BadRequestException('Indica el nombre de la persona (máximo 80 caracteres).');
    return name;
  }

  async updatePrestamoPersona(userId: number, role: Role, id: number, value: string) {
    const loan = await this.findOneAuth(userId, role, id);
    if (loan.metodoPago !== 'debito' || loan.saleId || loan.scheduledChargeId || !isPrestamoClientePrincipal(loan.concepto)) {
      throw new NotFoundException('Préstamo no encontrado');
    }
    const prestamoPersona = this.requirePrestamoPersona(value);
    const result = await this.repo.update({ id, concepto: loan.concepto, userId: loan.userId }, { prestamoPersona });
    if (!result.affected) throw new NotFoundException('Préstamo no encontrado');
    return { id, prestamoPersona };
  }

  async createPrestamoCliente(userId: number, role: Role, dto: CreatePrestamoClienteDto, targetUserId?: number) {
    const persona = this.requirePrestamoPersona(dto.persona);
    const cents = toMoneyCents(dto.monto);
    if (!Number.isSafeInteger(cents) || cents < 1) throw new BadRequestException('Ingresa un monto válido.');
    this.assertValidDate(dto.fecha);
    const monto = (cents / 100).toFixed(2);
    const owner = this.resolveDebitOwner(userId, role, targetUserId);
    if (owner !== userId) await this.assertPrestamoOwnerExists(owner);
    return this.repo.save(this.repo.create({
      userId: owner,
      concepto: PRESTAMO_CLIENTE_CONCEPT,
      moneda: 'PEN',
      monto,
      montoPen: monto,
      fecha: dto.fecha,
      metodoPago: 'debito',
      tarjeta: dto.banco,
      notas: dto.notas?.trim() || null,
      prestamoPersona: persona,
    }));
  }

  async addDevolucionPrestamo(userId: number, role: Role, prestamoId: number, dto: CreateDevolucionPrestamoDto) {
    const cents = toMoneyCents(dto.monto);
    if (!Number.isSafeInteger(cents) || cents < 1) throw new BadRequestException('Ingresa un monto válido.');
    this.assertValidDate(dto.fecha);
    return this.repo.manager.transaction(async (manager) => {
      const repo = manager.getRepository(Gasto);
      const loan = await repo.findOne({ where: { id: prestamoId }, lock: { mode: 'pessimistic_write' } });
      if (!loan || loan.metodoPago !== 'debito' || loan.saleId || loan.scheduledChargeId || !isPrestamoClientePrincipal(loan.concepto)) {
        throw new NotFoundException('Préstamo no encontrado');
      }
      if (role !== 'admin' && loan.userId !== userId) throw new ForbiddenException('No autorizado');
      if (loan.fecha && dto.fecha < String(loan.fecha).slice(0, 10)) {
        throw new BadRequestException('La devolución no puede tener fecha anterior al préstamo.');
      }
      const returned = (await repo.find({ where: { prestamoId, concepto: DEVOLUCION_PRESTAMO_CONCEPT } }))
        .reduce((sum, row) => sum + toMoneyCents(row.monto), 0);
      const remaining = toMoneyCents(loan.monto) - returned;
      if (cents > remaining) throw new BadRequestException('La devolución supera el saldo pendiente del préstamo.');
      const monto = (cents / 100).toFixed(2);
      const rate = loan.moneda === 'USD' ? Number(loan.tasaUsdPen) || 3.7 : 1;
      return repo.save(repo.create({
        userId: loan.userId,
        concepto: DEVOLUCION_PRESTAMO_CONCEPT,
        moneda: loan.moneda,
        monto,
        montoPen: ((cents / 100) * rate).toFixed(2),
        tasaUsdPen: loan.moneda === 'USD' ? rate.toFixed(4) : null,
        fecha: dto.fecha,
        metodoPago: 'debito',
        tarjeta: dto.banco,
        prestamoId,
        prestamoPersona: loan.prestamoPersona ?? null,
      }));
    });
  }

  async removeDevolucionPrestamo(userId: number, role: Role, id: number) {
    return this.repo.manager.transaction(async (manager) => {
      const repo = manager.getRepository(Gasto);
      const row = await repo.findOne({ where: { id } });
      if (!row || row.concepto !== DEVOLUCION_PRESTAMO_CONCEPT || !row.prestamoId) throw new NotFoundException('Devolución no encontrada');
      if (role !== 'admin' && row.userId !== userId) throw new ForbiddenException('No autorizado');
      // Serializa con altas de devoluciones del mismo préstamo.
      await repo.findOne({ where: { id: row.prestamoId }, lock: { mode: 'pessimistic_write' } });
      await repo.remove(row);
      return { ok: true };
    });
  }

  async removePrestamoCliente(userId: number, role: Role, id: number) {
    return this.repo.manager.transaction(async (manager) => {
      const repo = manager.getRepository(Gasto);
      const loan = await repo.findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
      if (!loan || loan.metodoPago !== 'debito' || loan.saleId || loan.scheduledChargeId || !isPrestamoClientePrincipal(loan.concepto)) {
        throw new NotFoundException('Préstamo no encontrado');
      }
      if (role !== 'admin' && loan.userId !== userId) throw new ForbiddenException('No autorizado');
      // Van juntos a la papelera: una devolución sin su préstamo seguiría sumando al banco.
      const rows = [loan, ...await repo.find({ where: { prestamoId: id, concepto: DEVOLUCION_PRESTAMO_CONCEPT } })];
      const deletedAt = new Date();
      for (const row of rows) row.deletedAt = deletedAt;
      await repo.save(rows);
      return { ok: true };
    });
  }

  async archivePrestamoCliente(userId: number, role: Role, id: number) {
    return this.repo.manager.transaction(async (manager) => {
      const repo = manager.getRepository(Gasto);
      const loan = await repo.findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
      if (!loan || loan.metodoPago !== 'debito' || loan.saleId || loan.scheduledChargeId || !isPrestamoClientePrincipal(loan.concepto)) {
        throw new NotFoundException('Préstamo no encontrado');
      }
      if (role !== 'admin' && loan.userId !== userId) throw new ForbiddenException('No autorizado');
      if (loan.prestamoArchivadoAt) return { id, prestamoArchivadoAt: loan.prestamoArchivadoAt };

      const prestamoArchivadoAt = new Date();
      await repo.update({ id }, { prestamoArchivadoAt });
      return { id, prestamoArchivadoAt };
    });
  }

  async update(userId: number, role: Role, id: number, dto: UpdateGastoDto) {
    return this.repo.manager.transaction((manager) => this.updateGasto(manager.getRepository(Gasto), userId, role, id, dto));
  }

  private async updateGasto(repo: Repository<Gasto>, userId: number, role: Role, id: number, dto: UpdateGastoDto) {
    const g = await repo.findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
    if (!g) throw new NotFoundException('Gasto no encontrado');
    if (role !== 'admin' && g.userId !== userId) {
      throw new ForbiddenException('No autorizado');
    }
    if (g.saleId) throw new BadRequestException('Este ingreso está vinculado a una venta. Edítalo desde la venta.');
    if (g.itfIngresoId) throw new BadRequestException('El ITF automático se modifica desde su ingreso.');
    if (g.deudaManual || normConcept(dto.concepto) === DEUDA_MANUAL) throw new BadRequestException('Gestiona las deudas desde D.Extra.');
    if (g.concepto === LOAN_PAYMENT_CONCEPT && g.scheduledChargeId) throw new BadRequestException('Esta cuota forma parte del historial del préstamo.');
    if (g.metodoPago === 'debito' && g.concepto === DEVOLUCION_PRESTAMO_CONCEPT) throw new BadRequestException('Las devoluciones de préstamos se gestionan desde D.Extra.');
    const wasIncome = g.concepto === 'ingreso';
    const originalConcepto = normConcept(g.concepto);
    const originalMetodo = g.metodoPago;
    const wasLoan = g.metodoPago === 'debito' && isPrestamoClientePrincipal(g.concepto);
    const isLoan = (dto.metodoPago ?? g.metodoPago) === 'debito' && isPrestamoClientePrincipal(dto.concepto ?? g.concepto);
    const prestamoPersona = isLoan ? this.requirePrestamoPersona(dto.prestamoPersona ?? g.prestamoPersona ?? undefined) : null;

    // Dejar de ser préstamo con devoluciones las dejaría huérfanas (siguen sumando al banco y no se pueden anular).
    if (wasLoan && !isLoan) {
      const returns = await repo.count({ where: { prestamoId: id, concepto: DEVOLUCION_PRESTAMO_CONCEPT } });
      if (returns > 0) {
        throw new BadRequestException('Anula primero las devoluciones registradas de este préstamo desde D.Extra.');
      }
    }
    if (isLoan && !wasLoan && g.scheduledChargeId) {
      throw new BadRequestException('Un cargo programado no puede convertirse en préstamo.');
    }
    // Solo se exige al convertir o al cambiar moneda/banco: los préstamos antiguos se editan sin bloquearse.
    if (isLoan && (!wasLoan || (dto.moneda !== undefined && dto.moneda !== g.moneda) || (dto.tarjeta !== undefined && dto.tarjeta !== g.tarjeta))) {
      this.assertPrestamoGenerico(dto.moneda ?? g.moneda, dto.tarjeta !== undefined ? dto.tarjeta : g.tarjeta);
    }
    if (isLoan) {
      const cents = toMoneyCents(dto.monto ?? g.monto);
      if (!Number.isSafeInteger(cents) || cents < 1) throw new BadRequestException('Ingresa un monto válido.');
      if (dto.fecha !== undefined) this.assertValidDate(dto.fecha);
      if (dto.fecha !== undefined && wasLoan) {
        const returns = await repo.find({ where: { prestamoId: id, concepto: DEVOLUCION_PRESTAMO_CONCEPT } });
        const firstReturn = returns.map((row) => String(row.fecha).slice(0, 10)).sort()[0];
        if (firstReturn && dto.fecha > firstReturn) {
          throw new BadRequestException('La fecha del préstamo no puede ser posterior a sus devoluciones.');
        }
      }
      const currency = dto.moneda ?? g.moneda;
      if (!wasLoan || cents !== toMoneyCents(g.monto) || currency !== g.moneda) {
        const payments = await repo.find({ where: { prestamoId: id, concepto: DEVOLUCION_PRESTAMO_CONCEPT } });
        if (payments.some((payment) => payment.moneda !== currency)) {
          throw new BadRequestException('La moneda debe coincidir con la de las devoluciones registradas.');
        }
        if (payments.reduce((sum, payment) => sum + toMoneyCents(payment.monto), 0) > cents) {
          throw new BadRequestException('El monto del préstamo no puede ser menor que lo devuelto.');
        }
      }
    }

    if (isLoan) g.concepto = PRESTAMO_CLIENTE_CONCEPT;
    else if (dto.concepto !== undefined) g.concepto = normConcept(dto.concepto);
    if (dto.detalleGusto !== undefined && dto.notas === undefined) {
      g.notas = dto.detalleGusto ?? null;
    }
    if (dto.cuotasMeses !== undefined) g.cuotasMeses = dto.cuotasMeses ?? null;
    if (dto.monto !== undefined) g.monto = Number(dto.monto).toFixed(2);
    if (dto.fecha !== undefined) g.fecha = dto.fecha;

    if (dto.metodoPago !== undefined) g.metodoPago = dto.metodoPago === 'credito' ? ('credito' as any) : ('debito' as any);

    if (dto.moneda !== undefined) {
      g.moneda = dto.moneda === 'USD' ? ('USD' as any) : ('PEN' as any);
    }

    if (!isLoan && (normConcept(g.concepto) !== originalConcepto || g.metodoPago !== originalMetodo)) {
      if (!(await this.isConceptAllowed(g.concepto, g.metodoPago, g.userId))) {
        throw new BadRequestException(`Concepto no permitido para ${g.metodoPago}`);
      }
    }

    if (dto.tarjeta !== undefined && dto.tarjeta !== g.tarjeta) g.tarjeta = isLoan ? String(dto.tarjeta).trim().toLowerCase() : dto.tarjeta ?? null;

    if (g.concepto !== 'cashback' && (g.concepto !== 'pago_tarjeta' || g.metodoPago !== 'debito' ||
        (dto.tarjetaPago !== undefined && dto.tarjetaPago !== g.tarjetaPago))) {
      g.ajustePago = null;
    }
    if (g.concepto === 'pago_tarjeta' && g.metodoPago === 'debito') {
      if (dto.tarjetaPago !== undefined) g.tarjetaPago = dto.tarjetaPago ?? null;
    } else {
      g.tarjetaPago = null;
    }

    if (dto.notas !== undefined) g.notas = dto.notas ?? null;

    if (!isLoan) await validarVinculos(repo.manager, dto);
    if (dto.clasificacionFinanciera !== undefined) g.clasificacionFinanciera = dto.clasificacionFinanciera || null;
    if (dto.ventaVinculadaId !== undefined) g.ventaVinculadaId = dto.ventaVinculadaId || null;
    if (dto.productoVinculadoId !== undefined) g.productoVinculadoId = dto.productoVinculadoId || null;

    if (dto.tipoCambioDia !== undefined) {
      g.tasaUsdPen = Number(dto.tipoCambioDia).toFixed(4) as any;
    }
    if (dto.pagoObjetivo !== undefined) {
      g.pagoObjetivo = dto.pagoObjetivo;
    }
    if (dto.montoUsdAplicado !== undefined) {
      g.montoUsdAplicado = Number(dto.montoUsdAplicado).toFixed(2) as any;
    }
    if (isLoan) {
      g.prestamoPersona = prestamoPersona;
      g.clasificacionFinanciera = null;
      g.ventaVinculadaId = null;
      g.productoVinculadoId = null;
      g.pagoObjetivo = null;
      g.montoUsdAplicado = null;
      g.cuotasMeses = null;
    } else if (wasLoan) {
      g.prestamoPersona = null;
      g.prestamoArchivadoAt = null;
    }

    // Si el concepto es cashback, forzamos monto negativo
    if (g.concepto === 'cashback' && dto.monto !== undefined) {
      g.monto = (-Math.abs(Number(dto.monto))).toFixed(2);
    } else if (dto.monto !== undefined) {
      g.monto = Number(dto.monto).toFixed(2);
    }

    if (dto.monto !== undefined || dto.moneda !== undefined || dto.tipoCambioDia !== undefined) {
      const rate = Number(g.tasaUsdPen || 3.7);
      g.montoPen = (g.moneda === 'USD' ? Number(g.monto) * rate : Number(g.monto)).toFixed(2) as any;
    }

    if (g.concepto === 'tipocambio') {
      this.applyExchange(g, dto.tipoCambioDia === undefined && originalConcepto === 'tipocambio' ? g.tasaUsdPen : dto.tipoCambioDia);
    } else if (originalConcepto === 'tipocambio' && g.concepto !== 'pago_tarjeta') {
      g.pagoObjetivo = null;
      g.montoUsdAplicado = null;
      if (g.moneda === 'PEN') g.tasaUsdPen = null;
    }

    const nextCantidad500 = isLoan ? null : dto.cantidad500 !== undefined ? dto.cantidad500 : g.cantidad500;
    const nextDestinatario500 = dto.destinatario500 !== undefined ? dto.destinatario500 : g.destinatario500;
    g.cantidad500 = this.validateCantidad500(
      g.concepto, g.metodoPago, g.moneda, Number(g.monto),
      nextCantidad500, nextCantidad500 == null ? null : nextDestinatario500,
    );
    g.destinatario500 = g.cantidad500 ? nextDestinatario500 : null;

    const saved = await repo.save(g);
    if (wasIncome || g.concepto === 'ingreso') await this.syncIncomeItf(saved, repo);
    return saved;
  }

  async remove(userId: number, role: Role, id: number) {
    const g = await this.getOrThrow(id);
    if (role !== 'admin' && g.userId !== userId) throw new ForbiddenException('No autorizado');
    if (g.saleId) throw new BadRequestException('Este ingreso está vinculado a una venta. Elimina la venta para borrar sus cobros.');
    if (g.itfIngresoId) throw new BadRequestException('El ITF automático se elimina junto con su ingreso.');
    if (g.deudaManual) throw new BadRequestException('La deuda y sus pagos se registran en D.Extra.');
    if (g.concepto === LOAN_PAYMENT_CONCEPT && g.scheduledChargeId) throw new BadRequestException('Esta cuota forma parte del historial del préstamo.');
    if (g.metodoPago === 'debito' && isPrestamoClienteConcept(g.concepto)) throw new BadRequestException('Los préstamos se gestionan desde D.Extra.');
    if (g.concepto === 'gastos_recurrentes' || g.concepto === 'gastos_mensuales') {
      const query = this.schedulesRepo
        .createQueryBuilder('schedule')
        .where('schedule.userId = :targetUserId', { targetUserId: g.userId })
        .andWhere('schedule.tipo = :tipo', { tipo: 'recurrente' })
        .andWhere('schedule.metodoPago = :metodoPago', { metodoPago: g.metodoPago })
        .andWhere('schedule.moneda = :moneda', { moneda: g.moneda })
        .andWhere('schedule.monto = :monto', { monto: Number(g.monto).toFixed(2) })
        .andWhere('schedule.lastDate = :lastDate', { lastDate: g.fecha });

      if (g.metodoPago === 'credito') {
        if (g.tarjeta) query.andWhere('schedule.tarjeta = :tarjeta', { tarjeta: g.tarjeta });
        else query.andWhere('schedule.tarjeta IS NULL');
      }

      const schedules = await query.getMany();
      if (schedules.length) await this.schedulesRepo.remove(schedules);
    }
    if (g.concepto === 'ingreso') {
      await this.repo.manager.transaction(async (manager) => {
        const repo = manager.getRepository(Gasto);
        const linkedItf = await repo.findOne({ where: { itfIngresoId: g.id } });
        if (linkedItf) await repo.remove(linkedItf);
        await repo.remove(g);
      });
    } else {
      await this.repo.remove(g, { transaction: false });
    }
    return { ok: true };
  }
}


