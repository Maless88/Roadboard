import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { SessionOrKeyGuard } from './session-or-key.guard';


describe('SessionOrKeyGuard', () => {

  const authGuard = { canActivate: vi.fn() };
  const tokens = { validate: vi.fn() };
  const guard = new SessionOrKeyGuard(authGuard as never, tokens as never);


  beforeEach(() => {

    vi.resetAllMocks();
  });


  function setup(authorization: string) {

    const request: { headers: { authorization: string }; user?: unknown } = { headers: { authorization } };
    const context = { switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;

    return { request, context };
  }


  it('does not try the key when the session is valid', async () => {

    authGuard.canActivate.mockResolvedValue(true);

    await expect(guard.canActivate(setup('Bearer s').context)).resolves.toBe(true);
    expect(tokens.validate).not.toHaveBeenCalled();
  });


  it('with a key, the request user holds only the user id', async () => {

    authGuard.canActivate.mockRejectedValue(new UnauthorizedException());
    tokens.validate.mockResolvedValue({ userId: 'u1', scopes: [], tokenId: 'k1', tokenName: 'k' });

    const { request, context } = setup('Bearer k');

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(tokens.validate).toHaveBeenCalledWith('k');
    expect(request.user).toEqual({ userId: 'u1' });
  });


  it('does not try the key after another kind of error', async () => {

    const failure = new Error('database unavailable');

    authGuard.canActivate.mockRejectedValue(failure);

    await expect(guard.canActivate(setup('Bearer k').context)).rejects.toBe(failure);
    expect(tokens.validate).not.toHaveBeenCalled();
  });
});
