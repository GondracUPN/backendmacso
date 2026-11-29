import { Module } from '@nestjs/common';
import { TextVerifiedController } from './textverified.controller';
import { TextVerifiedService } from './textverified.service';

@Module({
  controllers: [TextVerifiedController],
  providers: [TextVerifiedService],
})
export class TextVerifiedModule {}
