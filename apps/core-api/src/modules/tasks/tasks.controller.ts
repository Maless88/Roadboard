import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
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
import { CheckedProjectId } from '../../common/checked-project.decorator';
import { CurrentUser } from '../../common/user.decorator';
import { GrantCheckGuard } from '../../common/grant-check.guard';
import { FindTasksQueryDto } from '../../common/query.dto';
import { GrantResource, RequireGrant } from '../../common/require-grant.decorator';
import { WebSessionGuard } from '../../common/web-session.guard';
import { TasksService } from './tasks.service';
import { CreateTaskDto } from './create-task.dto';
import { ForceReleaseTaskDto, SeenReservationDto, TaskReservationDto } from './task-reservation.dto';
import { UpdateTaskDto } from './update-task.dto';


@UseGuards(AuthGuard, GrantCheckGuard)
@GrantResource('task')
@Controller('tasks')
export class TasksController {

  constructor(@Inject(TasksService) private readonly tasksService: TasksService) {}


  @RequireGrant(GrantType.TASK_WRITE)
  @Post()
  create(@Body() dto: CreateTaskDto, @CurrentUser() user: AuthUser) {

    return this.tasksService.create(dto, user);
  }


  @RequireGrant(GrantType.PROJECT_READ)
  @Get()
  findAll(@Query() query: FindTasksQueryDto) {

    return this.tasksService.findAll({
      projectId: query.projectId,
      phaseId: query.phaseId,
      status: query.status,
      statuses: query.statuses,
      updatedSince: query.updatedSince,
      take: query.take,
      limit: query.limit,
      cursor: query.cursor,
      compact: query.compact,
      fields: query.fields,
    });
  }


  @RequireGrant(GrantType.PROJECT_READ)
  @Get('count')
  async getCount(@Query() query: FindTasksQueryDto): Promise<{ count: number }> {

    const count = await this.tasksService.count({
      projectId: query.projectId,
      phaseId: query.phaseId,
      status: query.status,
      statuses: query.statuses,
    });
    return { count };
  }


  @RequireGrant(GrantType.PROJECT_READ)
  @Get(':id')
  findOne(@Param('id') id: string) {

    return this.tasksService.findOne(id);
  }


  @RequireGrant(GrantType.TASK_WRITE)
  @Patch(':id')
  update(
    @Param('id') id: string,
    @CheckedProjectId() projectId: string,
    @Body() dto: UpdateTaskDto,
    @CurrentUser() user: AuthUser,
  ) {

    return this.tasksService.update(id, projectId, dto, user);
  }


  @RequireGrant(GrantType.TASK_WRITE)
  @Delete(':id')
  delete(
    @Param('id') id: string,
    @CheckedProjectId() projectId: string,
    @Body() dto: SeenReservationDto,
    @CurrentUser() user: AuthUser,
  ) {

    return this.tasksService.delete(id, projectId, dto.reservationSince, user);
  }


  @RequireGrant(GrantType.TASK_WRITE)
  @Post(':id/reservation')
  @HttpCode(HttpStatus.OK)
  reserve(
    @Param('id') id: string,
    @CheckedProjectId() projectId: string,
    @Body() dto: TaskReservationDto,
    @CurrentUser() user: AuthUser,
  ) {

    return this.tasksService.reserve(id, projectId, dto.agentLabel, user);
  }


  @RequireGrant(GrantType.TASK_WRITE)
  @Delete(':id/reservation')
  @HttpCode(HttpStatus.NO_CONTENT)
  release(
    @Param('id') id: string,
    @CheckedProjectId() projectId: string,
    @Body() dto: TaskReservationDto,
    @CurrentUser() user: AuthUser,
  ) {

    return this.tasksService.release(id, projectId, dto.agentLabel, user);
  }


  @UseGuards(WebSessionGuard)
  @RequireGrant(GrantType.PROJECT_ADMIN)
  @Delete(':id/reservation/force')
  @HttpCode(HttpStatus.NO_CONTENT)
  forceRelease(
    @Param('id') id: string,
    @CheckedProjectId() projectId: string,
    @Body() dto: ForceReleaseTaskDto,
    @CurrentUser() user: AuthUser,
  ) {

    return this.tasksService.forceRelease(id, projectId, dto.since, user);
  }
}
