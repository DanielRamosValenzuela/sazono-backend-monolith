import { SetMetadata } from '@nestjs/common';

export const ALLOW_IMPERSONATION_WRITE_KEY = 'allow_impersonation_write';
export const NO_IMPERSONATION_KEY = 'no_impersonation';

export type NoImpersonationScope = 'always' | 'csv';

export const AllowImpersonationWrite = () =>
  SetMetadata(ALLOW_IMPERSONATION_WRITE_KEY, true);

export const NoImpersonation = (scope: NoImpersonationScope = 'always') =>
  SetMetadata(NO_IMPERSONATION_KEY, scope);
