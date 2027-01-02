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
import { FindGrantsQueryDto } from '../../common/query.dto';
import { SessionOrKeyGuard } from '../../common/session-or-key.guard';
import { CurrentUser, type RequestUser } from '../../common/user.decorator';
import { CheckPermissionDto } from './check-permission.dto';
import { GrantsService } from './grants.service';
import { CreateGrantDto } from './create-grant.dto';


@Controller('grants')
export class GrantsController {

  constructor(@Inject(GrantsService) private readonly grantsService: GrantsService) {}


  @UseGuards(AuthGuard)
  @Post()
  create(@Body() dto: CreateGrantDto, @CurrentUser() user: RequestUser) {

    return this.grantsService.create(dto, user.userId);
  }


  @UseGuards(AuthGuard)
  @Get()
  findByProject(@Query() query: FindGrantsQueryDto, @CurrentUser() user: RequestUser) {

    return this.grantsService.findByProject(query.projectId, user.userId);
  }


  @UseGuards(SessionOrKeyGuard)
  @Get('check')
  checkPermission(@Query() dto: CheckPermissionDto, @CurrentUser() user: RequestUser) {

    return this.grantsService.checkOwnPermission(dto, user.userId);
  }


  @UseGuards(AuthGuard)
  @Delete(':id')
  delete(@Param('id') id: string, @CurrentUser() user: RequestUser) {

    return this.grantsService.delete(id, user.userId);
  }
}
