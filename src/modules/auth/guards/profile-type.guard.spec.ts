import type { ExecutionContext } from '@nestjs/common';
import { ForbiddenException } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { LoginProfileType } from '../dto/login.dto';
import { ProfileTypeGuard } from './profile-type.guard';

function setup(required: LoginProfileType | undefined, user?: object) {
  const reflector = {
    getAllAndOverride: jest.fn().mockReturnValue(required),
  };
  const handler = () => undefined;
  class Controller {}
  const context = {
    getHandler: () => handler,
    getClass: () => Controller,
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
  const guard = new ProfileTypeGuard(reflector as unknown as Reflector);

  return { guard, context, reflector, handler, Controller };
}

describe('ProfileTypeGuard', () => {
  it('deja pasar los endpoints sin perfil requerido', () => {
    const { guard, context } = setup(undefined, undefined);

    expect(guard.canActivate(context)).toBe(true);
  });

  it('lee el perfil requerido del metodo y de la clase', () => {
    const { guard, context, reflector, handler, Controller } = setup(
      LoginProfileType.PLATFORM_ADMIN,
      { profileType: LoginProfileType.PLATFORM_ADMIN },
    );

    guard.canActivate(context);

    expect(reflector.getAllAndOverride).toHaveBeenCalledWith(
      'required_profile_type',
      [handler, Controller],
    );
  });

  it('deja pasar al perfil requerido', () => {
    const { guard, context } = setup(LoginProfileType.PLATFORM_ADMIN, {
      profileType: LoginProfileType.PLATFORM_ADMIN,
    });

    expect(guard.canActivate(context)).toBe(true);
  });

  it('un usuario de staff no puede entrar a un endpoint de plataforma', () => {
    const { guard, context } = setup(LoginProfileType.PLATFORM_ADMIN, {
      profileType: LoginProfileType.STAFF,
    });

    expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
  });

  it('un administrador de plataforma no puede entrar a un endpoint de staff', () => {
    const { guard, context } = setup(LoginProfileType.STAFF, {
      profileType: LoginProfileType.PLATFORM_ADMIN,
    });

    expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
  });

  it('sin usuario autenticado responde 403', () => {
    const { guard, context } = setup(LoginProfileType.STAFF, undefined);

    expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
  });
});
