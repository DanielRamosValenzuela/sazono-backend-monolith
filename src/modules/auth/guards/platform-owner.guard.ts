import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import {
  PlatformAccessService,
  platformOwnerRequiredError,
} from '../../../common/platform-access/platform-access.service';
import type { MaybeAuthenticatedRequest } from '../interfaces/authenticated-request.interface';

@Injectable()
export class PlatformOwnerGuard implements CanActivate {
  constructor(private readonly platformAccess: PlatformAccessService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const { user } = context
      .switchToHttp()
      .getRequest<MaybeAuthenticatedRequest>();

    if (!user || !(await this.platformAccess.isActiveOwner(user))) {
      throw platformOwnerRequiredError();
    }

    return true;
  }
}
