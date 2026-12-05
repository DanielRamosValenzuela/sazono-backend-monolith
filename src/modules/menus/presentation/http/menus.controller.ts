import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UploadedFile,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { buildVersionedControllerPath } from '../../../../common/http/api-version';
import { LocalePipe } from '../../../../common/http/locale.pipe';
import { CurrentAuthUser } from '../../../auth/decorators/current-auth-user.decorator';
import { RequireProfileType } from '../../../auth/decorators/require-profile-type.decorator';
import { LoginProfileType } from '../../../auth/dto/login.dto';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { ProfileTypeGuard } from '../../../auth/guards/profile-type.guard';
import { ImageUpload } from './image-upload.decorator';
import type { JwtPayload } from '../../../auth/interfaces/jwt-payload.interface';
import { CreateMenuCategoryService } from '../../application/create-menu-category.service';
import { CreateMenuItemService } from '../../application/create-menu-item.service';
import { CreateMenuService } from '../../application/create-menu.service';
import { CreateModifierGroupService } from '../../application/create-modifier-group.service';
import { CreateModifierOptionService } from '../../application/create-modifier-option.service';
import { CreatePreparationStationService } from '../../application/create-preparation-station.service';
import { DeleteMenuCategoryService } from '../../application/delete-menu-category.service';
import { DeleteMenuCategoryTranslationService } from '../../application/delete-menu-category-translation.service';
import { DeleteMenuItemService } from '../../application/delete-menu-item.service';
import { DeleteMenuItemTranslationService } from '../../application/delete-menu-item-translation.service';
import { DeleteMenuService } from '../../application/delete-menu.service';
import { DeleteModifierGroupService } from '../../application/delete-modifier-group.service';
import { DeleteModifierTranslationService } from '../../application/delete-modifier-translation.service';
import { DeleteModifierOptionService } from '../../application/delete-modifier-option.service';
import { DuplicateMenuService } from '../../application/duplicate-menu.service';
import { GetMenuDetailService } from '../../application/get-menu-detail.service';
import { GetPublishedMenuForStaffService } from '../../application/get-published-menu-for-staff.service';
import { ListMenusService } from '../../application/list-menus.service';
import { ListModifierGroupsService } from '../../application/list-modifier-groups.service';
import { ListPreparationStationsService } from '../../application/list-preparation-stations.service';
import { PublishMenuService } from '../../application/publish-menu.service';
import { SetMenuItemModifierGroupsService } from '../../application/set-menu-item-modifier-groups.service';
import { UpdatePreparationStationService } from '../../application/update-preparation-station.service';
import { RemoveModifierOptionImageService } from '../../application/remove-modifier-option-image.service';
import { RemoveMenuItemImageService } from '../../application/remove-menu-item-image.service';
import { ReorderMenuCategoriesService } from '../../application/reorder-menu-categories.service';
import { ReorderMenuItemsService } from '../../application/reorder-menu-items.service';
import { UpdateMenuService } from '../../application/update-menu.service';
import { SetMenuCategoryAvailabilityService } from '../../application/set-menu-category-availability.service';
import { UpdateMenuCategoryService } from '../../application/update-menu-category.service';
import { UpdateMenuItemAvailabilityService } from '../../application/update-menu-item-availability.service';
import { UpdateMenuItemService } from '../../application/update-menu-item.service';
import { UpdateModifierGroupService } from '../../application/update-modifier-group.service';
import { UpdateModifierOptionAvailabilityService } from '../../application/update-modifier-option-availability.service';
import { UpdateModifierOptionService } from '../../application/update-modifier-option.service';
import { UploadModifierOptionImageService } from '../../application/upload-modifier-option-image.service';
import { UploadMenuItemImageService } from '../../application/upload-menu-item-image.service';
import { UpsertMenuCategoryTranslationService } from '../../application/upsert-menu-category-translation.service';
import { UpsertMenuItemTranslationService } from '../../application/upsert-menu-item-translation.service';
import { UpsertModifierTranslationService } from '../../application/upsert-modifier-translation.service';
import {
  CreateMenuCategoryDto,
  CreateMenuDto,
  CreateMenuItemDto,
  CreateModifierGroupDto,
  CategoryAvailabilityResponseDto,
  CreateModifierOptionDto,
  CreatePreparationStationDto,
  DeleteMenuCategoryQueryDto,
  DeleteModifierGroupQueryDto,
  DuplicateMenuDto,
  ListMenusQueryDto,
  ListModifierGroupsQueryDto,
  ListPreparationStationsQueryDto,
  MenuCategoryResponseDto,
  MenuDetailResponseDto,
  PublishMenuResponseDto,
  MenuItemAvailabilityResponseDto,
  MenuItemResponseDto,
  MenuListItemResponseDto,
  MenuPublishCheckResponseDto,
  ModifierGroupResponseDto,
  ModifierOptionResponseDto,
  PreparationStationResponseDto,
  ReorderMenuCategoriesDto,
  ReorderMenuItemsDto,
  SetCategoryAvailabilityDto,
  SetMenuItemModifierGroupsDto,
  StaffPublishedMenuResponseDto,
  UpdateAvailabilityDto,
  UpdateMenuCategoryDto,
  UpdateMenuDto,
  UpdateMenuItemDto,
  UpdateModifierGroupDto,
  UpdateModifierOptionDto,
  UpdatePreparationStationDto,
  UpsertCategoryTranslationDto,
  UpsertItemTranslationDto,
  UpsertModifierTranslationDto,
} from './dto/menus.dto';

@ApiTags('menus')
@ApiBearerAuth()
@Controller(buildVersionedControllerPath('menus'))
export class MenusController {
  constructor(
    private readonly createPreparationStationService: CreatePreparationStationService,
    private readonly listPreparationStationsService: ListPreparationStationsService,
    private readonly updatePreparationStationService: UpdatePreparationStationService,
    private readonly createMenuService: CreateMenuService,
    private readonly listMenusService: ListMenusService,
    private readonly getMenuDetailService: GetMenuDetailService,
    private readonly getPublishedMenuForStaffService: GetPublishedMenuForStaffService,
    private readonly createMenuCategoryService: CreateMenuCategoryService,
    private readonly createMenuItemService: CreateMenuItemService,
    private readonly updateMenuCategoryService: UpdateMenuCategoryService,
    private readonly updateMenuItemService: UpdateMenuItemService,
    private readonly updateMenuItemAvailabilityService: UpdateMenuItemAvailabilityService,
    private readonly createModifierGroupService: CreateModifierGroupService,
    private readonly updateModifierGroupService: UpdateModifierGroupService,
    private readonly listModifierGroupsService: ListModifierGroupsService,
    private readonly createModifierOptionService: CreateModifierOptionService,
    private readonly updateModifierOptionService: UpdateModifierOptionService,
    private readonly updateModifierOptionAvailabilityService: UpdateModifierOptionAvailabilityService,
    private readonly setMenuItemModifierGroupsService: SetMenuItemModifierGroupsService,
    private readonly reorderMenuCategoriesService: ReorderMenuCategoriesService,
    private readonly reorderMenuItemsService: ReorderMenuItemsService,
    private readonly uploadMenuItemImageService: UploadMenuItemImageService,
    private readonly removeMenuItemImageService: RemoveMenuItemImageService,
    private readonly uploadModifierOptionImageService: UploadModifierOptionImageService,
    private readonly removeModifierOptionImageService: RemoveModifierOptionImageService,
    private readonly upsertMenuCategoryTranslationService: UpsertMenuCategoryTranslationService,
    private readonly upsertMenuItemTranslationService: UpsertMenuItemTranslationService,
    private readonly publishMenuService: PublishMenuService,
    private readonly duplicateMenuService: DuplicateMenuService,
    private readonly deleteMenuService: DeleteMenuService,
    private readonly deleteMenuCategoryTranslationService: DeleteMenuCategoryTranslationService,
    private readonly deleteMenuItemTranslationService: DeleteMenuItemTranslationService,
    private readonly updateMenuService: UpdateMenuService,
    private readonly deleteMenuCategoryService: DeleteMenuCategoryService,
    private readonly deleteMenuItemService: DeleteMenuItemService,
    private readonly deleteModifierGroupService: DeleteModifierGroupService,
    private readonly deleteModifierOptionService: DeleteModifierOptionService,
    private readonly setMenuCategoryAvailabilityService: SetMenuCategoryAvailabilityService,
    private readonly upsertModifierTranslationService: UpsertModifierTranslationService,
    private readonly deleteModifierTranslationService: DeleteModifierTranslationService,
  ) {}

  @Post('preparation-stations')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary: 'Crea una estacion de preparacion operativa para una sucursal.',
  })
  createPreparationStation(
    @CurrentAuthUser() authUser: JwtPayload,
    @Body() dto: CreatePreparationStationDto,
  ): Promise<PreparationStationResponseDto> {
    return this.createPreparationStationService.execute(authUser, dto);
  }

  @Get('preparation-stations')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Lista las estaciones de preparacion de una sucursal. Lectura para admin, supervisor, cocina y barra.',
  })
  listPreparationStations(
    @CurrentAuthUser() authUser: JwtPayload,
    @Query() query: ListPreparationStationsQueryDto,
  ): Promise<PreparationStationResponseDto[]> {
    return this.listPreparationStationsService.execute(authUser, query);
  }

  @Patch('preparation-stations/:preparationStationId')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Edita nombre, tipo o estado (activar/desactivar) de una estacion de preparacion.',
  })
  updatePreparationStation(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('preparationStationId', ParseUUIDPipe) preparationStationId: string,
    @Body() dto: UpdatePreparationStationDto,
  ): Promise<PreparationStationResponseDto> {
    return this.updatePreparationStationService.execute(
      authUser,
      preparationStationId,
      dto,
    );
  }

  @Post()
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary: 'Crea una nueva version draft de carta para una sucursal.',
  })
  createMenu(
    @CurrentAuthUser() authUser: JwtPayload,
    @Body() dto: CreateMenuDto,
  ): Promise<MenuListItemResponseDto> {
    return this.createMenuService.execute(authUser, dto);
  }

  @Get()
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary: 'Lista las versiones de carta disponibles en una sucursal.',
  })
  listMenus(
    @CurrentAuthUser() authUser: JwtPayload,
    @Query() query: ListMenusQueryDto,
  ): Promise<MenuListItemResponseDto[]> {
    return this.listMenusService.execute(authUser, query);
  }

  @Get('modifier-groups')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary: 'Lista los grupos de modificadores disponibles en una sucursal.',
  })
  listModifierGroups(
    @CurrentAuthUser() authUser: JwtPayload,
    @Query() query: ListModifierGroupsQueryDto,
  ): Promise<ModifierGroupResponseDto[]> {
    return this.listModifierGroupsService.execute(authUser, query);
  }

  @Get('published')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Retorna la carta publicada de la sucursal para tomar pedidos (todos los roles operativos), incluyendo items agotados.',
  })
  getPublishedMenuForStaff(
    @CurrentAuthUser() authUser: JwtPayload,
    @Query() query: ListMenusQueryDto,
  ): Promise<StaffPublishedMenuResponseDto> {
    return this.getPublishedMenuForStaffService.execute(authUser, query);
  }

  @Get(':menuId')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary: 'Retorna el detalle de una carta con categorias e items.',
  })
  getMenuDetail(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('menuId', ParseUUIDPipe) menuId: string,
  ): Promise<MenuDetailResponseDto> {
    return this.getMenuDetailService.execute(authUser, menuId);
  }

  @Post(':menuId/categories')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary: 'Agrega una categoria a una carta en estado draft.',
  })
  createMenuCategory(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('menuId', ParseUUIDPipe) menuId: string,
    @Body() dto: CreateMenuCategoryDto,
  ): Promise<MenuCategoryResponseDto> {
    return this.createMenuCategoryService.execute(authUser, menuId, dto);
  }

  @Patch('categories/:menuCategoryId')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Edita nombre, orden o estado (activa/oculta/archivada) de una categoria en una carta draft.',
  })
  updateMenuCategory(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('menuCategoryId', ParseUUIDPipe) menuCategoryId: string,
    @Body() dto: UpdateMenuCategoryDto,
  ): Promise<MenuCategoryResponseDto> {
    return this.updateMenuCategoryService.execute(
      authUser,
      menuCategoryId,
      dto,
    );
  }

  @Patch('categories/:menuCategoryId/availability')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Define o quita la ventana horaria (dias y horas) de una categoria, sobre una carta en borrador o publicada. Solo ADMIN de la sucursal.',
  })
  setMenuCategoryAvailability(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('menuCategoryId', ParseUUIDPipe) menuCategoryId: string,
    @Body() dto: SetCategoryAvailabilityDto,
  ): Promise<CategoryAvailabilityResponseDto> {
    return this.setMenuCategoryAvailabilityService.execute(
      authUser,
      menuCategoryId,
      dto,
    );
  }

  @Put('categories/:menuCategoryId/translations/:locale')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Crea o reemplaza la traduccion de nombre de una categoria para el locale indicado, sobre una carta draft.',
  })
  upsertMenuCategoryTranslation(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('menuCategoryId', ParseUUIDPipe) menuCategoryId: string,
    @Param('locale', LocalePipe) locale: string,
    @Body() dto: UpsertCategoryTranslationDto,
  ): Promise<{ locale: string; name: string; description: string | null }> {
    return this.upsertMenuCategoryTranslationService.execute(
      authUser,
      menuCategoryId,
      locale,
      dto,
    );
  }

  @Delete('categories/:menuCategoryId/translations/:locale')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Elimina la traduccion de una categoria para el locale indicado, sobre una carta draft.',
  })
  deleteMenuCategoryTranslation(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('menuCategoryId', ParseUUIDPipe) menuCategoryId: string,
    @Param('locale', LocalePipe) locale: string,
  ): Promise<void> {
    return this.deleteMenuCategoryTranslationService.execute(
      authUser,
      menuCategoryId,
      locale,
    );
  }

  @Patch(':menuId/categories/reorder')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Reordena de una vez todas las categorias de una carta draft segun el arreglo de ids recibido.',
  })
  reorderMenuCategories(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('menuId', ParseUUIDPipe) menuId: string,
    @Body() dto: ReorderMenuCategoriesDto,
  ): Promise<{ reorderedCount: number }> {
    return this.reorderMenuCategoriesService.execute(authUser, menuId, dto);
  }

  @Post('categories/:menuCategoryId/items')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary: 'Agrega un item a una categoria de carta en estado draft.',
  })
  createMenuItem(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('menuCategoryId', ParseUUIDPipe) menuCategoryId: string,
    @Body() dto: CreateMenuItemDto,
  ): Promise<MenuItemResponseDto> {
    return this.createMenuItemService.execute(authUser, menuCategoryId, dto);
  }

  @Patch('items/:menuItemId')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Edita nombre, precio, descripcion, estacion o disponibilidad de un item en una carta draft.',
  })
  updateMenuItem(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('menuItemId', ParseUUIDPipe) menuItemId: string,
    @Body() dto: UpdateMenuItemDto,
  ): Promise<MenuItemResponseDto> {
    return this.updateMenuItemService.execute(authUser, menuItemId, dto);
  }

  @Patch('items/:menuItemId/availability')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Marca un item como agotado o lo reactiva, tambien sobre la carta publicada. ADMIN, SUPERVISOR, CASHIER, KITCHEN y BAR.',
  })
  updateMenuItemAvailability(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('menuItemId', ParseUUIDPipe) menuItemId: string,
    @Body() dto: UpdateAvailabilityDto,
  ): Promise<MenuItemAvailabilityResponseDto> {
    return this.updateMenuItemAvailabilityService.execute(
      authUser,
      menuItemId,
      dto,
    );
  }

  @Post('modifier-groups')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Crea un grupo de modificadores para una sucursal (reutilizable entre productos).',
  })
  createModifierGroup(
    @CurrentAuthUser() authUser: JwtPayload,
    @Body() dto: CreateModifierGroupDto,
  ): Promise<ModifierGroupResponseDto> {
    return this.createModifierGroupService.execute(authUser, dto);
  }

  @Patch('modifier-groups/:modifierGroupId')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Edita nombre, tipo de seleccion o cardinalidad de un grupo de modificadores.',
  })
  updateModifierGroup(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('modifierGroupId', ParseUUIDPipe) modifierGroupId: string,
    @Body() dto: UpdateModifierGroupDto,
  ): Promise<ModifierGroupResponseDto> {
    return this.updateModifierGroupService.execute(
      authUser,
      modifierGroupId,
      dto,
    );
  }

  @Post('modifier-groups/:modifierGroupId/options')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary: 'Agrega una opcion a un grupo de modificadores.',
  })
  createModifierOption(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('modifierGroupId', ParseUUIDPipe) modifierGroupId: string,
    @Body() dto: CreateModifierOptionDto,
  ): Promise<ModifierOptionResponseDto> {
    return this.createModifierOptionService.execute(
      authUser,
      modifierGroupId,
      dto,
    );
  }

  @Patch('modifier-options/:modifierOptionId')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Edita nombre, costo adicional o disponibilidad de una opcion de modificador.',
  })
  updateModifierOption(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('modifierOptionId', ParseUUIDPipe) modifierOptionId: string,
    @Body() dto: UpdateModifierOptionDto,
  ): Promise<ModifierOptionResponseDto> {
    return this.updateModifierOptionService.execute(
      authUser,
      modifierOptionId,
      dto,
    );
  }

  @Patch('modifier-options/:modifierOptionId/availability')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Marca una opcion de modificador como agotada o la reactiva. ADMIN, SUPERVISOR, CASHIER, KITCHEN y BAR.',
  })
  updateModifierOptionAvailability(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('modifierOptionId', ParseUUIDPipe) modifierOptionId: string,
    @Body() dto: UpdateAvailabilityDto,
  ): Promise<ModifierOptionResponseDto> {
    return this.updateModifierOptionAvailabilityService.execute(
      authUser,
      modifierOptionId,
      dto,
    );
  }

  @Post('modifier-options/:modifierOptionId/image')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ImageUpload()
  @ApiOperation({
    summary:
      'Sube (o reemplaza) la foto de una opcion de modificador. Campo multipart "file", JPEG/PNG/WEBP hasta 5MB; se guarda como WebP de hasta 1200 px, sin metadatos.',
  })
  uploadModifierOptionImage(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('modifierOptionId', ParseUUIDPipe) modifierOptionId: string,
    @UploadedFile() file: Express.Multer.File | undefined,
  ): Promise<ModifierOptionResponseDto> {
    return this.uploadModifierOptionImageService.execute(
      authUser,
      modifierOptionId,
      file,
    );
  }

  @Delete('modifier-options/:modifierOptionId/image')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary: 'Quita la foto de una opcion de modificador.',
  })
  removeModifierOptionImage(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('modifierOptionId', ParseUUIDPipe) modifierOptionId: string,
  ): Promise<ModifierOptionResponseDto> {
    return this.removeModifierOptionImageService.execute(
      authUser,
      modifierOptionId,
    );
  }

  @Put('items/:menuItemId/modifier-groups')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Reemplaza de una vez el conjunto de grupos de modificadores asignados a un item.',
  })
  setMenuItemModifierGroups(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('menuItemId', ParseUUIDPipe) menuItemId: string,
    @Body() dto: SetMenuItemModifierGroupsDto,
  ): Promise<ModifierGroupResponseDto[]> {
    return this.setMenuItemModifierGroupsService.execute(
      authUser,
      menuItemId,
      dto,
    );
  }

  @Put('items/:menuItemId/translations/:locale')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Crea o reemplaza la traduccion de nombre/descripcion de un item para el locale indicado, sobre una carta draft.',
  })
  upsertMenuItemTranslation(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('menuItemId', ParseUUIDPipe) menuItemId: string,
    @Param('locale', LocalePipe) locale: string,
    @Body() dto: UpsertItemTranslationDto,
  ): Promise<{ locale: string; name: string; description: string | null }> {
    return this.upsertMenuItemTranslationService.execute(
      authUser,
      menuItemId,
      locale,
      dto,
    );
  }

  @Delete('items/:menuItemId/translations/:locale')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Elimina la traduccion de un item para el locale indicado, sobre una carta draft.',
  })
  deleteMenuItemTranslation(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('menuItemId', ParseUUIDPipe) menuItemId: string,
    @Param('locale', LocalePipe) locale: string,
  ): Promise<void> {
    return this.deleteMenuItemTranslationService.execute(
      authUser,
      menuItemId,
      locale,
    );
  }

  @Post('items/:menuItemId/media')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ImageUpload()
  @ApiOperation({
    summary:
      'Sube (o reemplaza) la imagen principal de un item en una carta draft. Campo multipart "file", JPEG/PNG/WEBP hasta 5MB; se guarda como WebP de hasta 1200 px, sin metadatos.',
  })
  uploadMenuItemImage(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('menuItemId', ParseUUIDPipe) menuItemId: string,
    @UploadedFile() file: Express.Multer.File | undefined,
  ): Promise<MenuItemResponseDto> {
    return this.uploadMenuItemImageService.execute(authUser, menuItemId, file);
  }

  @Delete('items/:menuItemId/media')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary: 'Quita la imagen principal de un item en una carta draft.',
  })
  removeMenuItemImage(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('menuItemId', ParseUUIDPipe) menuItemId: string,
  ): Promise<MenuItemResponseDto> {
    return this.removeMenuItemImageService.execute(authUser, menuItemId);
  }

  @Patch('categories/:menuCategoryId/items/reorder')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Reordena de una vez todos los items de una categoria draft segun el arreglo de ids recibido.',
  })
  reorderMenuItems(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('menuCategoryId', ParseUUIDPipe) menuCategoryId: string,
    @Body() dto: ReorderMenuItemsDto,
  ): Promise<{ reorderedCount: number }> {
    return this.reorderMenuItemsService.execute(authUser, menuCategoryId, dto);
  }

  @Get(':menuId/publish-check')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Revisa una carta draft antes de publicarla: errores que bloquean y avisos que no.',
  })
  checkMenuPublish(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('menuId', ParseUUIDPipe) menuId: string,
  ): Promise<MenuPublishCheckResponseDto> {
    return this.publishMenuService.check(authUser, menuId);
  }

  @Post(':menuId/publish')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Publica una carta draft y la deja como menu activo de la sucursal.',
  })
  publishMenu(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('menuId', ParseUUIDPipe) menuId: string,
  ): Promise<PublishMenuResponseDto> {
    return this.publishMenuService.execute(authUser, menuId);
  }

  @Post(':menuId/duplicate')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Copia una carta (cualquier estado) a una nueva version draft con categorias, items, imagenes y traducciones.',
  })
  duplicateMenu(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('menuId', ParseUUIDPipe) menuId: string,
    @Body() dto: DuplicateMenuDto,
  ): Promise<MenuDetailResponseDto> {
    return this.duplicateMenuService.execute(authUser, menuId, dto);
  }

  @Patch(':menuId')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary: 'Renombra una carta (cualquier estado).',
  })
  updateMenu(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('menuId', ParseUUIDPipe) menuId: string,
    @Body() dto: UpdateMenuDto,
  ): Promise<MenuListItemResponseDto> {
    return this.updateMenuService.execute(authUser, menuId, dto);
  }

  @Delete('categories/:menuCategoryId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Elimina una categoria de una carta draft. Con productos exige cascade=true; con subcategorias responde 409.',
  })
  deleteMenuCategory(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('menuCategoryId', ParseUUIDPipe) menuCategoryId: string,
    @Query() query: DeleteMenuCategoryQueryDto,
  ): Promise<void> {
    return this.deleteMenuCategoryService.execute(
      authUser,
      menuCategoryId,
      query,
    );
  }

  @Delete('items/:menuItemId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Elimina un item de una carta draft con su imagen, traducciones y grupos asociados.',
  })
  deleteMenuItem(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('menuItemId', ParseUUIDPipe) menuItemId: string,
  ): Promise<void> {
    return this.deleteMenuItemService.execute(authUser, menuItemId);
  }

  @Put('modifier-groups/:modifierGroupId/translations/:locale')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Crea o reemplaza la traducción del nombre de un grupo de modificadores (es o en). Se puede editar con la carta publicada.',
  })
  upsertModifierGroupTranslation(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('modifierGroupId', ParseUUIDPipe) modifierGroupId: string,
    @Param('locale', LocalePipe) locale: string,
    @Body() dto: UpsertModifierTranslationDto,
  ): Promise<{ locale: string; name: string; description: null }> {
    return this.upsertModifierTranslationService.executeForGroup(
      authUser,
      modifierGroupId,
      locale,
      dto,
    );
  }

  @Delete('modifier-groups/:modifierGroupId/translations/:locale')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Elimina la traducción del nombre de un grupo de modificadores. Es idempotente.',
  })
  deleteModifierGroupTranslation(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('modifierGroupId', ParseUUIDPipe) modifierGroupId: string,
    @Param('locale', LocalePipe) locale: string,
  ): Promise<void> {
    return this.deleteModifierTranslationService.executeForGroup(
      authUser,
      modifierGroupId,
      locale,
    );
  }

  @Put('modifier-options/:modifierOptionId/translations/:locale')
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Crea o reemplaza la traducción del nombre de una opción de modificador (es o en). Se puede editar con la carta publicada.',
  })
  upsertModifierOptionTranslation(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('modifierOptionId', ParseUUIDPipe) modifierOptionId: string,
    @Param('locale', LocalePipe) locale: string,
    @Body() dto: UpsertModifierTranslationDto,
  ): Promise<{ locale: string; name: string; description: null }> {
    return this.upsertModifierTranslationService.executeForOption(
      authUser,
      modifierOptionId,
      locale,
      dto,
    );
  }

  @Delete('modifier-options/:modifierOptionId/translations/:locale')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Elimina la traducción del nombre de una opción de modificador. Es idempotente.',
  })
  deleteModifierOptionTranslation(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('modifierOptionId', ParseUUIDPipe) modifierOptionId: string,
    @Param('locale', LocalePipe) locale: string,
  ): Promise<void> {
    return this.deleteModifierTranslationService.executeForOption(
      authUser,
      modifierOptionId,
      locale,
    );
  }

  @Delete('modifier-groups/:modifierGroupId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Elimina un grupo de modificadores con sus opciones y sub-grupos. Si esta asociado a productos responde 409 MODIFIER_GROUP_IN_USE; detach=true lo quita de cartas no publicadas.',
  })
  deleteModifierGroup(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('modifierGroupId', ParseUUIDPipe) modifierGroupId: string,
    @Query() query: DeleteModifierGroupQueryDto,
  ): Promise<void> {
    return this.deleteModifierGroupService.execute(
      authUser,
      modifierGroupId,
      query,
    );
  }

  @Delete('modifier-options/:modifierOptionId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Elimina una opcion de modificador con sus sub-grupos. Responde 409 MODIFIER_OPTION_REQUIRED si dejaria sin opciones un grupo obligatorio de la carta publicada.',
  })
  deleteModifierOption(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('modifierOptionId', ParseUUIDPipe) modifierOptionId: string,
  ): Promise<void> {
    return this.deleteModifierOptionService.execute(authUser, modifierOptionId);
  }

  @Delete(':menuId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(JwtAuthGuard, ProfileTypeGuard)
  @RequireProfileType(LoginProfileType.STAFF)
  @ApiOperation({
    summary:
      'Elimina una carta en estado draft con sus categorias, items, imagenes y traducciones.',
  })
  deleteMenu(
    @CurrentAuthUser() authUser: JwtPayload,
    @Param('menuId', ParseUUIDPipe) menuId: string,
  ): Promise<void> {
    return this.deleteMenuService.execute(authUser, menuId);
  }
}
