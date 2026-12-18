import { isTableName, textFormat, type DocumentMeta } from '@mdr/core';
import { useTranslation } from '@mdr/i18n';
import * as ContextMenu from '@radix-ui/react-context-menu';
import { BookOpen, FileCode2, FileImage, FileSpreadsheet, FileText, FileType, FolderInput, Pencil, RotateCcw, Star, StarOff, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useRelativeTime } from '../hooks.ts';
import type { LibraryAction } from './LibraryDialogs.tsx';
import { notifyError, openDocument, purgeDocument, restoreDocument, trashDocument, updateDocument } from '../workspace.ts';

/** Drag data type of a document dragged onto a folder in the tree. */
export const DRAG_DOCUMENT = 'application/x-mavyn-document';

/** A document in the sidebar. `compact`: one line, as a file in the tree. Right click: its actions. */
export function DocItem({ doc, active, trash = false, compact = false, showFileName, onAction }: { doc: DocumentMeta; active: boolean; trash?: boolean; compact?: boolean; showFileName: boolean; onAction(action: LibraryAction): void }) {
  const { t, i18n } = useTranslation();
  const relative = useRelativeTime(i18n.language);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (error) {
      notifyError(error);
    } finally {
      setBusy(false);
    }
  };
  const deleteForever = () => window.confirm(t('document.deleteForeverConfirm', { title: doc.title })) && void run(() => purgeDocument(doc.id));
  const title = (
    <span className="doc-title">
      <DocIcon mime={doc.kind === 'file' ? doc.mime : undefined} fileName={doc.fileName} />
      <span className="truncate">{doc.title || t('document.untitled')}</span>
      {compact && showFileName && <span className="doc-file truncate">{doc.fileName}</span>}
      {doc.favorite && <Star size={12} aria-hidden className="text-accent shrink-0" fill="currentColor" />}
    </span>
  );
  return (
    <ContextMenu.Root>
    <ContextMenu.Trigger asChild>
    <li
      className="doc-row"
      draggable={!trash}
      onDragStart={(event) => {
        event.dataTransfer.setData(DRAG_DOCUMENT, doc.id);
        event.dataTransfer.effectAllowed = 'move';
      }}
    >
      <button type="button" className={`doc-item ${compact ? 'compact' : ''} ${active ? 'active' : ''}`} onClick={() => !trash && void openDocument(doc.id)} aria-current={active ? 'true' : undefined} disabled={trash} title={compact ? doc.fileName : undefined}>
        {title}
        {!compact && (
          <span className="doc-meta">
            {showFileName && <span className="truncate">{doc.fileName} · </span>}
            <time dateTime={doc.updatedAt}>{relative(doc.updatedAt)}</time>
          </span>
        )}
      </button>
      {trash && (
        <div className="doc-row-actions">
          <button type="button" className="icon-button small" disabled={busy} onClick={() => void run(() => restoreDocument(doc.id))} aria-label={t('document.restore')} title={t('document.restore')}>
            <RotateCcw size={13} aria-hidden />
          </button>
          <button
            type="button"
            className="icon-button small text-danger"
            disabled={busy}
            onClick={deleteForever}
            aria-label={t('document.deleteForever')}
            title={t('document.deleteForever')}
          >
            <Trash2 size={13} aria-hidden />
          </button>
        </div>
      )}
    </li>
    </ContextMenu.Trigger>
    <ContextMenu.Portal>
      <ContextMenu.Content className="menu">
        {trash ? <>
          <ContextMenu.Item className="menu-item" disabled={busy} onSelect={() => void run(() => restoreDocument(doc.id))}>
            <RotateCcw size={15} aria-hidden />
            {t('document.restore')}
          </ContextMenu.Item>
          <ContextMenu.Item className="menu-item menu-item-danger" disabled={busy} onSelect={deleteForever}>
            <Trash2 size={15} aria-hidden />
            {t('document.deleteForever')}
          </ContextMenu.Item>
        </> : <>
          <ContextMenu.Item className="menu-item" onSelect={() => void openDocument(doc.id)}>
            <BookOpen size={15} aria-hidden />
            {t('document.open')}
          </ContextMenu.Item>
          <ContextMenu.Item className="menu-item" onSelect={() => void run(() => updateDocument(doc.id, { favorite: !doc.favorite }))}>
            {doc.favorite ? <StarOff size={15} aria-hidden /> : <Star size={15} aria-hidden />}
            {doc.favorite ? t('document.unfavorite') : t('document.favorite')}
          </ContextMenu.Item>
          <ContextMenu.Item className="menu-item" onSelect={() => onAction({ kind: 'renameDocument', document: doc })}>
            <Pencil size={15} aria-hidden />
            {t('document.rename')}
          </ContextMenu.Item>
          <ContextMenu.Item className="menu-item" onSelect={() => onAction({ kind: 'moveDocument', document: doc })}>
            <FolderInput size={15} aria-hidden />
            {t('document.move')}
          </ContextMenu.Item>
          <ContextMenu.Separator className="menu-separator" />
          <ContextMenu.Item className="menu-item menu-item-danger" onSelect={() => void run(() => trashDocument(doc.id))}>
            <Trash2 size={15} aria-hidden />
            {t('document.moveToTrash')}
          </ContextMenu.Item>
        </>}
      </ContextMenu.Content>
    </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

/** Text documents and each kind of view-only file get a distinct icon. */
function DocIcon({ mime, fileName }: { mime: string | undefined; fileName: string }) {
  const Icon = !mime
    ? isTableName(fileName) ? FileSpreadsheet : textFormat(fileName) === 'plain' ? FileCode2 : FileText
    : mime === 'application/pdf' ? FileImage : mime.includes('spreadsheet') ? FileSpreadsheet : FileType;
  return <Icon size={14} aria-hidden className="muted shrink-0" />;
}
