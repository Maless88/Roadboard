import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { GrantType } from '@roadboard/domain';
import { AuthGuard } from '../../common/auth.guard';
import { GrantCheckGuard } from '../../common/grant-check.guard';
import { FindProjectsQueryDto } from '../../common/query.dto';
import { GrantResource, RequireGrant } from '../../common/require-grant.decorator';
import { CurrentUser } from '../../common/user.decorator';
import type { AuthUser } from '../../common/auth-user';
import { ProjectsService } from './projects.service';
import { CreateProjectDto } from './create-project.dto';
import { UpdateProjectDto } from './update-project.dto';


@UseGuards(AuthGuard, GrantCheckGuard)
@GrantResource('project')
@Controller('projects')
export class ProjectsController {

  constructor(@Inject(ProjectsService) private readonly projectsService: ProjectsService) {}


  @RequireGrant(GrantType.PROJECT_WRITE)
  @Post()
  create(
    @Body() dto: CreateProjectDto,
    @CurrentUser() user: AuthUser,
    @Headers('authorization') authorization: string,
  ) {

    return this.projectsService.create(dto, user, authorization);
  }


  @RequireGrant(GrantType.PROJECT_READ)
  @Get()
  findAll(@Query() query: FindProjectsQueryDto, @CurrentUser() user: AuthUser) {

    return this.projectsService.findAll(query.status, user?.userId);
  }


  @RequireGrant(GrantType.PROJECT_READ)
  @Get(':id')
  findOne(@Param('id') id: string) {

    return this.projectsService.findOne(id);
  }


  @RequireGrant(GrantType.PROJECT_WRITE)
  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateProjectDto, @CurrentUser() user: AuthUser) {

    return this.projectsService.update(id, dto, user);
  }


  @RequireGrant(GrantType.PROJECT_ADMIN)
  @Delete(':id')
  delete(@Param('id') id: string, @CurrentUser() user: AuthUser) {

    return this.projectsService.delete(id, user);
  }


  @RequireGrant(GrantType.PROJECT_READ)
  @Post(':projectId/archive')
  archive(
    @Param('projectId') projectId: string,
    @CurrentUser() user: AuthUser,
  ) {

    return this.projectsService.archiveForUser(projectId, user);
  }


  @RequireGrant(GrantType.PROJECT_READ)
  @Delete(':projectId/archive')
  unarchive(
    @Param('projectId') projectId: string,
    @CurrentUser() user: AuthUser,
  ) {

    return this.projectsService.unarchiveForUser(projectId, user);
  }
}
