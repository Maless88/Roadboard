import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { ProjectsController } from './projects.controller';
import { ProjectsService } from './projects.service';
import { ThumbnailsService } from './thumbnails.service';
import { ThumbnailsController } from './thumbnails.controller';
import { PortableProjectController } from './portable/portable-project.controller';
import { PortableProjectService } from './portable/portable-project.service';


@Module({
  imports: [AuditModule],
  controllers: [ProjectsController, ThumbnailsController, PortableProjectController],
  providers: [ProjectsService, ThumbnailsService, PortableProjectService],
  exports: [ProjectsService, ThumbnailsService],
})
export class ProjectsModule {}
