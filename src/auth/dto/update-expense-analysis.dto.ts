import { IsBoolean } from 'class-validator';
import { Transform } from 'class-transformer';

export class UpdateExpenseAnalysisDto {
  @Transform(({ obj, key }) => obj[key], { toClassOnly: true })
  @IsBoolean()
  showInvestmentBolsa: boolean;
}
