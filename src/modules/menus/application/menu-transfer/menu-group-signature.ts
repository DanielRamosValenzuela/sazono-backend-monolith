import type { ContextGroupNode } from '../../domain/menu-transfer';
import { normalizeKey } from './menu-transfer-text';

type SignatureGroup = Pick<
  ContextGroupNode,
  'name' | 'selectionType' | 'minSelect' | 'maxSelect' | 'isRequired'
> & {
  options: Array<{
    name: string;
    priceDelta: { toString(): string } | string | number;
    childGroups?: SignatureGroup[];
  }>;
};

export function groupSignature(group: SignatureGroup): string {
  const effectiveMax = group.selectionType === 'ONE' ? 1 : group.maxSelect;
  const options = group.options
    .map((option) =>
      JSON.stringify([
        normalizeKey(option.name),
        String(Number(String(option.priceDelta))),
        (option.childGroups ?? []).map(groupSignature).sort(),
      ]),
    )
    .sort();

  return JSON.stringify([
    normalizeKey(group.name),
    group.selectionType,
    group.minSelect,
    effectiveMax,
    group.isRequired,
    options,
  ]);
}
