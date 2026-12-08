import { IsIn, IsNotEmpty, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { PRESTAMO_BANCOS } from '../prestamo-cliente';

const FECHA = /^\d{4}-\d{2}-\d{2}$/;

export class UpdatePrestamoPersonaDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  persona: string;
}

export class CreatePrestamoClienteDto extends UpdatePrestamoPersonaDto {
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(9999999)
  monto: number;

  @IsIn(PRESTAMO_BANCOS as unknown as string[])
  banco: string;

  @Matches(FECHA, { message: 'La fecha debe tener el formato YYYY-MM-DD.' })
  fecha: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notas?: string;
}

export class CreateDevolucionPrestamoDto {
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(9999999)
  monto: number;

  @IsIn(PRESTAMO_BANCOS as unknown as string[])
  banco: string;

  @Matches(FECHA, { message: 'La fecha debe tener el formato YYYY-MM-DD.' })
  fecha: string;
}
