import { Module } from '@nestjs/common';
import { AuditModule } from '../../common/audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { ProfileTypeGuard } from '../auth/guards/profile-type.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CreateMenuCategoryService } from './application/create-menu-category.service';
import { CreateMenuItemService } from './application/create-menu-item.service';
import { CreateMenuService } from './application/create-menu.service';
import { CreateModifierGroupService } from './application/create-modifier-group.service';
import { CreateModifierOptionService } from './application/create-modifier-option.service';
import { CreatePreparationStationService } from './application/create-preparation-station.service';
import { DeleteMenuCategoryService } from './application/delete-menu-category.service';
import { DeleteMenuCategoryTranslationService } from './application/delete-menu-category-translation.service';
import { DeleteMenuItemService } from './application/delete-menu-item.service';
import { DeleteMenuItemTranslationService } from './application/delete-menu-item-translation.service';
import { DeleteMenuService } from './application/delete-menu.service';
import { DeleteModifierGroupService } from './application/delete-modifier-group.service';
import { DeleteModifierTranslationService } from './application/delete-modifier-translation.service';
import { DeleteModifierOptionService } from './application/delete-modifier-option.service';
import { DuplicateMenuService } from './application/duplicate-menu.service';
import { GetMenuDetailService } from './application/get-menu-detail.service';
import { GetPublishedMenuByQrService } from './application/get-published-menu-by-qr.service';
import { GetPublishedMenuForStaffService } from './application/get-published-menu-for-staff.service';
import { ListMenusService } from './application/list-menus.service';
import { ListModifierGroupsService } from './application/list-modifier-groups.service';
import { ListPreparationStationsService } from './application/list-preparation-stations.service';
import { PublishMenuService } from './application/publish-menu.service';
import { RemoveModifierOptionImageService } from './application/remove-modifier-option-image.service';
import { RemoveMenuItemImageService } from './application/remove-menu-item-image.service';
import { ReorderMenuCategoriesService } from './application/reorder-menu-categories.service';
import { ReorderMenuItemsService } from './application/reorder-menu-items.service';
import { SetMenuItemModifierGroupsService } from './application/set-menu-item-modifier-groups.service';
import { UpdateMenuService } from './application/update-menu.service';
import { SetMenuCategoryAvailabilityService } from './application/set-menu-category-availability.service';
import { UpdateMenuCategoryService } from './application/update-menu-category.service';
import { UpdateMenuItemAvailabilityService } from './application/update-menu-item-availability.service';
import { UpdateMenuItemService } from './application/update-menu-item.service';
import { UpdateModifierGroupService } from './application/update-modifier-group.service';
import { UpdateModifierOptionAvailabilityService } from './application/update-modifier-option-availability.service';
import { UpdateModifierOptionService } from './application/update-modifier-option.service';
import { UpdatePreparationStationService } from './application/update-preparation-station.service';
import { UploadModifierOptionImageService } from './application/upload-modifier-option-image.service';
import { UploadMenuItemImageService } from './application/upload-menu-item-image.service';
import { UpsertMenuCategoryTranslationService } from './application/upsert-menu-category-translation.service';
import { UpsertMenuItemTranslationService } from './application/upsert-menu-item-translation.service';
import { UpsertModifierTranslationService } from './application/upsert-modifier-translation.service';
import { MenusController } from './presentation/http/menus.controller';
import { QrMenuController } from './presentation/http/qr-menu.controller';
import { CopyMenuToBranchService } from './application/copy-menu-to-branch.service';
import { ExportMenuService } from './application/export-menu.service';
import { ImportMenuService } from './application/import-menu.service';
import { MenuTransferController } from './presentation/http/menu-transfer.controller';

@Module({
  imports: [AuthModule, AuditModule],
  controllers: [MenusController, QrMenuController, MenuTransferController],
  providers: [
    CreatePreparationStationService,
    ListPreparationStationsService,
    UpdatePreparationStationService,
    CreateMenuService,
    ListMenusService,
    GetMenuDetailService,
    GetPublishedMenuByQrService,
    GetPublishedMenuForStaffService,
    CreateMenuCategoryService,
    CreateMenuItemService,
    UpdateMenuCategoryService,
    SetMenuCategoryAvailabilityService,
    UpdateMenuItemService,
    UpdateMenuItemAvailabilityService,
    CreateModifierGroupService,
    UpdateModifierGroupService,
    ListModifierGroupsService,
    CreateModifierOptionService,
    UpdateModifierOptionService,
    UpdateModifierOptionAvailabilityService,
    SetMenuItemModifierGroupsService,
    ReorderMenuCategoriesService,
    ReorderMenuItemsService,
    UploadMenuItemImageService,
    RemoveMenuItemImageService,
    UploadModifierOptionImageService,
    RemoveModifierOptionImageService,
    UpsertMenuCategoryTranslationService,
    UpsertMenuItemTranslationService,
    PublishMenuService,
    DuplicateMenuService,
    DeleteMenuService,
    DeleteMenuCategoryService,
    DeleteMenuItemService,
    DeleteModifierGroupService,
    DeleteModifierOptionService,
    DeleteMenuCategoryTranslationService,
    DeleteMenuItemTranslationService,
    UpdateMenuService,
    UpsertModifierTranslationService,
    DeleteModifierTranslationService,
    JwtAuthGuard,
    ProfileTypeGuard,
    ExportMenuService,
    ImportMenuService,
    CopyMenuToBranchService,
  ],
})
export class MenusModule {}
