import { Transform } from 'class-transformer';
import { IsBoolean, IsDateString, IsInt, IsOptional, IsPositive, ValidateIf } from 'class-validator';

/** Se marca la venta o, si aún no hay venta, la reserva. */
export class EntregaPedidoDto {
  @ValidateIf((dto: EntregaPedidoDto) => dto.adelantoId == null)
  @IsInt()
  @IsPositive()
  ventaId?: number;

  @IsOptional()
  @IsInt()
  @IsPositive()
  adelantoId?: number;

  // El ValidationPipe global convierte tipos y volvería true cualquier texto.
  @Transform(({ obj }) => obj.entregado)
  @IsBoolean()
  entregado: boolean;

  @IsOptional()
  @IsDateString()
  fecha?: string;
}
