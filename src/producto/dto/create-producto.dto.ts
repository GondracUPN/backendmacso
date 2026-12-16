import {
  IsString,
  IsOptional,
  IsNumber,
  IsDateString,
  ValidateNested,
  IsArray,
  IsBoolean,
  IsInt,
  IsIn,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';

export class CreateProductoDetalleDto {
  @IsOptional() @IsString() gama?: string;
  @IsOptional() @IsString() procesador?: string;
  @IsOptional() @IsString() generacion?: string;
  @IsOptional() @IsString() numero?: string;
  @IsOptional() @IsString() modelo?: string;
  // Usar 'tamano' (ASCII) para evitar errores de encoding
  @IsOptional() @IsString() tamano?: string;
  @IsOptional() @IsString() almacenamiento?: string;
  @IsOptional() @IsString() ram?: string;
  @IsOptional() @IsString() conexion?: string;
  @IsOptional() @IsString() esim?: string;
  @IsOptional() @IsString() descripcionOtro?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) modelosCompatibles?: string[];
}

export class CreateProductoValorDto {
  // Input only: the converted amount is stored; no new database column.
  @IsOptional() @IsNumber() @Min(0.0001) tipoCambioCompra?: number;
  @IsNumber() valorProducto: number;
  @IsNumber() valorDec: number;
  @IsNumber() peso: number;
  @IsDateString() fechaCompra: string;
  @IsOptional() @IsNumber() @Min(0) costoEnvio?: number;
  @IsOptional() @IsNumber() @Min(0) costoEnvioProrrateado?: number;
  @IsOptional() @IsString() monedaCompra?: string;
}

export class CreateProductoDto {
  @IsOptional() @IsBoolean() compraLima?: boolean;

  @IsOptional() @IsIn(['con_caja', 'sin_caja', 'sin_indicar'])
  empaqueAccesorio?: 'con_caja' | 'sin_caja' | 'sin_indicar';
  @IsOptional() @IsInt() @Min(1) referenciaId?: number;
  @IsString() tipo: string; // macbook, ipad, iphone, watch, otro
  @IsString() estado: string; // nuevo, usado, roto
  @IsOptional() @IsString() vendedor?: string;
  // Accesorios incluidos seleccionados expresamente por el usuario.
  @IsOptional() @IsArray() accesorios?: string[]; // ['Caja','Cubo','Cable'] o ['Todos']

  @IsOptional() @IsInt() @Min(1) cantidad?: number;

  @IsOptional() @IsBoolean() soloInventario?: boolean;

  @IsOptional()
  @IsBoolean()
  facturaDecSubida?: boolean;

  @IsOptional()
  @ValidateNested()
  @Type(() => CreateProductoDetalleDto)
  detalle?: CreateProductoDetalleDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => CreateProductoValorDto)
  valor?: CreateProductoValorDto;

  // Opcional: vincular este producto con otro para prorratear envío
  @IsOptional()
  @IsNumber()
  vincularCon?: number;
}
