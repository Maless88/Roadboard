import { createParamDecorator, ExecutionContext } from '@nestjs/common';


// The project on which GrantCheckGuard has checked the grant of this request.
export const CheckedProjectId = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext) => {

    const request = ctx.switchToHttp().getRequest();

    return request.checkedProjectId;
  },
);
