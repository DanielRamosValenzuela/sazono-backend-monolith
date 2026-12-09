import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

export const PLATFORM_ADMIN_NOT_FOUND_CODE = 'PLATFORM_ADMIN_NOT_FOUND';
export const PLATFORM_ADMIN_SELF_CHANGE_CODE = 'PLATFORM_ADMIN_SELF_CHANGE';
export const PLATFORM_LAST_OWNER_CODE = 'PLATFORM_LAST_OWNER';
export const PLATFORM_ADMIN_EMAIL_IN_USE_CODE = 'PLATFORM_ADMIN_EMAIL_IN_USE';
export const PASSWORD_REJECTED_CODE = 'PASSWORD_REJECTED';
export const AUTH_IDENTITY_REJECTED_CODE = 'AUTH_IDENTITY_REJECTED';

export const platformAdminNotFoundError = () =>
  new NotFoundException({
    code: PLATFORM_ADMIN_NOT_FOUND_CODE,
    message: 'El administrador de plataforma no existe.',
  });

export const platformAdminSelfChangeError = () =>
  new BadRequestException({
    code: PLATFORM_ADMIN_SELF_CHANGE_CODE,
    message:
      'No puedes cambiar tu propio estado ni tu propio rol. Pídeselo a otro propietario.',
  });

export const platformLastOwnerError = () =>
  new ConflictException({
    code: PLATFORM_LAST_OWNER_CODE,
    message:
      'Debe quedar al menos un propietario activo en la plataforma. Asciende primero a otra persona.',
  });

export const platformAdminEmailInUseError = () =>
  new ConflictException({
    code: PLATFORM_ADMIN_EMAIL_IN_USE_CODE,
    message:
      'Ese correo ya pertenece a una cuenta existente. Usa otro correo para la persona nueva.',
  });

export const platformAdminPasswordRejectedError = () =>
  new BadRequestException({
    code: PASSWORD_REJECTED_CODE,
    message:
      'La contraseña no cumple los requisitos de seguridad. Usa al menos 8 caracteres y evita contraseñas comunes.',
  });

export const authIdentityRejectedError = () =>
  new BadRequestException({
    code: AUTH_IDENTITY_REJECTED_CODE,
    message:
      'No se pudo crear la cuenta con el correo y la contraseña entregados.',
  });
