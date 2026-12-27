import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Card, CardBillingCycle } from './card.entity';
import { Gasto } from '../gastos/entities/gasto.entity';
import { Role } from '../auth/entities/user.entity';
import { ConfigService } from '@nestjs/config';
import { CatalogService } from '../catalog/catalog.service';

const normalizeConcept = (value: string) =>
  String(value || '').trim().toLowerCase().replace(/\s+/g, '_');

const normalizeCategory = (value: unknown) => {
  const category = String(value || '').trim().toLowerCase();
  return ['life', 'income', 'investment', 'shipping', 'debt', 'card_payment', 'other'].includes(category)
    ? category
    : 'life';
};

@Injectable()
export class CardsService {
  constructor(
    @InjectRepository(Card) private readonly repo: Repository<Card>,
    @InjectRepository(Gasto) private readonly gastosRepo: Repository<Gasto>,
    private readonly cfg: ConfigService,
    private readonly catalogService: CatalogService,
  ) {}

  findMine(userId: number) {
    return this.repo.find({ where: { userId }, order: { orden: { direction: 'ASC', nulls: 'LAST' }, id: 'ASC' } });
  }

  async saveOrder(userId: number, ids: unknown) {
    const valid = Array.isArray(ids) && ids.length > 0
      && ids.every((id) => Number.isInteger(id)) && new Set(ids).size === ids.length;
    const owned = valid ? new Set((await this.findMine(userId)).map((card) => card.id)) : new Set<number>();
    if (!valid || !ids.every((id) => owned.has(id))) {
      throw new BadRequestException('El orden de las tarjetas no es válido.');
    }
    // Una sola sentencia: las tarjetas que no vengan en la lista quedan al final.
    await this.repo.createQueryBuilder()
      .update(Card)
      .set({ orden: () => 'array_position(CAST(:ids AS int[]), id)' })
      .where('user_id = :userId')
      .setParameters({ userId, ids })
      .execute();
    return { ids };
  }

  findAllByUser(userId: number) {
    return this.findMine(userId);
  }

  getCardTypes() {
    return [
      { tipo: 'interbank', label: 'Interbank' },
      { tipo: 'bcp_amex', label: 'BCP Amex' },
      { tipo: 'bcp_visa', label: 'BCP Visa' },
      { tipo: 'visa_qore', label: 'Visa Qore' },
      { tipo: 'bbva', label: 'BBVA' },
      { tipo: 'io', label: 'IO' },
      { tipo: 'saga', label: 'Saga' },
    ];
  }

  async create(
    userId: number,
    tipo: string,
    creditLine: number,
    opts?: { creditLinePen?: number; creditLineUsd?: number },
  ) {
    const c = this.repo.create({
      userId,
      tipo,
      creditLine: (Number(creditLine) || 0).toFixed(2),
      creditLinePen:
        opts?.creditLinePen != null ? (Number(opts.creditLinePen) || 0).toFixed(2) : null,
      creditLineUsd:
        opts?.creditLineUsd != null ? (Number(opts.creditLineUsd) || 0).toFixed(2) : null,
    });
    return this.repo.save(c);
  }

  async update(
    userId: number,
    role: Role,
    id: number,
    creditLine: number,
    opts?: { creditLinePen?: number; creditLineUsd?: number },
  ) {
    const c = await this.repo.findOne({ where: { id } });
    if (!c) return null;
    if (role !== 'admin' && c.userId !== userId) {
      throw new ForbiddenException('No autorizado');
    }
    const changes: Partial<Card> = { creditLine: (Number(creditLine) || 0).toFixed(2) };
    if (opts?.creditLinePen !== undefined)
      changes.creditLinePen = (Number(opts.creditLinePen) || 0).toFixed(2);
    if (opts?.creditLineUsd !== undefined)
      changes.creditLineUsd = (Number(opts.creditLineUsd) || 0).toFixed(2);
    await this.repo.update(id, changes);
    return { ...c, ...changes };
  }

  async saveBillingCycle(userId: number, role: Role, id: number, month: string, input: CardBillingCycle) {
    const { from, to, due } = input ?? {};
    const validDate = (value: unknown): value is string => {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      const date = new Date(`${value}T00:00:00Z`);
      return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
    };
    if (!validDate(from) || !validDate(to) || !validDate(due) || from > to || to >= due || due.slice(0, 7) !== month) {
      throw new BadRequestException('Revisa el período y el vencimiento del mes de pago.');
    }
    const cycle: CardBillingCycle = { from, to, due };
    const result = await this.repo.createQueryBuilder()
      .update(Card)
      .set({ billingCycles: () =>
        'billing_cycles || jsonb_build_object(CAST(:month AS text), CAST(:cycle AS jsonb))',
      })
      .where('id = :id', { id })
      .andWhere(role === 'admin' ? '1 = 1' : 'user_id = :userId', { userId })
      .setParameters({ month, cycle: JSON.stringify(cycle) })
      .returning('billing_cycles')
      .execute();
    if (!result.affected) throw new NotFoundException('No se encontró la tarjeta.');
    return { id, billingCycles: result.raw[0].billing_cycles };
  }

  async remove(userId: number, role: Role, id: number) {
    const c = await this.repo.findOne({ where: { id } });
    if (!c) return null;
    if (role !== 'admin' && c.userId !== userId) {
      throw new ForbiddenException('No autorizado');
    }
    await this.repo.remove(c);
    return { ok: true };
  }

  // Resumen por tarjeta en S/
  async getSummary(userId: number) {
    const [cards, gastos, concepts] = await Promise.all([
      this.findAllByUser(userId),
      this.gastosRepo
      .createQueryBuilder('g')
      .select([
        'g.id',
        'g.concepto',
        'g.metodoPago',
        'g.moneda',
        'g.monto',
        'g.fecha',
        'g.tarjeta',
        'g.tarjetaPago',
        'g.pagoObjetivo',
        'g.montoUsdAplicado',
        'g.tasaUsdPen',
      ])
      .where('g.userId = :uid', { uid: userId })
      .andWhere(
        `(
          (g.metodoPago = 'credito' AND g.tarjeta IS NOT NULL)
          OR
          (g.metodoPago = 'debito' AND LOWER(g.concepto) = 'pago_tarjeta' AND g.tarjetaPago IS NOT NULL)
        )`,
        {},
      )
      .orderBy('g.fecha', 'ASC')
      .getMany(),
      this.catalogService.listExpenseConcepts(userId).catch(() => []),
    ]);
    if (!cards.length) return [];

    const USD_PEN_RATE = 3.7;
    const conceptCategories = new Map<string, string>();
    try {

      for (const concept of concepts || []) {
        conceptCategories.set(normalizeConcept(concept.value), normalizeCategory(concept.metadata?.category));
      }
    } catch {
      // Si falla el catalogo, se mantiene el comportamiento base por concepto.
    }

    const usedPen = new Map<string, number>();
    const usedUsd = new Map<string, number>();
    const addPen = (k: string, v: number) => usedPen.set(k, (usedPen.get(k) || 0) + v);
    const addUsd = (k: string, v: number) => usedUsd.set(k, (usedUsd.get(k) || 0) + v);

    for (const g of gastos) {
      const c = normalizeConcept(g.concepto || '');
      const category = conceptCategories.get(c);
      if (g.metodoPago === 'credito') {
        if (c !== 'ingreso' && category !== 'income') {
          if (g.moneda === 'USD') addUsd(g.tarjeta!, Number(g.monto || 0));
          else addPen(g.tarjeta!, Number(g.monto || 0));
        } else {
          if (g.moneda === 'USD') addUsd(g.tarjeta!, -Number(g.monto || 0));
          else addPen(g.tarjeta!, -Number(g.monto || 0));
        }
        continue;
      }
      if (g.metodoPago === 'debito' && c === 'pago_tarjeta') {
        const key = g.tarjetaPago!;
        const go: any = g as any;
        const tc = (() => {
          const t = Number(go.tasaUsdPen);
          if (isFinite(t) && t > 0) return t;
          const musd = Number(go.montoUsdAplicado);
          const m = Number(g.monto);
          if (isFinite(musd) && musd > 0) {
            const t2 = m / musd;
            if (isFinite(t2) && t2 > 0) return t2;
          }
          return USD_PEN_RATE;
        })();
        const explicitUSD = go.pagoObjetivo === 'USD';
        const explicitPEN = go.pagoObjetivo === 'PEN';
        const targetUsd = explicitUSD || go.montoUsdAplicado != null || g.moneda === 'USD' || !explicitPEN;

        // Allow negative usage when paying more than current debt.
        if (targetUsd) {
          const usdPay = g.moneda === 'USD' ? Number(g.monto) : Number(g.monto) / tc;
          addUsd(key, -usdPay);
          // If payment was in PEN pero dirigido a USD, no movemos PEN: todo va a bucket USD.
        } else {
          const penPay = g.moneda === 'PEN' ? Number(g.monto) : Number(g.monto) * tc;
          addPen(key, -penPay);
        }
      }
    }

    return cards.map((c) => {
      const lineLegacy = Number(c.creditLine || 0);
      const linePen = Number(c.creditLinePen || 0);
      const lineUsd = Number(c.creditLineUsd || 0);
      const line = lineLegacy > 0 ? lineLegacy : linePen + lineUsd * USD_PEN_RATE;
      const uPen = Number(usedPen.get(c.tipo) || 0);
      const uUsd = Number(usedUsd.get(c.tipo) || 0);
      const used = uPen + uUsd * USD_PEN_RATE;
      const available = line - used;
      return {
        id: c.id,
        tipo: c.tipo,
        creditLine: +line.toFixed(2),
        used: +used.toFixed(2),
        available: +available.toFixed(2),
        usedPen: +uPen.toFixed(2),
        usedUsd: +uUsd.toFixed(2),
        billingCycles: c.billingCycles,
        orden: c.orden ?? null,
      };
    });
  }
}
