import { AppError, encodeDocumentText, isTableName, textFormat, toAppError, type DocumentSession } from '@mdr/core';
import { createMarkdownEditor, type FormatCommand, type MarkdownEditor } from '@mdr/editor';
import { useTranslation } from '@mdr/i18n';
import { deleteBlock, toggleTask, type BlockInfo } from '@mdr/markdown-engine';
import { AlertTriangle, BookOpen, Code2, Columns2, Download, Redo2, Table2, Trash2, Undo2 } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { FileDocumentView } from './FileDocumentView.tsx';
import { CsvTable } from '../sheets/CsvTable.tsx';
import { useRendered, useSession } from '../hooks.ts';
import { useReaderEditing } from '../reader-editing.ts';
import { usePreferences, type ViewMode } from '../preferences.ts';
import { useServices } from '../services.tsx';
import { notify, notifyError, reloadDocument, saveAsCopy, setReadingPosition, setViewMode, trashDocument, useWorkspace } from '../workspace.ts';
import { BlockMenu, blockAt, type BlockTarget } from './BlockMenu.tsx';
import { DocumentMenu } from './DocumentMenu.tsx';
import { EditorToolbar } from './EditorToolbar.tsx';
import { ImageLightbox } from './ImageLightbox.tsx';
import { MarkdownView } from './MarkdownView.tsx';
import { SaveIndicator } from './SaveIndicator.tsx';
import { SyncConflictBanner } from './SyncConflictBanner.tsx';

export function DocumentView({ id, outlineToggle }: { id: string; outlineToggle: ReactNode }) {
  const { t } = useTranslation();
  const session = useSession(id);
  const defaultMode = usePreferences((p) => p.defaultViewMode);
  const chosenMode = useWorkspace((s) => s.viewModes[id]) ?? defaultMode;
  const meta = useWorkspace((s) => s.documents.find((d) => d.id === id));
  // CSV/TSV: table or text. Other plain text and code: always the source editor.
  const table = meta ? isTableName(meta.fileName) : false;
  const plain = meta ? textFormat(meta.fileName) === 'plain' && !table : false;
  const mode: ViewMode = plain ? 'source' : table ? (chosenMode === 'source' ? 'source' : 'reader') : chosenMode;
  const { platform } = useServices();

  // Binary documents have no session, editor or outline: only a viewer.
  if (meta?.kind === 'file') return <FileDocumentView meta={meta} />;
  if (!session || !meta) {
    return <div className="flex-1 grid place-items-center muted">{t('app.loading')}</div>;
  }

  return (
    <div className="flex flex-col flex-1 min-w-0 min-h-0">
      <div className="doc-toolbar" role="toolbar" aria-label={t('document.viewMode')}>
        {!plain && <ViewModeSwitch value={mode} onChange={(m) => setViewMode(id, m)} table={table} />}
        <div className="flex items-center gap-1 ml-auto">
          <SaveIndicator state={session.saveState} />
          <button type="button" className="icon-button" onClick={() => session.undo()} disabled={!session.canUndo} aria-label={t('editor.undo')} title={`${t('editor.undo')} (Ctrl+Z)`}>
            <Undo2 size={16} aria-hidden />
          </button>
          <button type="button" className="icon-button" onClick={() => session.redo()} disabled={!session.canRedo} aria-label={t('editor.redo')} title={`${t('editor.redo')} (Ctrl+Shift+Z)`}>
            <Redo2 size={16} aria-hidden />
          </button>
          <button
            type="button"
            className="icon-button"
            onClick={() => {
              try {
                const mime = `${table ? 'text/csv' : plain ? 'text/plain' : 'text/markdown'};charset=${meta.encoding ?? 'utf-8'}`;
                void platform.saveAs(meta.fileName || 'document.md', encodeDocumentText(session.text, meta), mime).catch(notifyError);
              } catch (error) {
                notifyError(error);
              }
            }}
            aria-label={t('document.download')}
            title={t('document.download')}
          >
            <Download size={16} aria-hidden />
          </button>
          <button type="button" className="icon-button icon-button-danger" onClick={() => void trashDocument(id).catch(notifyError)} aria-label={t('document.moveToTrash')} title={t('document.moveToTrash')}>
            <Trash2 size={16} aria-hidden />
          </button>
          <DocumentMenu meta={meta} session={session} />
          {outlineToggle}
        </div>
      </div>
      {session.saveState.kind === 'conflict' && <ConflictBanner id={id} />}
      {meta.remote?.conflict && <SyncConflictBanner id={id} />}
      {table && mode === 'reader'
        ? <CsvTable key={id} session={session} fileName={meta.fileName} />
        : <DocumentPanes key={id} id={id} session={session} mode={mode} fileName={meta.fileName} />}
    </div>
  );
}

function ViewModeSwitch({ value, onChange, table = false }: { value: ViewMode; onChange(mode: ViewMode): void; table?: boolean }) {
  const { t } = useTranslation();
  const options: Array<[ViewMode, string, ReactNode]> = table
    ? [
        ['reader', t('sheet.table'), <Table2 key="t" size={15} aria-hidden />],
        ['source', t('sheet.text'), <Code2 key="s" size={15} aria-hidden />],
      ]
    : [
        ['reader', t('document.reader'), <BookOpen key="r" size={15} aria-hidden />],
        ['source', t('document.source'), <Code2 key="s" size={15} aria-hidden />],
        ['split', t('document.split'), <Columns2 key="p" size={15} aria-hidden />],
      ];
  return (
    <div className="segmented" role="radiogroup" aria-label={t('document.viewMode')}>
      {options.map(([mode, label, icon]) => (
        <button key={mode} type="button" role="radio" aria-checked={value === mode} className="segmented-item" onClick={() => onChange(mode)} title={label}>
          {icon}
          <span className="hidden sm:inline">{label}</span>
        </button>
      ))}
    </div>
  );
}

function ConflictBanner({ id }: { id: string }) {
  const { t } = useTranslation();
  return (
    <div className="banner banner-warning" role="alert">
      <AlertTriangle size={16} aria-hidden className="shrink-0 mt-0.5" />
      <div className="flex-1">
        <strong>{t('conflict.title')}</strong>
        <p>{t('conflict.description')}</p>
        <p className="muted">{t('conflict.undoHint')}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="button" onClick={() => void reloadDocument(id)}>
          {t('conflict.reload')}
        </button>
        <button type="button" className="button button-primary" onClick={() => void saveAsCopy(id, t('conflict.keepMine'))}>
          {t('conflict.keepMine')}
        </button>
      </div>
    </div>
  );
}

function DocumentPanes({ id, session, mode, fileName }: { id: string; session: DocumentSession; mode: ViewMode; fileName: string }) {
  const { t } = useTranslation();
  const showReader = mode !== 'source';
  const showEditor = mode !== 'reader';
  const { result, error, source: renderedSource } = useRendered(showReader ? session.text : undefined, mode === 'split' ? 150 : 0);
  const readerRef = useRef<HTMLDivElement>(null);
  const { caret, remountKey } = useReaderEditing(readerRef, session, renderedSource, result, showReader);
  /** First source line in view, kept by whichever pane scrolled last; a newly shown pane starts there. */
  const topLine = useRef(1);
  const wasReader = useRef(showReader);
  const readerLine = useRef<number | null>(null);
  const editorHost = useRef<HTMLDivElement>(null);
  const editor = useRef<MarkdownEditor | null>(null);
  const editorLineNumbers = usePreferences((p) => p.editorLineNumbers);
  const editorWrap = usePreferences((p) => p.editorWrap);
  const [overrides, setOverrides] = useState<ReadonlyMap<number, boolean>>(new Map());
  const [lightbox, setLightbox] = useState<string | null>(null);
  const [blockMenu, setBlockMenu] = useState<BlockTarget | null>(null);
  /**
   * Fingerprint of the text for which the rendered task offsets are valid. A task toggle replaces
   * one character, so offsets stay valid across consecutive toggles; any other edit invalidates
   * them until the next render.
   */
  const offsetsValidFor = useRef<string | null>(null);

  useEffect(() => {
    if (!result) return;
    offsetsValidFor.current = result.sourceFingerprint;
    setOverrides(new Map());
  }, [result]);

  useEffect(
    () =>
      session.subscribe((event) => {
        if (event && event.origin !== 'task') offsetsValidFor.current = null;
      }),
    [session],
  );

  const onToggleTask = useCallback(
    (offset: number, checked: boolean) => {
      try {
        if (offsetsValidFor.current === null) throw new AppError('edit.stale_revision');
        const edit = toggleTask(session.text, offset, offsetsValidFor.current, checked);
        setOverrides((prev) => new Map(prev).set(offset, checked));
        session.apply([edit], 'task');
        offsetsValidFor.current = session.fingerprint;
      } catch (error) {
        const code = toAppError(error).code;
        if (code === 'edit.stale_revision' || code === 'edit.marker_mismatch') notify(`errors.${code}`, 'error');
        else notifyError(error);
      }
    },
    [session],
  );

  // Right click on a block (no text selected, not a link or control): delete it from the source.
  const onReaderContextMenu = (event: MouseEvent) => {
    const target = event.target as HTMLElement;
    if (!result || document.getSelection()?.toString() || target.closest('a, button, input, img, summary')) return;
    const block = blockAt(target, result.blocks);
    if (!block) return;
    event.preventDefault();
    setBlockMenu({ x: event.clientX, y: event.clientY, block });
  };

  const onDeleteBlock = (block: BlockInfo) => {
    try {
      // Same validity as task offsets: the text rendered, or that text with only tasks toggled.
      if (offsetsValidFor.current === null) throw new AppError('edit.stale_revision');
      session.apply([deleteBlock(session.text, block, offsetsValidFor.current)], 'reader');
    } catch (error) {
      const code = toAppError(error).code;
      if (code === 'edit.stale_revision') notify(`errors.${code}`, 'error');
      else notifyError(error);
    }
  };

  // Editor lifecycle: created when the source pane is visible, where the reader was (its caret,
  // else its top line).
  useLayoutEffect(() => {
    if (!showEditor || !editorHost.current) return;
    const line = topLine.current;
    const at = caret.current;
    const prefs = usePreferences.getState();
    editor.current = createMarkdownEditor({
      parent: editorHost.current,
      session,
      fileName,
      options: { lineNumbers: prefs.editorLineNumbers, wrap: prefs.editorWrap },
      ariaLabel: t('editor.label'),
      onTopLineChange: (top) => {
        topLine.current = top;
        if (mode === 'split') syncReaderToLine(readerRef.current, top);
      },
    });
    if (at !== null) editor.current.setCursor(at);
    else if (line > 1) editor.current.scrollToLine(line);
    return () => {
      if (editor.current?.view.hasFocus) caret.current = editor.current.cursor();
      editor.current?.destroy();
      editor.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- recreate only when visibility/session/mode changes.
  }, [showEditor, session, mode]);

  useEffect(() => {
    editor.current?.setOptions({ lineNumbers: editorLineNumbers, wrap: editorWrap });
  }, [editorLineNumbers, editorWrap]);

  useEffect(() => {
    editor.current?.setFileName(fileName);
  }, [fileName]);

  // A reader shown again (source → reader or split) starts at the line the editor showed.
  useLayoutEffect(() => {
    if (showReader && !wasReader.current) readerLine.current = topLine.current;
    wasReader.current = showReader;
  }, [showReader]);
  useEffect(() => {
    if (readerLine.current === null || !result || !readerRef.current) return;
    syncReaderToLine(readerRef.current, readerLine.current);
    readerLine.current = null;
  }, [result, showReader]);

  // Restore and remember the reading position.
  const restored = useRef(false);
  useEffect(() => {
    const el = readerRef.current;
    if (!el || !result || restored.current) return;
    restored.current = true;
    const fraction = useWorkspace.getState().positions[id] ?? 0;
    el.scrollTop = fraction * Math.max(0, el.scrollHeight - el.clientHeight);
  }, [id, result]);

  const onReaderScroll = () => {
    const el = readerRef.current;
    if (!el) return;
    const max = el.scrollHeight - el.clientHeight;
    const fraction = max > 0 ? el.scrollTop / max : 0;
    el.style.setProperty('--progress', String(fraction));
    setReadingPosition(id, fraction);
    topLine.current = readerTopLine(el);
  };

  const onInternalLink = (href: string) => {
    if (href.startsWith('#')) {
      const target = decodeURIComponent(href.slice(1));
      const el = readerRef.current?.querySelector(`[id="${CSS.escape(target)}"], [id="${CSS.escape(`user-content-${target}`)}"]`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const onReaderDoubleClick = (event: MouseEvent) => {
    if (!showEditor) return;
    const block = (event.target as HTMLElement).closest('[data-line]');
    const line = Number(block?.getAttribute('data-line'));
    if (line > 0) editor.current?.scrollToLine(line);
  };

  const format = (command: FormatCommand) => editor.current?.format(command);

  return (
    <div className={`doc-panes mode-${mode}`}>
      {showEditor && (
        <section className="editor-pane" aria-label={t('editor.label')}>
          {textFormat(fileName) === 'markdown' && <EditorToolbar onFormat={format} />}
          <div ref={editorHost} className="editor-host" />
        </section>
      )}
      {showReader && (
        <section ref={readerRef} className="reader-pane" onScroll={onReaderScroll} onDoubleClick={onReaderDoubleClick} tabIndex={-1} data-reader-scroll="">
          <div className="reader-progress" aria-hidden />
          <article className="reader-content" onContextMenu={onReaderContextMenu}>
            {error !== null && (
              <div className="banner banner-warning render-error" role="alert">
                <AlertTriangle size={16} aria-hidden className="shrink-0 mt-0.5" />
                <div className="flex-1">
                  <strong>{t('document.renderFailed')}</strong>
                  <p>{t(result ? 'document.renderStale' : 'document.renderFailedHint')}</p>
                </div>
                {mode === 'reader' && (
                  <button type="button" className="button" onClick={() => setViewMode(id, 'source')}>
                    {t('document.source')}
                  </button>
                )}
              </div>
            )}
            {result ? (
              <MarkdownView key={remountKey} result={result} source={renderedSource} overrides={overrides} onToggleTask={onToggleTask} onOpenImage={setLightbox} onInternalLink={onInternalLink} />
            ) : (
              error === null && <p className="muted">{t('app.loading')}</p>
            )}
          </article>
        </section>
      )}
      <BlockMenu target={blockMenu} onDelete={onDeleteBlock} onClose={() => setBlockMenu(null)} />
      <ImageLightbox src={lightbox} container={readerRef} onClose={() => setLightbox(null)} onNavigate={setLightbox} />
    </div>
  );
}

// Positions come from client rects: table rows and cells have their table as offsetParent.
function syncReaderToLine(reader: HTMLElement | null, line: number): void {
  if (!reader) return;
  let best: HTMLElement | null = null;
  for (const el of reader.querySelectorAll<HTMLElement>('[data-line]')) {
    if (Number(el.dataset.line) <= line) best = el;
    else break;
  }
  if (best) reader.scrollTop += best.getBoundingClientRect().top - reader.getBoundingClientRect().top - 8;
  else reader.scrollTop = 0;
}

/** Line of the last block starting at or above the top of the reader (binary search: blocks are in order). */
function readerTopLine(reader: HTMLElement): number {
  const blocks = reader.querySelectorAll<HTMLElement>('[data-line]');
  const top = reader.getBoundingClientRect().top + 8;
  let lo = 0;
  let hi = blocks.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (blocks[mid]!.getBoundingClientRect().top <= top) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found < 0 ? 1 : Number(blocks[found]!.dataset.line) || 1;
}
