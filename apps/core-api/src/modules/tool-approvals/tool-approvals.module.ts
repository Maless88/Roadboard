import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { ToolApprovalsController } from './tool-approvals.controller';
import { ToolApprovalsService } from './tool-approvals.service';


@Module({
  imports: [NotificationsModule],
  controllers: [ToolApprovalsController],
  providers: [ToolApprovalsService],
})
export class ToolApprovalsModule {}
