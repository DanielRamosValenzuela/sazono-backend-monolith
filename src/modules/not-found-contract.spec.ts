import { NotFoundException } from '@nestjs/common';
import { GetCurrentBillService } from './billing/application/get-current-bill.service';
import { AbandonTableSessionService } from './floor/application/abandon-table-session.service';
import { AssignTableSessionService } from './floor/application/assign-table-session.service';
import { CloseTableSessionService } from './floor/application/close-table-session.service';
import { DeleteTableZoneService } from './floor/application/delete-table-zone.service';
import { GetCurrentTableSessionService } from './floor/application/get-current-table-session.service';
import { MoveTableSessionService } from './floor/application/move-table-session.service';
import { OpenTableSessionService } from './floor/application/open-table-session.service';
import { RenameCounterSessionService } from './floor/application/rename-counter-session.service';
import { RenameTableZoneService } from './floor/application/rename-table-zone.service';
import { SetTableZoneService } from './floor/application/set-table-zone.service';
import { SetZoneStaffService } from './floor/application/set-zone-staff.service';
import { UpdateStationTicketStatusService } from './kitchen/application/update-station-ticket-status.service';
import { CreateMenuCategoryService } from './menus/application/create-menu-category.service';
import { CreateMenuItemService } from './menus/application/create-menu-item.service';
import { CreateModifierOptionService } from './menus/application/create-modifier-option.service';
import { DeleteMenuService } from './menus/application/delete-menu.service';
import { DuplicateMenuService } from './menus/application/duplicate-menu.service';
import { GetMenuDetailService } from './menus/application/get-menu-detail.service';
import { PublishMenuService } from './menus/application/publish-menu.service';
import { RemoveMenuItemImageService } from './menus/application/remove-menu-item-image.service';
import { RemoveModifierOptionImageService } from './menus/application/remove-modifier-option-image.service';
import { ReorderMenuCategoriesService } from './menus/application/reorder-menu-categories.service';
import { ReorderMenuItemsService } from './menus/application/reorder-menu-items.service';
import { SetMenuItemModifierGroupsService } from './menus/application/set-menu-item-modifier-groups.service';
import { UpdateMenuCategoryService } from './menus/application/update-menu-category.service';
import { UpdateMenuItemService } from './menus/application/update-menu-item.service';
import { UpdateMenuService } from './menus/application/update-menu.service';
import { UpdateModifierGroupService } from './menus/application/update-modifier-group.service';
import { UpdateModifierOptionService } from './menus/application/update-modifier-option.service';
import { UpdatePreparationStationService } from './menus/application/update-preparation-station.service';
import { UploadMenuItemImageService } from './menus/application/upload-menu-item-image.service';
import { UploadModifierOptionImageService } from './menus/application/upload-modifier-option-image.service';
import { UpsertMenuCategoryTranslationService } from './menus/application/upsert-menu-category-translation.service';
import { UpsertMenuItemTranslationService } from './menus/application/upsert-menu-item-translation.service';
import { UpsertModifierTranslationService } from './menus/application/upsert-modifier-translation.service';
import { CancelOrderService } from './orders/application/cancel-order.service';
import { CreateWaiterOrderService } from './orders/application/create-waiter-order.service';
import { DeliverOrderService } from './orders/application/deliver-order.service';
import { GetOrderDetailService } from './orders/application/get-order-detail.service';
import { ListSessionOrdersService } from './orders/application/list-session-orders.service';
import { CreateBillSplitService } from './payments/application/create-bill-split.service';
import { GetCurrentBillSplitService } from './payments/application/get-current-bill-split.service';
import { ListBillPaymentsService } from './payments/application/list-bill-payments.service';
import { PayBillService } from './payments/application/pay-bill.service';

type Callable = jest.Mock & Record<string, unknown>;

function universalMock(): unknown {
  const handler: ProxyHandler<Callable> = {
    get(_target, property) {
      if (typeof property !== 'string' || property === 'then') {
        return undefined;
      }

      if (property === '$transaction') {
        return (callback: (tx: unknown) => unknown) => callback(proxy);
      }

      return universalMock();
    },
    apply() {
      return Promise.resolve(null);
    },
  };
  const proxy: unknown = new Proxy(jest.fn() as Callable, handler);

  return proxy;
}

type Subject = Record<string, (...args: unknown[]) => Promise<unknown>>;

const authUser = {
  sub: 'auth-1',
  profileType: 'staff',
  profileId: 'staff-1',
  restaurantId: 'restaurant-1',
};

const IMAGE = {
  buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
  mimetype: 'image/png',
  size: 9,
};

const CASES: Array<[new (...args: never[]) => object, string, string]> = [
  [GetCurrentBillService, 'execute', 'TABLE_SESSION_NOT_FOUND'],
  [AbandonTableSessionService, 'execute', 'TABLE_SESSION_NOT_FOUND'],
  [AssignTableSessionService, 'execute', 'TABLE_SESSION_NOT_FOUND'],
  [CloseTableSessionService, 'execute', 'TABLE_SESSION_NOT_FOUND'],
  [DeleteTableZoneService, 'execute', 'ZONE_NOT_FOUND'],
  [GetCurrentTableSessionService, 'execute', 'TABLE_NOT_FOUND'],
  [MoveTableSessionService, 'execute', 'TABLE_SESSION_NOT_FOUND'],
  [OpenTableSessionService, 'execute', 'TABLE_NOT_FOUND'],
  [RenameCounterSessionService, 'execute', 'TABLE_SESSION_NOT_FOUND'],
  [RenameTableZoneService, 'execute', 'ZONE_NOT_FOUND'],
  [SetTableZoneService, 'execute', 'TABLE_NOT_FOUND'],
  [SetZoneStaffService, 'execute', 'ZONE_NOT_FOUND'],
  [UpdateStationTicketStatusService, 'execute', 'STATION_TICKET_NOT_FOUND'],
  [CreateMenuCategoryService, 'execute', 'MENU_NOT_FOUND'],
  [CreateMenuItemService, 'execute', 'MENU_CATEGORY_NOT_FOUND'],
  [CreateModifierOptionService, 'execute', 'MODIFIER_GROUP_NOT_FOUND'],
  [DeleteMenuService, 'execute', 'MENU_NOT_FOUND'],
  [DuplicateMenuService, 'execute', 'MENU_NOT_FOUND'],
  [GetMenuDetailService, 'execute', 'MENU_NOT_FOUND'],
  [PublishMenuService, 'execute', 'MENU_NOT_FOUND'],
  [RemoveMenuItemImageService, 'execute', 'MENU_ITEM_NOT_FOUND'],
  [RemoveModifierOptionImageService, 'execute', 'MODIFIER_OPTION_NOT_FOUND'],
  [ReorderMenuCategoriesService, 'execute', 'MENU_NOT_FOUND'],
  [ReorderMenuItemsService, 'execute', 'MENU_CATEGORY_NOT_FOUND'],
  [SetMenuItemModifierGroupsService, 'execute', 'MENU_ITEM_NOT_FOUND'],
  [UpdateMenuCategoryService, 'execute', 'MENU_CATEGORY_NOT_FOUND'],
  [UpdateMenuItemService, 'execute', 'MENU_ITEM_NOT_FOUND'],
  [UpdateMenuService, 'execute', 'MENU_NOT_FOUND'],
  [UpdateModifierGroupService, 'execute', 'MODIFIER_GROUP_NOT_FOUND'],
  [UpdateModifierOptionService, 'execute', 'MODIFIER_OPTION_NOT_FOUND'],
  [UpdatePreparationStationService, 'execute', 'PREPARATION_STATION_NOT_FOUND'],
  [UploadMenuItemImageService, 'execute', 'MENU_ITEM_NOT_FOUND'],
  [UploadModifierOptionImageService, 'execute', 'MODIFIER_OPTION_NOT_FOUND'],
  [UpsertMenuCategoryTranslationService, 'execute', 'MENU_CATEGORY_NOT_FOUND'],
  [UpsertMenuItemTranslationService, 'execute', 'MENU_ITEM_NOT_FOUND'],
  [
    UpsertModifierTranslationService,
    'executeForGroup',
    'MODIFIER_GROUP_NOT_FOUND',
  ],
  [
    UpsertModifierTranslationService,
    'executeForOption',
    'MODIFIER_OPTION_NOT_FOUND',
  ],
  [CancelOrderService, 'execute', 'ORDER_NOT_FOUND'],
  [CreateWaiterOrderService, 'execute', 'TABLE_SESSION_NOT_FOUND'],
  [DeliverOrderService, 'execute', 'ORDER_NOT_FOUND'],
  [GetOrderDetailService, 'execute', 'ORDER_NOT_FOUND'],
  [ListSessionOrdersService, 'execute', 'TABLE_SESSION_NOT_FOUND'],
  [CreateBillSplitService, 'executeForStaff', 'BILL_NOT_FOUND'],
  [GetCurrentBillSplitService, 'executeForStaff', 'BILL_NOT_FOUND'],
  [ListBillPaymentsService, 'execute', 'BILL_NOT_FOUND'],
  [PayBillService, 'execute', 'BILL_NOT_FOUND'],
];

describe('recursos inexistentes responden 404 con codigo estable', () => {
  it.each(
    CASES.map(([Service, method, code]) => ({
      name: Service.name,
      Service,
      method,
      code,
    })),
  )('$name.$method lanza $code', async ({ Service, method, code }) => {
    const args = Array.from({ length: Service.length }, () => universalMock());
    const service = new Service(...(args as never[])) as unknown as Subject;

    const thirdArg = Service.name.startsWith('Upsert') ? 'en' : IMAGE;

    const failure = await service[method](authUser, 'missing-id', thirdArg, {
      tableSessionId: 'missing-id',
      tableId: 'missing-id',
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(NotFoundException);
    expect((failure as NotFoundException).getResponse()).toMatchObject({
      code,
    });
  });
});
