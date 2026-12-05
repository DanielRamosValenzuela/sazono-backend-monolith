import type { PrismaService } from '../../../common/prisma/prisma.service';

type StaffName = { firstName: string; lastName: string };

export function toAttendantDisplayName(staff: StaffName): string | null {
  const firstName = staff.firstName.trim();
  const lastInitial = Array.from(staff.lastName.trim())[0] ?? '';

  if (!firstName) {
    return null;
  }

  return lastInitial ? `${firstName} ${lastInitial.toUpperCase()}.` : firstName;
}

export async function loadAssignedStaffNames(
  prisma: PrismaService,
  branchId: string,
  staffUserIds: Array<string | null | undefined>,
): Promise<Map<string, string>> {
  const ids = [...new Set(staffUserIds.filter((id): id is string => !!id))];
  const names = new Map<string, string>();

  if (ids.length === 0) {
    return names;
  }

  const staff = await prisma.staffUser.findMany({
    where: {
      id: { in: ids },
      restaurant: { branches: { some: { id: branchId } } },
      branchRoles: { some: { branchId } },
    },
    select: { id: true, firstName: true, lastName: true },
  });

  for (const member of staff) {
    const name = toAttendantDisplayName(member);

    if (name) {
      names.set(member.id, name);
    }
  }

  return names;
}
