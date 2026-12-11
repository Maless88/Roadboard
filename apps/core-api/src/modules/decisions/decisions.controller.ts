import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { GrantType } from '@roadboard/domain';
import { AuthGuard } from '../../common/auth.guard';
import type { AuthUser } from '../../common/auth-user';
import { CurrentUser } from '../../common/user.decorator';
import { GrantCheckGuard } from '../../common/grant-check.guard';
import { FindDecisionsQueryDto } from '../../common/query.dto';
import { GrantResource, RequireGrant } from '../../common/require-grant.decorator';
import { DecisionsService } from './decisions.service';
import { CreateDecisionDto } from './create-decision.dto';
import { UpdateDecisionDto } from './update-decision.dto';


@UseGuards(AuthGuard, GrantCheckGuard)
@GrantResource('decision')
@Controller('decisions')
export class DecisionsController {

  constructor(@Inject(DecisionsService) private readonly decisionsService: DecisionsService) {}


  @RequireGrant(GrantType.DECISION_WRITE)
  @Post()
  create(@Body() dto: CreateDecisionDto, @CurrentUser() user: AuthUser) {

    return this.decisionsService.create(dto, user);
  }


  @RequireGrant(GrantType.PROJECT_READ)
  @Get()
  findAll(@Query() query: FindDecisionsQueryDto) {

    return this.decisionsService.findAll({
      projectId: query.projectId,
      status: query.status,
      updatedSince: query.updatedSince,
      limit: query.limit,
      cursor: query.cursor,
    });
  }


  @RequireGrant(GrantType.PROJECT_READ)
  @Get(':id')
  findOne(@Param('id') id: string) {

    return this.decisionsService.findOne(id);
  }


  @RequireGrant(GrantType.DECISION_WRITE)
  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateDecisionDto, @CurrentUser() user: AuthUser) {

    return this.decisionsService.update(id, dto, user);
  }


  @RequireGrant(GrantType.DECISION_WRITE)
  @Delete(':id')
  delete(@Param('id') id: string, @CurrentUser() user: AuthUser) {

    return this.decisionsService.delete(id, user);
  }
}
