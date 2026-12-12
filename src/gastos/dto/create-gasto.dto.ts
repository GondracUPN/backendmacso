import {
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  MaxLength,
  Matches,
  Min,
  ValidateIf,
  IsBoolean,
} from 'class-validator';
import { CLASIFICACIONES_GASTO } from '../../finanzas/dto/finanzas.dto';

const CARD_TYPES = [
  'interbank',
  'bcp_amex',
  'bcp_visa',
  'visa_qore',
  'bbva',
  'io',
  'saga',
] as const;
type CardType = (typeof CARD_TYPES)[number];

export class CreateGastoDto {
  @IsString()
  @MaxLength(140)
  @IsNotEmpty()
  concepto: string; // comida | gusto | ingreso | pago_tarjeta | inversion | pago_envios | ...

  @IsOptional()
  @IsString()
  @MaxLength(80)
  prestamoPersona?: string;

  // Requerido si concepto es "compras cuotas"/"cuotas"
  @ValidateIf((o) => {
    const c = String(o.concepto || '').toLowerCase();
    return c === 'compras cuotas' || c === 'cuotas' || c === 'compras_cuotas';
  })
  @IsInt()
  @Min(1)
  @IsOptional()
  cuotasMeses?: number;

  @IsIn(['PEN', 'USD'])
  moneda: 'PEN' | 'USD';

  @IsNumber()
  @IsPositive()
  monto: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  cantidad500?: number | null;

  @IsOptional()
  @IsIn(['yo', 'renato'])
  destinatario500?: 'yo' | 'renato' | null;

  @IsISO8601()
  fecha: string; // YYYY-MM-DD

  @IsIn(['debito', 'credito'])
  metodoPago: 'debito' | 'credito';

  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  cicloOverride?: string;

  // Tarjeta usada si metodoPago === 'credito'
  @ValidateIf((o) => o.metodoPago === 'credito')
  @IsIn(CARD_TYPES as any)
  @IsOptional()
  tarjeta?: CardType;

  // Tarjeta a la que se paga si metodoPago === 'debito' y concepto === 'pago_tarjeta'
  @ValidateIf(
    (o) =>
      o.metodoPago === 'debito' &&
      String(o.concepto || '').toLowerCase() === 'pago_tarjeta',
  )
  @IsIn(CARD_TYPES as any)
  @IsOptional()
  tarjetaPago?: CardType;

  @ValidateIf((o) => String(o.concepto || '').toLowerCase() === 'gusto')
  @IsString()
  @IsNotEmpty()
  notas?: string | null;

  // Opcionales para flujos con conversión de moneda (débito pagando USD con PEN, etc.)
  @IsOptional()
  @IsNumber()
  @IsPositive()
  tipoCambioDia?: number;

  @IsOptional()
  @IsNumber()
  @IsPositive()
  montoUsdAplicado?: number;

  // Objetivo del pago en flujos de débito (para indicar a qué moneda aplica)
  @IsOptional()
  @IsIn(['PEN', 'USD'])
  pagoObjetivo?: 'PEN' | 'USD';

  // Equivalente en soles calculado en el cliente (opcional)
  @IsOptional()
  @IsNumber()
  @IsPositive()
  montoPenEquivalente?: number;

  // Bandera opcional enviada por el modal de crédito (aceptada, no procesada aquí)
  @IsOptional()
  @IsBoolean()
  recurrente?: boolean;

  @IsOptional()
  @IsBoolean()
  allowDuplicate?: boolean;

  // — Clasificación financiera opcional (nulo = sin clasificar) —
  @IsOptional()
  @IsIn([...CLASIFICACIONES_GASTO, null] as any)
  clasificacionFinanciera?: string | null;

  @IsOptional()
  @IsInt()
  ventaVinculadaId?: number | null;

  @IsOptional()
  @IsInt()
  productoVinculadoId?: number | null;
}
