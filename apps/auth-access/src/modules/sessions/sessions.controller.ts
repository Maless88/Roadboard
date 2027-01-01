import {
  Controller,
  Get,
  Post,
  Delete,
  Param,
  Body,
  Query,
  Inject,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../../common/auth.guard';
import { FindByUserQueryDto } from '../../common/query.dto';
import { CurrentUser, type RequestUser } from '../../common/user.decorator';
import { SessionsService } from './sessions.service';
import { ValidateSessionDto } from './validate-session.dto';


@Controller('sessions')
export class SessionsController {

  constructor(@Inject(SessionsService) private readonly sessionsService: SessionsService) {}


  @Post('validate')
  validate(@Body() dto: ValidateSessionDto) {

    return this.sessionsService.validate(dto.token);
  }


  @UseGuards(AuthGuard)
  @Get()
  findByUser(@Query() query: FindByUserQueryDto, @CurrentUser() user: RequestUser) {

    return this.sessionsService.findByUser(query.userId, user.userId);
  }


  @UseGuards(AuthGuard)
  @Delete(':id')
  revoke(@Param('id') id: string, @CurrentUser() user: RequestUser) {

    return this.sessionsService.revoke(id, user.userId);
  }
}
