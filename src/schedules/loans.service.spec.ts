import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { PayLoanDto } from './dto/loan.dto';
import { LoansService } from './loans.service';

const payment = { dueDate: '2026-01-28', paidDate: '2026-01-20', expectedAmount: 100 };

function setup() {
  const rows: any[] = [];
  const loan: any = {
    id: 5, userId: 7, loanKey: 'x', moneda: 'PEN', monto: '100.00', nextDate: '2026-01-28', anchorDay: 28,
    remaining: 2, active: true, loanTerms: { name: 'BCP', principal: 200, tea: 0, months: 2, customPayment: null },
  };
  const expenses = {
    findOneBy: async ({ scheduledPeriod }: any) => rows.find((row) => row.scheduledPeriod === scheduledPeriod) ?? null,
    create: (value: any) => value,
    save: async (value: any) => { rows.push({ ...value, id: rows.length + 1 }); return rows[rows.length - 1]; },
  };
  const manager: any = { findOne: async () => loan, getRepository: () => expenses, save: async (value: any) => value };
  manager.transaction = (work: any) => work(manager);
  return { service: new LoansService({ manager } as any), rows, loan };
}

describe('LoansService.pay', () => {
  it('registra la cuota en el banco elegido, avanza el préstamo y no la duplica', async () => {
    const { service, rows, loan } = setup();
    await service.pay(7, 5, { ...payment, banco: 'interbank' });
    await service.pay(7, 5, { ...payment, banco: 'interbank' });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ tarjeta: 'interbank', concepto: 'cuota_prestamo', monto: '100.00', scheduledChargeId: 5 });
    expect(loan).toMatchObject({ remaining: 1, active: true, nextDate: '2026-02-28' });
  });

  it('usa efectivo si no se indica banco', async () => {
    const { service, rows } = setup();
    await service.pay(7, 5, payment);
    expect(rows[0].tarjeta).toBe('efectivo');
  });

  it('rechaza un monto distinto al de la cuota sin registrar nada', async () => {
    const { service, rows, loan } = setup();
    await expect(service.pay(7, 5, { ...payment, expectedAmount: 200 })).rejects.toThrow('cambió');
    expect(rows).toHaveLength(0);
    expect(loan.remaining).toBe(2);
  });

  it('valida la cuenta', async () => {
    expect(await validate(plainToInstance(PayLoanDto, { ...payment, banco: 'bcp' }))).toHaveLength(0);
    expect(await validate(plainToInstance(PayLoanDto, { ...payment, banco: 'otro' }))).toHaveLength(1);
  });
});
