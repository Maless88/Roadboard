import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { WebSessionGuard } from './web-session.guard';


function contextFor(user: unknown): ExecutionContext {

  return {
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
}


describe('WebSessionGuard', () => {

  const guard = new WebSessionGuard();


  it('allows a web session', () => {
    expect(guard.canActivate(contextFor({ userId: 'u1', source: 'web' }))).toBe(true);
  });


  it('rejects an MCP token with 403', () => {
    expect(() => guard.canActivate(contextFor({ userId: 'u1', source: 'mcp' }))).toThrow(ForbiddenException);
  });


  it('rejects system callers and missing users', () => {
    expect(() => guard.canActivate(contextFor({ userId: 'u1', source: 'system' }))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(contextFor(undefined))).toThrow(ForbiddenException);
  });
});
