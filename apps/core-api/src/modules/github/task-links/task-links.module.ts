import { Module } from '@nestjs/common';

import { GithubModule } from '../github.module';
import { TaskLinkRefreshService } from './task-link-refresh.service';
import { TaskLinksController } from './task-links.controller';
import { TaskLinksService } from './task-links.service';


@Module({
  imports: [GithubModule],
  controllers: [TaskLinksController],
  providers: [TaskLinksService, TaskLinkRefreshService],
})
export class TaskLinksModule {}
