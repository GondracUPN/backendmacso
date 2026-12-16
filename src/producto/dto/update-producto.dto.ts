import { OmitType, PartialType, PickType } from '@nestjs/mapped-types';
import { Type } from 'class-transformer';
import { CreateProductoDto, CreateProductoValorDto } from './create-producto.dto';
import { IsBoolean, IsOptional, ValidateNested } from 'class-validator';

class UpdateProductoValorDto extends PartialType(CreateProductoValorDto) {}

export class CotizarEnvioProductoDto extends PickType(CreateProductoValorDto, ['peso', 'valorDec', 'valorProducto', 'fechaCompra'] as const) {}

export class UpdateProductoDto extends PartialType(OmitType(CreateProductoDto, ['valor', 'compraLima'] as const)) {
  @IsOptional()
  @ValidateNested()
  @Type(() => UpdateProductoValorDto)
  valor?: UpdateProductoValorDto;

  @IsOptional()
  @IsBoolean()
  recalcularEnvio?: boolean;

  @IsOptional()
  @IsBoolean()
  desvincularEnvio?: boolean;
}
