import { applyEdits, AppError } from '@mdr/core';
import { describe, expect, it } from 'vitest';
import { deleteBlock, render, renderToHtml } from './index.ts';

function deleteAt(source: string, type: string, line: number): string {
  const { blocks, sourceFingerprint } = render(source);
  const block = blocks.find((b) => b.type === type && b.line === line);
  if (!block) throw new Error(`no ${type} at line ${line}`);
  return applyEdits(source, [deleteBlock(source, block, sourceFingerprint)]);
}

describe('deleteBlock', () => {
  it('deletes one table row and keeps the rest of the table byte for byte', () => {
    const source = '| a | b |\r\n|:--|--:|\r\n| 1 | 2 |\r\n| 3 | 4 |\r\n';
    expect(deleteAt(source, 'tableRow', 3)).toBe('| a | b |\r\n|:--|--:|\r\n| 3 | 4 |\r\n');
  });

  it('deletes a list item with its sub-items', () => {
    const source = '- one\n- two\n  - nested\n- three\n';
    expect(deleteAt(source, 'listItem', 2)).toBe('- one\n- three\n');
  });

  it('deletes a paragraph without leaving a double blank line', () => {
    expect(deleteAt('# T\n\nFirst\nwraps\n\nSecond\n', 'paragraph', 3)).toBe('# T\n\nSecond\n');
    expect(deleteAt('First\n\nSecond\n', 'paragraph', 1)).toBe('Second\n');
    expect(deleteAt('First\n\nLast', 'paragraph', 3)).toBe('First\n\n');
  });

  it('marks table rows with their source line', () => {
    const source = '| a |\n|---|\n| 1 |\n';
    const { blocks } = render(source);
    expect(blocks.filter((b) => b.type === 'tableRow').map((b) => [b.line, b.endLine])).toEqual([[1, 1], [3, 3]]);
    expect(renderToHtml(source)).toContain('<tr data-line="3">');
  });

  it('refuses a source other than the one rendered', () => {
    const source = 'One\n\nTwo\n';
    const { blocks, sourceFingerprint } = render(source);
    const edited = 'One!\n\nTwo\n';
    expect(() => deleteBlock(edited, blocks[0]!, sourceFingerprint)).toThrow(AppError);
  });
});
