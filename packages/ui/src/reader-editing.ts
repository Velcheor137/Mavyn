import { detectLineEnding, diffAsEdit, type DocumentSession, type TextEdit } from '@mdr/core';
import type { ElementContent, Root } from 'hast';
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { notifyError } from './workspace.ts';

/**
 * Wraps every text node whose characters appear verbatim in the source (no escapes, entities or
 * shortcodes) in `<span data-src-from data-src-to>`. Only such text is editable in the reader;
 * code blocks, math and generated text stay read-only. Runs on the sanitized tree, in the UI only.
 */
export function withSourceSpans(tree: Root, source: string): Root {
  const wrap = (children: ElementContent[]): ElementContent[] =>
    children.map((child) => {
      if (child.type === 'element') return child.tagName === 'pre' ? child : { ...child, children: wrap(child.children) };
      if (child.type !== 'text' || !child.value) return child;
      const from = child.position?.start.offset;
      const to = child.position?.end.offset;
      if (from === undefined || to === undefined || source.slice(from, to) !== child.value) return child;
      return { type: 'element', tagName: 'span', properties: { dataSrcFrom: from, dataSrcTo: to }, children: [child] };
    });
  return { ...tree, children: wrap(tree.children as ElementContent[]) as Root['children'] };
}

interface SrcSpan {
  el: HTMLElement;
  from: number;
  to: number;
}

function spansIn(body: Element): SrcSpan[] {
  return [...body.querySelectorAll<HTMLElement>('[data-src-from]')].map((el) => ({ el, from: Number(el.dataset.srcFrom), to: Number(el.dataset.srcTo) }));
}

const elementOf = (node: Node | null | undefined) => (node instanceof Element ? node : node?.parentElement ?? null);
const blockOf = (node: Node | null | undefined) => elementOf(node)?.closest('[data-line]') ?? null;

function toRange(target: StaticRange): Range {
  const range = document.createRange();
  range.setStart(target.startContainer, target.startOffset);
  range.setEnd(target.endContainer, target.endOffset);
  return range;
}

/** Source offset of a DOM boundary: inside editable text, or the nearest editable text in its block. */
function boundaryOffset(spans: SrcSpan[], node: Node, offset: number): number | null {
  const host = elementOf(node)?.closest<HTMLElement>('[data-src-from]');
  const span = host && spans.find((s) => s.el === host);
  if (span) return node.nodeType === Node.TEXT_NODE ? span.from + offset : offset === 0 ? span.from : span.to;
  const range = document.createRange();
  range.setStart(node, offset);
  const block = blockOf(node);
  const same = spans.filter((s) => blockOf(s.el) === block);
  const after = same.find((s) => range.comparePoint(s.el, 0) >= 0);
  if (after) return after.from;
  const before = same.filter((s) => range.comparePoint(s.el, s.el.childNodes.length) <= 0).at(-1);
  return before ? before.to : null;
}

/** Edits replacing the editable text inside `range`; markup between text pieces is kept. */
function rangeEdits(spans: SrcSpan[], range: Range, insert: string): TextEdit[] {
  const local = (span: SrcSpan, node: Node, offset: number, fallback: number) =>
    !span.el.contains(node) ? fallback : node.nodeType === Node.TEXT_NODE ? span.from + offset : offset === 0 ? span.from : span.to;
  const edits = spans
    .filter((s) => range.intersectsNode(s.el))
    .map((s) => ({ from: local(s, range.startContainer, range.startOffset, s.from), to: local(s, range.endContainer, range.endOffset, s.to), insert: '' }))
    .filter((e) => e.from < e.to);
  if (edits[0]) edits[0].insert = insert;
  else if (insert) {
    const at = boundaryOffset(spans, range.startContainer, range.startOffset);
    if (at !== null) edits.push({ from: at, to: at, insert });
  }
  return edits;
}

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/**
 * One character backwards or forwards from `c`. At the edge of a text piece: joins with the next
 * block when only blank space separates them, or deletes from the neighbouring text in the same
 * block; Markdown syntax in between is never deleted.
 */
function charDelete(spans: SrcSpan[], source: string, c: number, backward: boolean): TextEdit | null {
  if (backward) {
    const inside = spans.find((s) => s.from < c && c <= s.to);
    if (inside) {
      const n = c - 2 >= inside.from && isLow(source.charCodeAt(c - 1)) && isHigh(source.charCodeAt(c - 2)) ? 2 : 1;
      return { from: c - n, to: c, insert: '' };
    }
    const prev = spans.filter((s) => s.to <= c).at(-1);
    if (!prev) return null;
    if (/^\s+$/.test(source.slice(prev.to, c))) return { from: prev.to, to: c, insert: '' };
    const here = spans.find((s) => s.from === c);
    if (!here || blockOf(here.el) !== blockOf(prev.el)) return null;
    return charDelete(spans, source, prev.to, true);
  }
  const inside = spans.find((s) => s.from <= c && c < s.to);
  if (inside) return { from: c, to: c + (isHigh(source.charCodeAt(c)) && c + 1 < inside.to ? 2 : 1), insert: '' };
  const next = spans.find((s) => s.from >= c);
  if (!next) return null;
  if (/^\s+$/.test(source.slice(c, next.from))) return { from: c, to: next.from, insert: '' };
  const here = spans.find((s) => s.to === c);
  if (!here || blockOf(here.el) !== blockOf(next.el)) return null;
  return charDelete(spans, source, next.from, false);
}

/** Enter at `c`: a new list item (same marker, task box unchecked) or a new paragraph. */
export function paragraphBreak(source: string, c: number): TextEdit | null {
  const nl = detectLineEnding(source);
  const line = source.slice(source.lastIndexOf('\n', c - 1) + 1, c);
  if (/^\s*\|/.test(line)) return null;
  const item = /^([ \t]*(?:>[ \t]?)*[ \t]*)([-*+]|\d+[.)])([ \t]+)(\[[ xX]\][ \t]+)?/.exec(line);
  if (item) {
    const [, indent, marker, space, task] = item as unknown as [string, string, string, string, string | undefined];
    const next = /^\d/.test(marker) ? `${Number.parseInt(marker, 10) + 1}${marker.slice(-1)}` : marker;
    return { from: c, to: c, insert: nl + indent + next + space + (task ? '[ ] ' : '') };
  }
  const quote = /^(?:[ \t]*>[ \t]?)*/.exec(line)![0];
  return { from: c, to: c, insert: nl + quote.trimEnd() + nl + quote };
}

const INSERT = new Set(['insertText', 'insertReplacementText', 'insertFromPaste', 'insertFromYank']);
const WRAP: Record<string, string> = { formatBold: '**', formatItalic: '_' };
const NAVIGATION = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'Escape']);

interface Pending {
  /** Where the caret belongs in the source after our last edit. */
  caret: number;
  /** Start of the text piece being typed into; stale deletes stop there. */
  min: number;
  /** Whether the re-rendered reader shows the caret there. */
  placed: boolean;
}

/**
 * Typing in the reader. Browser edits are cancelled and turned into text edits on the source,
 * which then re-renders; the caret is put back at the same source offset. Input the browser does
 * not let us cancel (IME composition, some mobile keyboards) is read back from the edited text.
 */
export function useReaderEditing(reader: RefObject<HTMLElement | null>, session: DocumentSession, renderedSource: string | null, renderKey: unknown, active: boolean) {
  const pending = useRef<Pending | null>(null);
  const caret = useRef<number | null>(null);
  const rendered = useRef(renderedSource);
  rendered.current = renderedSource;
  const [remountKey, setRemountKey] = useState(0);

  useEffect(() => {
    const root = reader.current;
    if (!root) return;
    const body = () => root.querySelector('.markdown-body');
    const fresh = () => rendered.current === session.text;

    const apply = (edits: TextEdit[], min?: number) => {
      if (edits.length === 0) return;
      edits.sort((a, b) => a.from - b.from);
      // Splitting or joining lines is an undo step of its own; typing within a line merges.
      const lines = edits.some((e) => e.insert.includes('\n') || session.text.slice(e.from, e.to).includes('\n'));
      try {
        session.apply(edits, 'reader', lines ? null : 'reader-typing');
      } catch (error) {
        notifyError(error);
        return;
      }
      const at = edits[0]!.from + edits[0]!.insert.length;
      pending.current = { caret: at, min: min ?? at, placed: false };
      caret.current = at;
    };

    const onBeforeInput = (event: InputEvent) => {
      const host = body();
      if (!host || !host.contains(event.target as Node) || !event.cancelable) return;
      event.preventDefault();
      const type = event.inputType;
      if (type === 'historyUndo' || type === 'historyRedo') {
        pending.current = null;
        if (type === 'historyUndo') session.undo();
        else session.redo();
        return;
      }
      const source = session.text;
      const raw = event.data ?? event.dataTransfer?.getData('text/plain') ?? null;
      const insert = raw === null ? null : raw.replace(/\r\n?|\n/g, detectLineEnding(source));
      const p = pending.current;

      // The reader does not show our last edit yet (or its caret has no text to sit in): edit at
      // the remembered caret.
      if (p && (!fresh() || !p.placed)) {
        const spans = fresh() ? spansIn(host) : null;
        if (INSERT.has(type) && insert) apply([{ from: p.caret, to: p.caret, insert }], p.min);
        else if (type === 'insertParagraph' || type === 'insertLineBreak') {
          const edit = paragraphBreak(source, p.caret);
          if (edit) apply([edit]);
        } else if (type === 'deleteContentBackward' || type === 'deleteContentForward') {
          const backward = type === 'deleteContentBackward';
          const edit = spans ? charDelete(spans, source, p.caret, backward) : backward && p.caret > p.min ? { from: p.caret - 1, to: p.caret, insert: '' } : null;
          if (edit) apply([edit], Math.min(p.min, edit.from));
        }
        return;
      }

      const selection = document.getSelection();
      if (!selection || selection.rangeCount === 0) return;
      const range = selection.getRangeAt(0);
      if (!host.contains(range.commonAncestorContainer)) return;
      const spans = spansIn(host);
      const at = boundaryOffset(spans, range.startContainer, range.startOffset);
      const startSpan = at === null ? undefined : spans.find((s) => s.from <= at && at <= s.to);

      if (INSERT.has(type)) {
        if (!insert) return;
        if (!range.collapsed || type === 'insertReplacementText') {
          const target = type === 'insertReplacementText' ? event.getTargetRanges?.()[0] : undefined;
          apply(rangeEdits(spans, target ? toRange(target) : range, insert));
        } else if (at !== null) apply([{ from: at, to: at, insert }], startSpan?.from);
      } else if (type.startsWith('delete')) {
        if (!range.collapsed) return apply(rangeEdits(spans, range, ''));
        if (type === 'deleteContentBackward' || type === 'deleteContentForward') {
          const edit = at === null ? null : charDelete(spans, source, at, type === 'deleteContentBackward');
          if (edit) apply([edit], startSpan?.from);
          return;
        }
        // Word and line deletions: the browser knows the extent.
        const target = event.getTargetRanges?.()[0];
        if (!target) return;
        apply(rangeEdits(spans, toRange(target), ''));
      } else if (type === 'insertParagraph' || type === 'insertLineBreak') {
        if (at === null || elementOf(range.startContainer)?.closest('td, th')) return;
        const removed = range.collapsed ? [] : rangeEdits(spans, range, '');
        const edit = paragraphBreak(source, at);
        if (!edit) return;
        if (removed[0] && removed[0].from === at) removed[0].insert = edit.insert;
        else removed.unshift(edit);
        apply(removed);
      } else if (WRAP[type] && !range.collapsed) {
        const [edit, ...rest] = rangeEdits(spans, range, '');
        if (!edit || rest.length) return;
        const mark = WRAP[type];
        apply([{ from: edit.from, to: edit.from, insert: mark }, { from: edit.to, to: edit.to, insert: mark }]);
        if (pending.current) pending.current.caret = edit.to + mark.length;
      }
    };

    // Input we could not cancel already changed the DOM: compare each piece of text with the source.
    const reconcile = () => {
      const host = body();
      const source = rendered.current;
      if (!host || source === null || source !== session.text) return;
      const edits: TextEdit[] = [];
      let selectionAt: number | null = null;
      let shift = 0;
      const selection = document.getSelection();
      for (const span of spansIn(host)) {
        const now = span.el.textContent ?? '';
        const before = source.slice(span.from, span.to);
        if (selection?.anchorNode && span.el.contains(selection.anchorNode)) selectionAt = span.from + shift + selection.anchorOffset;
        if (now === before) continue;
        const d = diffAsEdit(before, now);
        edits.push({ from: span.from + d.from, to: span.from + d.to, insert: d.insert });
        shift += now.length - before.length;
      }
      if (edits.length === 0) return setRemountKey((k) => k + 1);
      try {
        session.apply(edits, 'reader', 'reader-typing');
      } catch (error) {
        notifyError(error);
        return setRemountKey((k) => k + 1);
      }
      if (selectionAt !== null) pending.current = { caret: selectionAt, min: selectionAt, placed: false };
    };
    const onInput = (event: Event) => {
      if (!(event as InputEvent).isComposing) reconcile();
    };

    const forget = () => {
      pending.current = null;
    };
    const onKeyDown = (event: KeyboardEvent) => NAVIGATION.has(event.key) && forget();
    const onScrollIntent = () => {
      caret.current = null;
    };
    const onSelectionChange = () => {
      const host = body();
      const selection = document.getSelection();
      if (!host || !selection?.anchorNode || !host.contains(selection.anchorNode) || !fresh()) return;
      caret.current = boundaryOffset(spansIn(host), selection.anchorNode, selection.anchorOffset);
    };

    root.addEventListener('beforeinput', onBeforeInput);
    root.addEventListener('input', onInput);
    root.addEventListener('compositionend', reconcile);
    root.addEventListener('pointerdown', forget);
    root.addEventListener('keydown', onKeyDown);
    root.addEventListener('wheel', onScrollIntent, { passive: true });
    root.addEventListener('touchmove', onScrollIntent, { passive: true });
    document.addEventListener('selectionchange', onSelectionChange);
    return () => {
      root.removeEventListener('beforeinput', onBeforeInput);
      root.removeEventListener('input', onInput);
      root.removeEventListener('compositionend', reconcile);
      root.removeEventListener('pointerdown', forget);
      root.removeEventListener('keydown', onKeyDown);
      root.removeEventListener('wheel', onScrollIntent);
      root.removeEventListener('touchmove', onScrollIntent);
      document.removeEventListener('selectionchange', onSelectionChange);
    };
  }, [reader, session, active]);

  // After each render: put the caret back, and rebuild the DOM if the browser left stray edits.
  useLayoutEffect(() => {
    const host = reader.current?.querySelector('.markdown-body');
    if (!host || renderedSource === null || renderedSource !== session.text) return;
    const spans = spansIn(host);
    if (spans.some((s) => (s.el.textContent ?? '').length !== s.to - s.from)) {
      setRemountKey((k) => k + 1);
      return;
    }
    const p = pending.current;
    if (!p) return;
    const span = spans.find((s) => s.from < p.caret && p.caret <= s.to) ?? spans.find((s) => s.from <= p.caret && p.caret <= s.to);
    const text = span?.el.firstChild;
    if (!span || !text) {
      p.placed = false;
      return;
    }
    document.getSelection()?.collapse(text, p.caret - span.from);
    p.placed = true;
    p.min = span.from;
  }, [reader, session, renderedSource, renderKey, remountKey]);

  return { caret, remountKey };
}
