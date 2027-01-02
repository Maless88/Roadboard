import {
  Body, Controller, Delete, Get, Inject, Param, Patch, Post, Query, UseGuards,
} from '@nestjs/common';
import { GrantType } from '@roadboard/domain';
import { AuthGuard } from '../../common/auth.guard';
import { GrantCheckGuard } from '../../common/grant-check.guard';
import { RequireGrant } from '../../common/require-grant.decorator';
import { CurrentUser } from '../../common/user.decorator';
import type { AuthUser } from '../../common/auth-user';
import { GraphService } from './graph.service';
import { CreateNodeDto } from './dto/create-node.dto';
import { UpdateNodeDto } from './dto/update-node.dto';
import { CreateEdgeDto } from './dto/create-edge.dto';
import { CreateLinkDto } from './dto/create-link.dto';
import { CreateAnnotationDto } from './dto/create-annotation.dto';


@UseGuards(AuthGuard, GrantCheckGuard)
@Controller('projects/:projectId/codeflow/graph')
export class GraphController {

  constructor(
    @Inject(GraphService) private readonly graphService: GraphService,
  ) {}


  @RequireGrant(GrantType.CODEFLOW_READ)
  @Get()
  getGraph(@Param('projectId') projectId: string) {

    return this.graphService.getGraph(projectId);
  }


  @RequireGrant(GrantType.CODEFLOW_WRITE)
  @Delete('reset')
  resetGraph(@Param('projectId') projectId: string) {

    return this.graphService.resetProject(projectId);
  }


  @RequireGrant(GrantType.CODEFLOW_READ)
  @Get('entity-links')
  listEntityLinks(
    @Param('projectId') projectId: string,
    @Query('entityType') entityType: string,
    @Query('entityId') entityId: string,
  ) {

    return this.graphService.listEntityLinks(projectId, entityType, entityId);
  }


  @RequireGrant(GrantType.CODEFLOW_READ)
  @Get('snapshot')
  getSnapshot(@Param('projectId') projectId: string) {

    return this.graphService.getSnapshot(projectId);
  }


  @RequireGrant(GrantType.CODEFLOW_READ)
  @Get('snapshot/compact')
  getSnapshotCompact(@Param('projectId') projectId: string) {

    return this.graphService.getSnapshotCompact(projectId);
  }


  @RequireGrant(GrantType.CODEFLOW_READ)
  @Get('outbox-stats')
  getOutboxStats() {

    // Project-scoped controller, but the outbox is cross-project: stats
    // are global. Gate on codeflow.read since the same scope already
    // governs the rest of this controller.
    return this.graphService.getOutboxStats();
  }


  // ── Nodes ──────────────────────────────────────────

  @RequireGrant(GrantType.CODEFLOW_WRITE)
  @Post('nodes')
  createNode(
    @Param('projectId') projectId: string,
    @Body() dto: CreateNodeDto,
    @CurrentUser() user: AuthUser,
  ) {

    return this.graphService.createNode(projectId, dto, user);
  }


  @RequireGrant(GrantType.CODEFLOW_READ)
  @Get('nodes/:nodeId')
  getNode(@Param('nodeId') nodeId: string, @Param('projectId') projectId: string) {

    return this.graphService.getNode(nodeId, projectId);
  }


  @RequireGrant(GrantType.CODEFLOW_WRITE)
  @Patch('nodes/:nodeId')
  updateNode(
    @Param('nodeId') nodeId: string,
    @Param('projectId') projectId: string,
    @Body() dto: UpdateNodeDto,
    @CurrentUser() user: AuthUser,
  ) {

    return this.graphService.updateNode(nodeId, projectId, dto, user);
  }


  @RequireGrant(GrantType.CODEFLOW_WRITE)
  @Delete('nodes/:nodeId')
  deleteNode(
    @Param('nodeId') nodeId: string,
    @Param('projectId') projectId: string,
    @CurrentUser() user: AuthUser,
  ) {

    return this.graphService.deleteNode(nodeId, projectId, user);
  }


  @RequireGrant(GrantType.CODEFLOW_READ)
  @Get('nodes/:nodeId/impact')
  getImpact(
    @Param('projectId') projectId: string,
    @Param('nodeId') nodeId: string,
  ) {

    return this.graphService.getImpact(nodeId, projectId);
  }


  @RequireGrant(GrantType.CODEFLOW_READ)
  @Get('nodes/:nodeId/links')
  listLinks(@Param('nodeId') nodeId: string, @Param('projectId') projectId: string) {

    return this.graphService.listLinks(nodeId, projectId);
  }


  @RequireGrant(GrantType.CODEFLOW_WRITE)
  @Post('nodes/:nodeId/links')
  createLink(
    @Param('nodeId') nodeId: string,
    @Param('projectId') projectId: string,
    @Body() dto: CreateLinkDto,
    @CurrentUser() user: AuthUser,
  ) {

    return this.graphService.createLink(nodeId, projectId, dto, user);
  }


  @RequireGrant(GrantType.CODEFLOW_WRITE)
  @Post('nodes/:nodeId/annotations')
  createAnnotation(
    @Param('nodeId') nodeId: string,
    @Param('projectId') projectId: string,
    @Body() dto: CreateAnnotationDto,
    @CurrentUser() user: AuthUser,
  ) {

    return this.graphService.createAnnotation(nodeId, projectId, dto, user);
  }


  // ── Edges ──────────────────────────────────────────

  @RequireGrant(GrantType.CODEFLOW_WRITE)
  @Post('edges')
  createEdge(
    @Param('projectId') projectId: string,
    @Body() dto: CreateEdgeDto,
    @CurrentUser() user: AuthUser,
  ) {

    return this.graphService.createEdge(projectId, dto, user);
  }


  @RequireGrant(GrantType.CODEFLOW_WRITE)
  @Delete('edges/:edgeId')
  deleteEdge(
    @Param('edgeId') edgeId: string,
    @Param('projectId') projectId: string,
    @CurrentUser() user: AuthUser,
  ) {

    return this.graphService.deleteEdge(edgeId, projectId, user);
  }


  // ── Links ──────────────────────────────────────────

  @RequireGrant(GrantType.CODEFLOW_WRITE)
  @Delete('links/:linkId')
  deleteLink(
    @Param('linkId') linkId: string,
    @Param('projectId') projectId: string,
    @CurrentUser() user: AuthUser,
  ) {

    return this.graphService.deleteLink(linkId, projectId, user);
  }
}
