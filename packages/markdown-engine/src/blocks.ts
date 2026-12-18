import { AppError, fingerprint, type TextEdit } from '@mdr/core';
import type { BlockInfo } from './render.ts';

/**
 * Builds the edit that removes the whole source lines of a rendered block (a table row, a list
 * item with its sub-items, a paragraph…), for deleting from the reader.
 *
 * Like `toggleTask`, it refuses a source other than the one rendered (`expectedFingerprint`).
 * A blank line that would be left doubled (or leading the document) goes too.
 */
export function deleteBlock(source: string, block: BlockInfo, expectedFingerprint: string): TextEdit {
  if (fingerprint(source) !== expectedFingerprint) {
    throw new AppError('edit.stale_revision', { line: block.line });
  }
  // starts[n - 1] is the offset of line n; a final newline starts an empty last line.
  const starts = [0];
  for (let i = source.indexOf('\n'); i !== -1; i = source.indexOf('\n', i + 1)) starts.push(i + 1);
  if (block.line < 1 || block.endLine < block.line || block.endLine > starts.length) {
    throw new AppError('edit.invalid_range', { line: block.line });
  }
  const lineStart = (n: number) => starts[n - 1] ?? source.length;
  const blank = (n: number) => n >= 1 && n <= starts.length && source.slice(lineStart(n), lineStart(n + 1)).trim() === '';
  const from = lineStart(block.line);
  let to = lineStart(block.endLine + 1);
  if (blank(block.endLine + 1) && (block.line === 1 || blank(block.line - 1))) to = lineStart(block.endLine + 2);
  return { from, to, insert: '' };
}
