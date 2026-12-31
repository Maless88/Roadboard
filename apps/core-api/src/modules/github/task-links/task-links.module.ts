import { Module } from '@nestjs/common';

import { TaskLinksController } from './task-links.controller';
import { TaskLinksService } from './task-links.service';


@Module({
  controllers: [TaskLinksController],
  providers: [TaskLinksService],
})
export class TaskLinksModule {}
