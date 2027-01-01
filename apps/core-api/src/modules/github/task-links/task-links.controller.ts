import {
  Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, UseGuards,
} from '@nestjs/common';
import { GrantType } from '@roadboard/domain';

import { AuthGuard } from '../../../common/auth.guard';
import { GrantCheckGuard } from '../../../common/grant-check.guard';
import { RequireGrant } from '../../../common/require-grant.decorator';
import { CurrentUser } from '../../../common/user.decorator';
import { WebSessionGuard } from '../../../common/web-session.guard';
import { CreateTaskLinkDto } from './create-task-link.dto';
import { TaskLinkRefreshService, type TaskLinkRefreshView } from './task-link-refresh.service';
import { TaskLinksService, type TaskLinkView } from './task-links.service';


@UseGuards(AuthGuard, GrantCheckGuard)
@Controller('projects/:projectId')
export class TaskLinksController {

  constructor(
    @Inject(TaskLinksService) private readonly links: TaskLinksService,
    @Inject(TaskLinkRefreshService) private readonly refreshes: TaskLinkRefreshService,
  ) {}


  @RequireGrant(GrantType.PROJECT_READ)
  @Get('task-links')
  list(@Param('projectId') projectId: string): Promise<TaskLinkView[]> {

    return this.links.list(projectId);
  }


  @RequireGrant(GrantType.PROJECT_WRITE)
  @Post('tasks/:taskId/links')
  create(
    @Param('projectId') projectId: string,
    @Param('taskId') taskId: string,
    @CurrentUser() user: { userId: string },
    @Body() dto: CreateTaskLinkDto,
  ): Promise<TaskLinkView> {

    return this.links.create(projectId, taskId, user.userId, dto);
  }


  @RequireGrant(GrantType.PROJECT_READ)
  @UseGuards(WebSessionGuard)
  @HttpCode(200)
  @Post('tasks/:taskId/links/refresh')
  refresh(
    @Param('projectId') projectId: string,
    @Param('taskId') taskId: string,
    @CurrentUser() user: { userId: string },
  ): Promise<TaskLinkRefreshView> {

    return this.refreshes.refresh(projectId, taskId, user.userId);
  }


  @RequireGrant(GrantType.PROJECT_WRITE)
  @HttpCode(204)
  @Delete('tasks/:taskId/links/:linkId')
  remove(
    @Param('projectId') projectId: string,
    @Param('taskId') taskId: string,
    @Param('linkId') linkId: string,
  ): Promise<void> {

    return this.links.remove(projectId, taskId, linkId);
  }
}
