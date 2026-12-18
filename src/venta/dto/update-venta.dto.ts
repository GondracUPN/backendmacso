import { OmitType, PartialType } from '@nestjs/mapped-types';
import { IsNumber, IsOptional, Max, Min } from 'class-validator';
import { CreateVentaDto } from './create-venta.dto';

export class UpdateVentaDto extends PartialType(OmitType(CreateVentaDto, ['accesoriosStockIds', 'accesoriosStockRevision'] as const)) {
  // Solo ventas de ambos: soles que pasan de la mitad de Renato a la de Gonzalo (negativo, al revés).
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(-99999999.99) @Max(99999999.99)
  ajusteRepartoGonzalo?: number;
}
