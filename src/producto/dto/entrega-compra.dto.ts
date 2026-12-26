import { ArrayMaxSize, ArrayNotEmpty, ArrayUnique, IsArray, IsInt, IsOptional, Matches, Min } from 'class-validator';
import { EntregaRealDto } from '../../common/entrega';

/** Un viaje para traer una o varias compras: el costo es del viaje completo. */
export class EntregaCompraDto extends EntregaRealDto {
  @IsArray() @ArrayNotEmpty() @ArrayUnique() @ArrayMaxSize(200)
  @IsInt({ each: true }) @Min(1, { each: true })
  productoIds: number[];
}

export class ResumenEntregaDto {
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) from?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) to?: string;
}
