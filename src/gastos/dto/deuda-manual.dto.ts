import { IsIn, IsNumber, Matches, Max, Min } from 'class-validator';

export class PagoDeudaManualDto {
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(9999999)
  monto: number;

  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  fecha: string;
}

export class CrearDeudaManualDto extends PagoDeudaManualDto {
  @IsIn(['PEN', 'USD'])
  moneda: 'PEN' | 'USD';
}
