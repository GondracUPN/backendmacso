import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Not, IsNull, Repository } from 'typeorm';
import { User } from '../auth/entities/user.entity';
import { Gasto } from '../gastos/entities/gasto.entity';
import { Wallet } from '../wallet/wallet.entity';
import { CreateLoanDto, LoanDto, PayLoanDto } from './dto/loan.dto';
import { estimateLoanPayment, loanInstallment, LOAN_PAYMENT_CONCEPT } from './loan-payment';
import { addMonth } from './month-date';
import { LoanTerms, ScheduledCharge } from './scheduled-charge.entity';

const asMoney = (value: number) => value.toFixed(2);

function validDate(value: string): boolean {
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

@Injectable()
export class LoansService {
  constructor(@InjectRepository(ScheduledCharge) private readonly schedules: Repository<ScheduledCharge>) {}

  async list(userId: number) {
    const loans = await this.schedules.find({
      where: { userId, loanKey: Not(IsNull()) },
      order: { active: 'DESC', id: 'DESC' },
    });
    if (!loans.length) return [];
    const payments = await this.schedules.manager.getRepository(Gasto).find({
      where: { userId, scheduledChargeId: In(loans.map(({ id }) => id)) },
      order: { scheduledPeriod: 'ASC' },
    });
    const history = new Map<number, Gasto[]>();
    for (const expense of payments) {
      const id = expense.scheduledChargeId!;
      const rows = history.get(id) ?? [];
      rows.push(expense);
      history.set(id, rows);
    }

    return loans.map((loan) => {
      const terms = loan.loanTerms!;
      const remaining = loan.remaining ?? 0;
      const paidCount = terms.months - remaining;
      let dueDate = loan.nextDate;
      const upcoming = Array.from({ length: remaining }, (_, index) => {
        const item = { dueDate, amount: loanInstallment(terms, paidCount + index + 1) };
        dueDate = addMonth(dueDate, loan.anchorDay!);
        return item;
      });
      return {
        id: loan.id,
        ...terms,
        currency: loan.moneda,
        day: loan.anchorDay,
        nextMonth: loan.nextDate.slice(0, 7),
        upcoming,
        payments: (history.get(loan.id) ?? []).map((expense) => ({
          id: expense.id,
          period: expense.scheduledPeriod!.slice(0, 7),
          paidDate: expense.fecha,
          amount: Number(expense.monto),
        })),
      };
    });
  }

  async create(userId: number, dto: CreateLoanDto) {
    return this.schedules.manager.transaction(async (manager) => {
      const repo = manager.getRepository(ScheduledCharge);
      // Serializa reintentos de alta antes de acreditar el desembolso.
      await manager.query('SELECT pg_advisory_xact_lock(714025, $1::int)', [userId]);
      const existing = await repo.findOneBy({ userId, loanKey: dto.requestKey });
      if (existing) return { id: existing.id };
      if (!await manager.exists(User, { where: { id: userId } })) throw new NotFoundException('Usuario no encontrado.');

      const loan = repo.create({
        userId, loanKey: dto.requestKey, tipo: 'cuotas', metodoPago: 'debito',
        concepto: LOAN_PAYMENT_CONCEPT, tarjeta: 'efectivo', lastDate: null,
      });
      this.applyTerms(loan, dto);
      const saved = await repo.save(loan);
      await this.changeCash(manager, userId, dto.currency, dto.principal);
      return { id: saved.id };
    });
  }

  async update(userId: number, id: number, dto: LoanDto) {
    return this.schedules.manager.transaction(async (manager) => {
      const loan = await this.lockLoan(manager, userId, id);
      const previousPrincipal = loan.loanTerms!.principal;
      const previousCurrency = loan.moneda;
      if (loan.lastDate && dto.currency !== previousCurrency) {
        throw new BadRequestException('La moneda queda fija después de registrar la primera cuota.');
      }
      this.applyTerms(loan, dto);
      await manager.save(loan);
      if (previousCurrency === dto.currency) {
        const difference = Math.round(dto.principal * 100) - Math.round(previousPrincipal * 100);
        if (difference) await this.changeCash(manager, userId, dto.currency, difference / 100);
      } else {
        await this.changeCash(manager, userId, previousCurrency, -previousPrincipal);
        await this.changeCash(manager, userId, dto.currency, dto.principal);
      }
      return { id };
    });
  }

  async pay(userId: number, id: number, dto: PayLoanDto) {
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' });
    if (!validDate(dto.dueDate) || !validDate(dto.paidDate) || dto.paidDate > today) {
      throw new BadRequestException('Indica una fecha de pago válida hasta hoy.');
    }
    return this.schedules.manager.transaction(async (manager) => {
      const loan = await this.lockLoan(manager, userId, id);
      const expenses = manager.getRepository(Gasto);
      const scheduledPeriod = `${dto.dueDate.slice(0, 7)}-01`;
      const existing = await expenses.findOneBy({ userId, scheduledChargeId: id, scheduledPeriod });
      if (existing) return { id: existing.id };
      if (!loan.active || !loan.remaining || loan.nextDate !== dto.dueDate || Number(loan.monto) !== dto.expectedAmount) {
        throw new ConflictException('La próxima cuota cambió. Actualiza el cronograma.');
      }

      const expense = await expenses.save(expenses.create({
        userId, scheduledChargeId: id, scheduledPeriod, concepto: LOAN_PAYMENT_CONCEPT,
        metodoPago: 'debito', tarjeta: dto.banco ?? 'efectivo', moneda: loan.moneda,
        monto: loan.monto, montoPen: loan.moneda === 'PEN' ? loan.monto : null,
        fecha: dto.paidDate, notas: loan.loanTerms!.name,
      }));
      loan.lastDate = loan.nextDate;
      loan.nextDate = addMonth(loan.nextDate, loan.anchorDay!);
      loan.remaining -= 1;
      loan.active = loan.remaining > 0;
      if (loan.active) loan.monto = asMoney(loanInstallment(loan.loanTerms!, loan.loanTerms!.months - loan.remaining + 1));
      await manager.save(loan);
      return { id: expense.id };
    });
  }

  private applyTerms(loan: ScheduledCharge, dto: LoanDto) {
    const monthStart = `${dto.nextMonth}-01`;
    if (!validDate(monthStart) || Number(dto.nextMonth.slice(0, 4)) < 1900 || Number(dto.nextMonth.slice(0, 4)) > 9900) {
      throw new BadRequestException('Indica un mes válido para la próxima cuota.');
    }
    const paidCount = loan.loanTerms ? loan.loanTerms.months - (loan.remaining ?? 0) : 0;
    if (dto.months < paidCount || (loan.lastDate && dto.nextMonth <= loan.lastDate.slice(0, 7))) {
      throw new BadRequestException('El nuevo cronograma debe respetar las cuotas ya registradas.');
    }
    const terms = {
      name: dto.name.trim(), principal: dto.principal, tea: dto.tea,
      months: dto.months, customPayment: dto.customPayment ?? null,
    } satisfies LoanTerms;
    if (terms.customPayment == null && estimateLoanPayment(terms.principal, terms.tea, terms.months) < 0.01) {
      throw new BadRequestException('La cuota estimada es menor a un céntimo. Ajusta el plazo o registra una cuota pactada.');
    }
    const remaining = terms.months - paidCount;
    const [year, month] = dto.nextMonth.split('-').map(Number);
    const effectiveDay = Math.min(dto.day, new Date(Date.UTC(year, month, 0)).getUTCDate());
    Object.assign(loan, {
      loanTerms: terms, moneda: dto.currency, anchorDay: dto.day, remaining,
      active: remaining > 0, nextDate: `${dto.nextMonth}-${String(effectiveDay).padStart(2, '0')}`,
      monto: asMoney(loanInstallment(terms, Math.min(paidCount + 1, terms.months))),
    });
  }

  private async lockLoan(manager: EntityManager, userId: number, id: number) {
    const loan = await manager.findOne(ScheduledCharge, {
      where: { userId, id, loanKey: Not(IsNull()) }, lock: { mode: 'pessimistic_write' },
    });
    if (!loan) throw new NotFoundException('Préstamo no encontrado.');
    return loan;
  }

  private async changeCash(manager: EntityManager, userId: number, currency: 'PEN' | 'USD', amount: number) {
    const repo = manager.getRepository(Wallet);
    await repo.createQueryBuilder().insert().values({ userId }).orIgnore().execute();
    const column = currency === 'PEN' ? 'efectivoPen' : 'efectivoUsd';
    await repo.createQueryBuilder().update().set({ [column]: () => `"${column}" + CAST(:amount AS numeric)` })
      .where({ userId }).setParameter('amount', asMoney(amount)).execute();
  }
}
