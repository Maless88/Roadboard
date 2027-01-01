import { describe, expect, it, vi } from 'vitest';
import { UnauthorizedException } from '@nestjs/common';
import { hashPassword } from '@roadboard/auth';
import { AuthService } from './auth.service';


describe('AuthService.login', () => {

  async function setup(status: string) {

    const password = await hashPassword('password-123');
    const prisma = {
      user: { findUnique: vi.fn(async () => ({ id: 'u1', password, status })) },
      session: { create: vi.fn() },
    };

    return { prisma, service: new AuthService(prisma as never) };
  }


  it('opens a session for an active user', async () => {

    const { prisma, service } = await setup('active');

    await expect(service.login({ username: 'name', password: 'password-123' })).resolves.toMatchObject({ userId: 'u1' });
    expect(prisma.session.create).toHaveBeenCalledOnce();
  });


  it('answers a non-active user like a wrong password', async () => {

    const { prisma, service } = await setup('inactive');


    function attempt(password: string) {

      return service.login({ username: 'name', password }).catch((error: unknown) => error);
    }


    const refused = await attempt('password-123');

    expect(refused).toBeInstanceOf(UnauthorizedException);
    expect(refused).toEqual(await attempt('wrong-password'));
    expect(prisma.session.create).not.toHaveBeenCalled();
  });
});
