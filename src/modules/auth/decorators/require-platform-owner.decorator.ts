import { UseGuards } from '@nestjs/common';
import { PlatformOwnerGuard } from '../guards/platform-owner.guard';

export const RequirePlatformOwner = () => UseGuards(PlatformOwnerGuard);
