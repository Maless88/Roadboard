import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../../common/auth.guard';
import type { AuthUser } from '../../common/auth-user';
import { CurrentUser } from '../../common/user.decorator';
import { WebSessionGuard } from '../../common/web-session.guard';
import {
  CreateToolApprovalDto,
  DecideToolApprovalDto,
  ListToolApprovalsQueryDto,
} from './tool-approvals.dto';
import { ToolApprovalsService } from './tool-approvals.service';


@UseGuards(AuthGuard)
@Controller('tool-approvals')
export class ToolApprovalsController {

  constructor(@Inject(ToolApprovalsService) private readonly service: ToolApprovalsService) {}


  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateToolApprovalDto) {

    return this.service.create(user.userId, dto);
  }


  @Get()
  list(@CurrentUser() user: AuthUser, @Query() query: ListToolApprovalsQueryDto) {

    return this.service.list(user.userId, query.status);
  }


  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {

    return this.service.getState(user.userId, id);
  }


  @UseGuards(WebSessionGuard)
  @Post(':id/decision')
  decide(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: DecideToolApprovalDto,
  ) {

    return this.service.decide(user.userId, id, dto);
  }
}
