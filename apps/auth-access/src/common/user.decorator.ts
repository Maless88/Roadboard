import { createParamDecorator, ExecutionContext } from '@nestjs/common';


/** With an MCP key only `userId` is set. */
export interface RequestUser {
  userId: string;
  sessionId?: string;
  username?: string;
  displayName?: string;
  role?: string;
}


export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext) => {
    const request = ctx.switchToHttp().getRequest();
    return request.user as RequestUser | undefined;
  },
);
