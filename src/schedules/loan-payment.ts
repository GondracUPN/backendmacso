import { LoanTerms } from './scheduled-charge.entity';

export const LOAN_PAYMENT_CONCEPT = 'cuota_prestamo';

export function estimateLoanPayment(principal: number, tea: number, months: number): number {
  if (tea === 0) return principal / months;
  const monthlyRate = Math.expm1(Math.log1p(tea / 100) / 12);
  return principal * monthlyRate / -Math.expm1(-months * Math.log1p(monthlyRate));
}

export function loanInstallment(terms: LoanTerms, number: number): number {
  if (terms.customPayment != null) return terms.customPayment;
  const paymentCents = estimateLoanPayment(terms.principal, terms.tea, terms.months) * 100;
  return (Math.round(paymentCents * number) - Math.round(paymentCents * (number - 1))) / 100;
}
