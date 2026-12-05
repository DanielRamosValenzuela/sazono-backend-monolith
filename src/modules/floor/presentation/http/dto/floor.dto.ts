import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  BillStatus,
  OrderStatus,
  TableSessionOpenedBySource,
  TableSessionStatus,
  TableStatus,
} from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  TABLE_ASSISTANCE_TYPES,
  type TableAssistanceType,
} from '../../../domain/table-assistance';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

const trimString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

const INTERNAL_TABLE_SESSION_OPENED_BY_SOURCES = [
  TableSessionOpenedBySource.WAITER,
  TableSessionOpenedBySource.CASHIER,
] as const;

class CurrentTableSessionSummaryDto {
  @ApiProperty({ format: 'uuid' })
  tableSessionId!: string;

  @ApiProperty({ enum: TableSessionStatus, enumName: 'TableSessionStatus' })
  status!: TableSessionStatus;

  @ApiProperty({
    enum: TableSessionOpenedBySource,
    enumName: 'TableSessionOpenedBySource',
  })
  openedBySource!: TableSessionOpenedBySource;

  @ApiProperty()
  openedAt!: string;

  @ApiProperty({ nullable: true, required: false })
  assignedStaffUserId!: string | null;

  @ApiProperty({
    nullable: true,
    required: false,
    example: 'María P.',
    description:
      'Nombre y inicial del apellido de quien atiende la mesa; solo con asignación de mesas activa.',
  })
  assignedStaffName?: string | null;

  @ApiProperty({ nullable: true, required: false })
  guestCount!: number | null;
}

export class TableAssistanceRequestDto {
  @ApiProperty({ enum: TABLE_ASSISTANCE_TYPES })
  type!: TableAssistanceType;

  @ApiProperty()
  requestedAt!: string;
}

export class RequestAssistanceDto {
  @ApiProperty({ enum: TABLE_ASSISTANCE_TYPES, example: 'WAITER' })
  @IsIn(TABLE_ASSISTANCE_TYPES)
  type!: TableAssistanceType;
}

export class AcknowledgeAssistanceDto {
  @ApiPropertyOptional({ enum: TABLE_ASSISTANCE_TYPES })
  @IsOptional()
  @IsIn(TABLE_ASSISTANCE_TYPES)
  type?: TableAssistanceType;
}

export class QrAssistanceResponseDto {
  @ApiProperty({ enum: TABLE_ASSISTANCE_TYPES })
  type!: TableAssistanceType;

  @ApiProperty()
  requestedAt!: string;

  @ApiProperty({
    description:
      'true cuando ya habia un aviso reciente del mismo tipo y no se volvio a notificar al staff.',
  })
  alreadyRequested!: boolean;
}

export class CreateTableDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  branchId!: string;

  @ApiProperty({ example: 'M01', maxLength: 20 })
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  code!: string;

  @ApiProperty({ example: 'Mesa terraza 1', maxLength: 60 })
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  name!: string;

  @ApiPropertyOptional({ example: 4 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  capacity?: number;
}

export class ListTablesQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  branchId!: string;
}

export class OpenTableSessionDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  tableId!: string;

  @ApiProperty({
    enum: INTERNAL_TABLE_SESSION_OPENED_BY_SOURCES,
    enumName: 'InternalTableSessionOpenedBySource',
  })
  @IsIn(INTERNAL_TABLE_SESSION_OPENED_BY_SOURCES)
  openedBySource!: TableSessionOpenedBySource;

  @ApiProperty({ example: 4 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(30)
  guestCount!: number;
}

export class CloseTableSessionDto {
  @ApiPropertyOptional({
    example: 'Cuenta cerrada manualmente por caja.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(250)
  closeReason?: string;

  @ApiPropertyOptional({
    description:
      'Confirma el cierre aunque queden ordenes sin entregar en cocina: se marcan como entregadas. Requiere rol ADMIN, SUPERVISOR o CASHIER.',
  })
  @IsOptional()
  @IsBoolean()
  force?: boolean;
}

export class AbandonTableSessionDto {
  @ApiProperty({
    example: 'Los clientes se retiraron sin pagar. Reportado por mesero.',
  })
  @IsString()
  @MaxLength(250)
  closeReason!: string;
}

export class AssignTableSessionDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Staff a asignar. Si se omite, el solicitante se autoasigna la mesa ("tomar esta mesa"). Asignar a otro staff requiere rol ADMIN o SUPERVISOR.',
  })
  @IsOptional()
  @IsUUID()
  staffUserId?: string;
}

export class TableSessionResponseDto {
  @ApiProperty({ format: 'uuid' })
  tableSessionId!: string;

  @ApiProperty({ format: 'uuid' })
  tableId!: string;

  @ApiProperty({ format: 'uuid' })
  branchId!: string;

  @ApiProperty({ enum: TableSessionStatus, enumName: 'TableSessionStatus' })
  status!: TableSessionStatus;

  @ApiProperty({
    enum: TableSessionOpenedBySource,
    enumName: 'TableSessionOpenedBySource',
  })
  openedBySource!: TableSessionOpenedBySource;

  @ApiProperty()
  openedAt!: string;

  @ApiProperty({ nullable: true, required: false })
  closeReason!: string | null;

  @ApiProperty({ nullable: true, required: false })
  closedAt!: string | null;

  @ApiProperty({ nullable: true, required: false })
  assignedStaffUserId!: string | null;

  @ApiProperty({
    nullable: true,
    required: false,
    example: 'María P.',
    description:
      'Nombre y inicial del apellido de quien atiende la mesa; solo con asignación de mesas activa.',
  })
  assignedStaffName?: string | null;

  @ApiProperty({ nullable: true, required: false })
  guestCount!: number | null;
}

export class TableResponseDto {
  @ApiProperty({ format: 'uuid' })
  tableId!: string;

  @ApiProperty({ format: 'uuid' })
  branchId!: string;

  @ApiProperty()
  code!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ nullable: true, required: false })
  capacity!: number | null;

  @ApiProperty({ enum: TableStatus, enumName: 'TableStatus' })
  status!: TableStatus;

  @ApiProperty()
  qrToken!: string;

  @ApiProperty({ nullable: true, required: false, format: 'uuid' })
  zoneId!: string | null;

  @ApiPropertyOptional({
    type: CurrentTableSessionSummaryDto,
    nullable: true,
  })
  currentSession!: CurrentTableSessionSummaryDto | null;

  @ApiPropertyOptional({
    type: [TableAssistanceRequestDto],
    description:
      'Avisos pendientes del comensal (llamar al mesero, pedir la cuenta) para la sesion actual.',
  })
  assistanceRequests?: TableAssistanceRequestDto[];
}

export class CreateTableZoneDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  branchId!: string;

  @ApiProperty({ example: 'Terraza' })
  @Transform(trimString)
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  name!: string;
}

export class RenameTableZoneDto {
  @ApiProperty({ example: 'Terraza' })
  @Transform(trimString)
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  name!: string;
}

export class SetTableZoneDto {
  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  zoneId?: string | null;
}

export class SetZoneStaffDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @IsUUID('4', { each: true })
  staffUserIds!: string[];
}

export class TableZoneResponseDto {
  @ApiProperty({ format: 'uuid' })
  zoneId!: string;

  @ApiProperty({ format: 'uuid' })
  branchId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ type: [String] })
  tableIds!: string[];

  @ApiProperty({ type: [String] })
  staffUserIds!: string[];
}

export class BranchStaffMemberResponseDto {
  @ApiProperty({ format: 'uuid' })
  staffUserId!: string;

  @ApiProperty()
  firstName!: string;

  @ApiProperty()
  lastName!: string;
}

export class OpenCounterSessionDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  branchId!: string;

  @ApiPropertyOptional({ example: 'Ana', maxLength: 40 })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(40)
  customerLabel?: string;
}

export class RenameCounterSessionDto {
  @ApiProperty({
    example: 'Ana',
    maxLength: 40,
    description: 'Cadena vacia borra el nombre.',
  })
  @Transform(trimString)
  @IsString()
  @MaxLength(40)
  customerLabel!: string;
}

export class ListCounterSessionsQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  branchId!: string;

  @ApiPropertyOptional({
    description: 'Si es true, solo los tickets abiertos por el solicitante.',
  })
  @IsOptional()
  @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => {
    const raw = obj[key];

    if (raw === 'true' || raw === true) {
      return true;
    }

    return raw === 'false' || raw === false ? false : raw;
  })
  @IsBoolean()
  mine?: boolean;
}

export class CounterSessionResponseDto {
  @ApiProperty({ format: 'uuid' })
  tableSessionId!: string;

  @ApiProperty({ format: 'uuid' })
  tableId!: string;

  @ApiProperty({ format: 'uuid' })
  branchId!: string;

  @ApiProperty({ format: 'uuid', nullable: true })
  billId!: string | null;

  @ApiProperty({ example: 12 })
  ticketNumber!: number;

  @ApiProperty({ nullable: true })
  customerLabel!: string | null;

  @ApiProperty({ enum: TableSessionStatus, enumName: 'TableSessionStatus' })
  status!: TableSessionStatus;

  @ApiProperty({ nullable: true })
  openedByStaffUserId!: string | null;

  @ApiProperty({ nullable: true })
  assignedStaffUserId!: string | null;

  @ApiProperty()
  openedAt!: string;
}

export class CounterSessionBillDto {
  @ApiProperty({ enum: BillStatus, enumName: 'BillStatus' })
  status!: BillStatus;

  @ApiProperty({ example: '0.00' })
  discount!: string;

  @ApiProperty({ example: '4500.00' })
  total!: string;

  @ApiProperty({ example: '1000.00' })
  paid!: string;

  @ApiProperty({ example: '3500.00' })
  remaining!: string;
}

export class CounterSessionOrderSummaryDto {
  @ApiProperty({ format: 'uuid' })
  orderId!: string;

  @ApiProperty({ enum: OrderStatus, enumName: 'OrderStatus' })
  status!: OrderStatus;
}

export const COUNTER_READINESS_VALUES = [
  'EMPTY',
  'WAITING',
  'PREPARING',
  'PARTIALLY_READY',
  'READY',
  'DELIVERED',
] as const;

export class CounterSessionListItemDto {
  @ApiProperty({ format: 'uuid' })
  tableSessionId!: string;

  @ApiProperty({ format: 'uuid' })
  billId!: string;

  @ApiProperty({
    format: 'uuid',
    nullable: true,
    description:
      'Cobro con terminal de tarjeta en curso (PENDING, SENT o UNKNOWN) sobre la cuenta, o null si no hay ninguno.',
  })
  activeTerminalChargeId!: string | null;

  @ApiProperty({ example: 12 })
  ticketNumber!: number;

  @ApiProperty({ nullable: true })
  customerLabel!: string | null;

  @ApiProperty({ enum: TableSessionStatus, enumName: 'TableSessionStatus' })
  status!: TableSessionStatus;

  @ApiProperty({ nullable: true })
  openedByStaffUserId!: string | null;

  @ApiProperty()
  openedAt!: string;

  @ApiProperty({ type: CounterSessionBillDto })
  bill!: CounterSessionBillDto;

  @ApiProperty({ type: [CounterSessionOrderSummaryDto] })
  orders!: CounterSessionOrderSummaryDto[];

  @ApiProperty({
    enum: COUNTER_READINESS_VALUES,
    enumName: 'CounterReadiness',
  })
  readiness!: (typeof COUNTER_READINESS_VALUES)[number];

  @ApiPropertyOptional({
    description: 'Cuando readiness es READY: momento en que quedo listo.',
  })
  readyAt?: string;
}

export const COUNTER_BOARD_SECTION_VALUES = [
  'ready',
  'active',
  'done',
] as const;

export class ListCounterBoardQueryDto extends ListCounterSessionsQueryDto {
  @ApiPropertyOptional({
    maxLength: 40,
    description:
      'Busqueda por subcadena en el numero de ticket o en el nombre del cliente. Se ignora un # inicial y no distingue mayusculas.',
  })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(40)
  q?: string;

  @ApiPropertyOptional({
    enum: COUNTER_BOARD_SECTION_VALUES,
    description:
      'Si se envia, solo esa seccion trae mesas; las otras vienen vacias y los conteos siempre vienen completos.',
  })
  @IsOptional()
  @IsIn(COUNTER_BOARD_SECTION_VALUES)
  section?: (typeof COUNTER_BOARD_SECTION_VALUES)[number];

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 200,
    default: 50,
    description: 'Maximo de mesas de cada una de las secciones ready y active.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 200,
    default: 10,
    description: 'Maximo de mesas de la seccion done.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(200)
  doneLimit?: number;
}

export class CounterBoardCountsDto {
  @ApiProperty({ example: 12 })
  total!: number;

  @ApiProperty({ example: 3 })
  ready!: number;

  @ApiProperty({ example: 5 })
  active!: number;

  @ApiProperty({ example: 4 })
  done!: number;
}

export class CounterBoardSectionsDto {
  @ApiProperty({ type: [CounterSessionListItemDto] })
  ready!: CounterSessionListItemDto[];

  @ApiProperty({ type: [CounterSessionListItemDto] })
  active!: CounterSessionListItemDto[];

  @ApiProperty({ type: [CounterSessionListItemDto] })
  done!: CounterSessionListItemDto[];
}

export class CounterBoardResponseDto {
  @ApiProperty({
    example: 12,
    description:
      'Mesas virtuales abiertas del alcance (mine aplicado, q no aplicado).',
  })
  totalOpen!: number;

  @ApiProperty({
    example: 3,
    description:
      'Mesas del alcance (mine aplicado, q no) con comida pendiente: WAITING, PREPARING, PARTIALLY_READY o READY.',
  })
  foodPending!: number;

  @ApiProperty({ type: CounterBoardCountsDto })
  counts!: CounterBoardCountsDto;

  @ApiProperty({ type: CounterBoardSectionsDto })
  sections!: CounterBoardSectionsDto;
}

export class MoveTableSessionDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'Mesa destino. Debe ser de la misma sucursal, no virtual, no deshabilitada y sin cuenta activa.',
  })
  @IsUUID()
  targetTableId!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Mesa en la que el cliente cree que está la cuenta. Permite distinguir un reintento de otra persona que ya la movió (409 TABLE_SESSION_TABLE_CHANGED).',
  })
  @IsOptional()
  @IsUUID()
  expectedTableId?: string;
}

export class MergeTableSessionsDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'Sesión que se queda con la cuenta. La sesión de la ruta es la que se absorbe.',
  })
  @IsUUID()
  targetTableSessionId!: string;
}

export class MoveTableSessionResponseDto extends TableSessionResponseDto {
  @ApiProperty({ format: 'uuid' })
  previousTableId!: string;

  @ApiProperty({
    description: 'false si la sesión ya estaba en la mesa destino (reintento).',
  })
  moved!: boolean;
}

export class MergedBillSummaryDto {
  @ApiProperty({ format: 'uuid' })
  billId!: string;

  @ApiProperty({ enum: BillStatus, enumName: 'BillStatus' })
  status!: BillStatus;

  @ApiProperty({ example: '18000' })
  totalAmount!: string;

  @ApiProperty({ example: '18000' })
  remainingAmount!: string;
}

export class MergeTableSessionsResponseDto {
  @ApiProperty({
    description:
      'false si el origen ya estaba unido a ese destino (reintento).',
  })
  merged!: boolean;

  @ApiProperty({ format: 'uuid' })
  sourceTableSessionId!: string;

  @ApiProperty({ format: 'uuid' })
  sourceTableId!: string;

  @ApiProperty({ format: 'uuid' })
  targetTableSessionId!: string;

  @ApiProperty({ format: 'uuid' })
  targetTableId!: string;

  @ApiProperty({ format: 'uuid' })
  targetBillId!: string;

  @ApiProperty()
  mergedOrderCount!: number;

  @ApiProperty({ description: 'Líneas de cuenta movidas.' })
  mergedItemCount!: number;

  @ApiProperty({ example: '9000', description: 'Subtotal movido en CLP.' })
  mergedAmount!: string;

  @ApiProperty({ type: MergedBillSummaryDto })
  bill!: MergedBillSummaryDto;
}
