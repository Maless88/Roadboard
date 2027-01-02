import { describe, expect, it, vi } from 'vitest';
import { ForbiddenException } from '@nestjs/common';
import { UsersService } from './users.service';


describe('UsersService', () => {

  function setup() {

    const row = { id: 'u1', username: 'name', password: 'hash', status: 'active' };
    const user = {
      findUnique: vi.fn(async () => row),
      update: vi.fn(async ({ data }: { data: object }) => ({ ...row, ...data })),
      delete: vi.fn(async () => row),
    };

    const other = { deleteMany: vi.fn() };

    return { user, service: new UsersService({ user, session: other, teamMembership: other, mcpToken: other } as never) };
  }


  it.each([
    { status: 'active' },
    { status: 'inactive' },
    { role: 'admin' },
  ])('update with %o needs a global admin', async (dto) => {

    const { user, service } = setup();

    await expect(service.update('u1', dto, 'developer')).rejects.toBeInstanceOf(ForbiddenException);
    expect(user.update).not.toHaveBeenCalled();
    await expect(service.update('u1', dto, 'admin')).resolves.toMatchObject(dto);
  });


  it('update of other fields does not need a global admin', async () => {

    await expect(setup().service.update('u1', { displayName: 'n' }, 'developer')).resolves.toMatchObject({ displayName: 'n' });
  });


  it('delete returns the user without the password', async () => {

    await expect(setup().service.delete('u1')).resolves.not.toHaveProperty('password');
  });
});
