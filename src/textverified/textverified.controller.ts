import { Controller, Get, Header, UseGuards } from '@nestjs/common';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { TextVerifiedService } from './textverified.service';

@Controller('textverified')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('admin')
export class TextVerifiedController {
  constructor(private readonly service: TextVerifiedService) {}

  @Get('messages')
  @Header('Cache-Control', 'no-store')
  messages() {
    return this.service.messages();
  }
}
