import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';


export const TOOL_APPROVAL_STATUSES = ['pending', 'approved', 'denied', 'expired'] as const;

export type ToolApprovalStatus = (typeof TOOL_APPROVAL_STATUSES)[number];


export class CreateToolApprovalDto {

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  toolName!: string;

  @IsObject()
  toolInput!: Record<string, unknown>;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  agentSlug?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  projectId?: string;

  @IsInt()
  @Min(1)
  @Max(3600)
  timeoutSec!: number;
}


export class DecideToolApprovalDto {

  @IsIn(['approve', 'deny'])
  decision!: 'approve' | 'deny';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}


export class ListToolApprovalsQueryDto {

  @IsOptional()
  @IsIn([...TOOL_APPROVAL_STATUSES])
  status?: ToolApprovalStatus;
}
