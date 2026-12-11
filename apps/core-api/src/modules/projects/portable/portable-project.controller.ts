import {
  BadRequestException,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  UnsupportedMediaTypeException,
  UseGuards,
} from '@nestjs/common';
import { GrantType } from '@roadboard/domain';
import type { Includes } from '@roadboard/portable-project';
import { AuthGuard } from '../../../common/auth.guard';
import type { AuthUser } from '../../../common/auth-user';
import { GrantCheckGuard } from '../../../common/grant-check.guard';
import { GrantResource, RequireGrant } from '../../../common/require-grant.decorator';
import { CurrentUser } from '../../../common/user.decorator';
import { WebSessionGuard } from '../../../common/web-session.guard';
import { PortableProjectService } from './portable-project.service';


interface RawRequest {
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
}


interface HeaderReply {
  header(name: string, value: string): unknown;
}


function flag(name: string, value: unknown): boolean {

  if (value === undefined || value === 'false') {
    return false;
  }

  if (value === 'true') {
    return true;
  }

  throw new BadRequestException(`Query parameter ${name} must be true or false`);
}


function requireTeamId(teamId: unknown): string {

  if (typeof teamId !== 'string' || teamId.length === 0) {
    throw new BadRequestException('Query parameter teamId is required');
  }

  return teamId;
}


// Import bodies are the raw file: `application/octet-stream`, parsed as a Buffer (configureApp).
function rawFile(req: RawRequest): Buffer {

  const contentType = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();

  if (contentType !== 'application/octet-stream') {
    throw new UnsupportedMediaTypeException('Expected application/octet-stream');
  }

  if (req.body === undefined || req.body === null) {
    return Buffer.alloc(0);
  }

  if (!Buffer.isBuffer(req.body)) {
    throw new UnsupportedMediaTypeException('Expected application/octet-stream');
  }

  return req.body;
}


// Web sessions only: MCP-token callers get 403 on every route here.
@UseGuards(AuthGuard, WebSessionGuard, GrantCheckGuard)
@GrantResource('project')
@Controller('projects')
export class PortableProjectController {

  constructor(@Inject(PortableProjectService) private readonly portable: PortableProjectService) {}


  @RequireGrant(GrantType.PROJECT_READ)
  @Get(':id/export/preview')
  exportPreview(@Param('id') id: string) {

    return this.portable.exportPreview(id);
  }


  @RequireGrant(GrantType.PROJECT_READ)
  @Get(':id/export')
  async export(
    @Param('id') id: string,
    @Query('decisions') decisions: unknown,
    @Query('memory') memory: unknown,
    @Query('completionNotes') completionNotes: unknown,
    @Res({ passthrough: true }) reply: HeaderReply,
  ): Promise<Buffer> {

    const includes: Includes = {
      decisions: flag('decisions', decisions),
      memory: flag('memory', memory),
      completionNotes: flag('completionNotes', completionNotes),
    };
    const file = await this.portable.exportProject(id, includes);

    reply.header('Content-Type', 'application/json; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="${file.fileName}"`);

    return file.bytes;
  }


  @Post('import/preview')
  @HttpCode(HttpStatus.OK)
  importPreview(@Query('teamId') teamId: unknown, @Req() req: RawRequest, @CurrentUser() user: AuthUser) {

    const team = requireTeamId(teamId);

    return this.portable.importPreview(rawFile(req), team, user);
  }


  @Post('import')
  @HttpCode(HttpStatus.CREATED)
  import(@Query('teamId') teamId: unknown, @Req() req: RawRequest, @CurrentUser() user: AuthUser) {

    const team = requireTeamId(teamId);

    return this.portable.importProject(rawFile(req), team, user);
  }
}
