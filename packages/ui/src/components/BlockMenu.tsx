import type { BlockInfo } from '@mdr/markdown-engine';
import { useTranslation } from '@mdr/i18n';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { Trash2 } from 'lucide-react';

export interface BlockTarget {
  x: number;
  y: number;
  block: BlockInfo;
}

/** Which mdast types an element with `data-line` can stand for; others (code, math, Mermaid) take any. */
const TAG_TYPES: Record<string, readonly string[]> = {
  TR: ['tableRow'],
  TABLE: ['table'],
  LI: ['listItem'],
  UL: ['list'],
  OL: ['list'],
  P: ['paragraph'],
  BLOCKQUOTE: ['blockquote'],
  HR: ['thematicBreak'],
  H1: ['heading'],
  H2: ['heading'],
  H3: ['heading'],
  H4: ['heading'],
  H5: ['heading'],
  H6: ['heading'],
};

/**
 * The block under `target` in the reader, looked up in the block list of the render shown (the
 * DOM only gives its first line). A header row stands for its table: a table needs one.
 */
export function blockAt(target: Element, blocks: readonly BlockInfo[]): BlockInfo | null {
  let el = target.closest<HTMLElement>('[data-line]');
  if (el?.tagName === 'P' && el.parentElement?.tagName === 'LI') el = el.parentElement;
  if (el?.tagName === 'TR' && el.parentElement?.tagName === 'THEAD') el = el.closest<HTMLElement>('table[data-line]');
  if (!el) return null;
  const line = Number(el.dataset.line);
  const types = TAG_TYPES[el.tagName];
  let best: BlockInfo | null = null;
  for (const block of blocks) {
    if (block.line !== line || (types && !types.includes(block.type))) continue;
    if (!best || block.endLine - block.line < best.endLine - best.line) best = block;
  }
  return best;
}

const LABELS = { tableRow: 'document.deleteRow', listItem: 'document.deleteItem', table: 'document.deleteTable' } as const;

/** Context menu of a reader block, opened at the pointer. */
export function BlockMenu({ target, onDelete, onClose }: { target: BlockTarget | null; onDelete(block: BlockInfo): void; onClose(): void }) {
  const { t } = useTranslation();
  const type = target?.block.type;
  const label = type && type in LABELS ? LABELS[type as keyof typeof LABELS] : 'document.deleteBlock';
  return (
    <Menu.Root open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <Menu.Trigger asChild>
        <span aria-hidden className="block-menu-anchor" style={{ left: target?.x ?? 0, top: target?.y ?? 0 }} />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content className="menu" align="start" sideOffset={2}>
          <Menu.Item className="menu-item menu-item-danger" onSelect={() => target && onDelete(target.block)}>
            <Trash2 size={15} aria-hidden />
            {t(label)}
          </Menu.Item>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
