import { IsIn, IsInt, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { PRESTAMO_BANCOS } from '../../gastos/prestamo-cliente';

export class LoanDto {
  @IsString() @Matches(/\S/) @MaxLength(100)
  name: string;

  @IsIn(['PEN', 'USD'])
  currency: 'PEN' | 'USD';

  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) @Max(99_999_999.99)
  principal: number;

  @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) @Max(10000)
  tea: number;

  @IsInt() @Min(1) @Max(360)
  months: number;

  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) @Max(99_999_999.99)
  customPayment?: number | null;

  @IsInt() @Min(1) @Max(31)
  day: number;

  @Matches(/^\d{4}-\d{2}$/)
  nextMonth: string;
}

export class CreateLoanDto extends LoanDto {
  @Matches(/^[a-zA-Z0-9-]{12,80}$/)
  requestKey: string;
}

export class PayLoanDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  dueDate: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  paidDate: string;

  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01)
  expectedAmount: number;

  // Cuenta de donde sale el pago; sin indicarla se registra en efectivo.
  @IsOptional() @IsIn(PRESTAMO_BANCOS as unknown as string[])
  banco?: string;
}
