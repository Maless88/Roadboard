import {
  BadRequestException,
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  Query,
  Inject,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../../common/auth.guard';
import { FindMembershipsQueryDto } from '../../common/query.dto';
import { SessionOrKeyGuard } from '../../common/session-or-key.guard';
import { CurrentUser, type RequestUser } from '../../common/user.decorator';
import { MembershipsService } from './memberships.service';
import { CreateMembershipDto } from './create-membership.dto';
import { UpdateMembershipDto } from './update-membership.dto';


@Controller('memberships')
export class MembershipsController {

  constructor(@Inject(MembershipsService) private readonly membershipsService: MembershipsService) {}


  @UseGuards(AuthGuard)
  @Post()
  create(@Body() dto: CreateMembershipDto, @CurrentUser() user: RequestUser) {

    return this.membershipsService.create(dto, user.userId);
  }


  @UseGuards(SessionOrKeyGuard)
  @Get()
  find(@Query() query: FindMembershipsQueryDto, @CurrentUser() user: RequestUser) {

    if (query.teamId) return this.membershipsService.findByTeam(query.teamId, user);

    if (query.userId) return this.membershipsService.findByUser(query.userId, user.userId);

    throw new BadRequestException('Either teamId or userId is required');
  }


  @UseGuards(AuthGuard)
  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateMembershipDto, @CurrentUser() user: RequestUser) {

    return this.membershipsService.update(id, dto, user.userId);
  }


  @UseGuards(AuthGuard)
  @Delete(':id')
  delete(@Param('id') id: string, @CurrentUser() user: RequestUser) {

    return this.membershipsService.delete(id, user.userId);
  }
}
