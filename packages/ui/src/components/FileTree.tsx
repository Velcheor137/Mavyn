import { compareNames, type DocumentMeta, type Folder } from '@mdr/core';
import { useTranslation } from '@mdr/i18n';
import * as ContextMenu from '@radix-ui/react-context-menu';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { ChevronDown, ChevronRight, FilePlus2, Folder as FolderClosed, FolderInput, FolderOpen, FolderPlus, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { useEffect, useState, type DragEvent, type ReactNode } from 'react';
import { useServices } from '../services.tsx';
import { useSync } from '../sync.ts';
import { notifyError, refreshLibrary, revealFolder, setFolderExpanded, setSection, useWorkspace } from '../workspace.ts';
import { DocItem, DRAG_DOCUMENT } from './DocItem.tsx';
import { descendantIds } from './folders.ts';
import type { LibraryAction } from './LibraryDialogs.tsx';

const DRAG_FOLDER = 'application/x-mavyn-folder';
const ROOT = '';

interface FolderMenuItem {
  key: string;
  icon: ReactNode;
  label: string;
  danger?: boolean;
  onSelect(): void;
}

/**
 * Folders and documents as one tree: documents sit inside their folders, those outside any folder
 * at the root. Dragging a document or folder onto a folder (or the empty space, for the root)
 * moves it. The selected folder is where new and opened documents go.
 */
export function FileTree({ folders, documents, onAction, onNewDocument }: { folders: Folder[]; documents: DocumentMeta[]; onAction(action: LibraryAction): void; onNewDocument(): void }) {
  const { t, i18n } = useTranslation();
  const { library } = useServices();
  const section = useWorkspace((s) => s.section);
  const active = useWorkspace((s) => s.active);
  const expanded = useWorkspace((s) => s.expanded);
  // Deleting the synced folder itself would delete the whole server library.
  const syncRoot = useSync((s) => s.connection?.folderId ?? null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const locale = i18n.language;

  const ids = new Set(folders.map((f) => f.id));
  const place = (id: string | null) => (id && ids.has(id) ? id : null);
  const subfolders = new Map<string | null, Folder[]>();
  const files = new Map<string | null, DocumentMeta[]>();
  for (const folder of folders) subfolders.set(place(folder.parentId), [...(subfolders.get(place(folder.parentId)) ?? []), folder]);
  for (const doc of documents) files.set(place(doc.folderId), [...(files.get(place(doc.folderId)) ?? []), doc]);
  for (const list of subfolders.values()) list.sort((a, b) => compareNames(a.name, b.name, locale));
  for (const list of files.values()) list.sort((a, b) => compareNames(a.title, b.title, locale));
  const seen = new Set<string>();
  const duplicateTitles = new Set<string>();
  for (const doc of documents) (seen.has(doc.title) ? duplicateTitles : seen).add(doc.title);

  // The open document and the selected folder stay visible.
  const activeFolder = documents.find((d) => d.id === active)?.folderId ?? null;
  const selectedFolder = section.kind === 'folder' ? section.folderId : null;
  useEffect(() => revealFolder(activeFolder), [activeFolder]);
  useEffect(() => revealFolder(selectedFolder), [selectedFolder]);

  const dragged = (event: DragEvent) => event.dataTransfer.types.includes(DRAG_DOCUMENT) || event.dataTransfer.types.includes(DRAG_FOLDER);
  const move = async (event: DragEvent, target: string | null) => {
    const docId = event.dataTransfer.getData(DRAG_DOCUMENT);
    const folderId = event.dataTransfer.getData(DRAG_FOLDER);
    try {
      if (docId) {
        if (documents.find((d) => d.id === docId)?.folderId === target) return;
        await library.updateMeta(docId, { folderId: target });
      } else if (folderId) {
        const folder = folders.find((f) => f.id === folderId);
        if (!folder || folder.parentId === target || (target && descendantIds(folders, folderId).has(target))) return;
        await library.moveFolder(folderId, target);
      } else {
        return;
      }
      if (target) setFolderExpanded(target, true);
      await refreshLibrary();
    } catch (error) {
      notifyError(error);
    }
  };
  const dropZone = (target: string | null) => ({
    onDragOver: (event: DragEvent) => {
      if (!dragged(event)) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = 'move';
      setDropTarget(target ?? ROOT);
    },
    onDrop: (event: DragEvent) => {
      if (!dragged(event)) return;
      event.preventDefault();
      event.stopPropagation();
      setDropTarget(null);
      void move(event, target);
    },
  });

  const menuItems = (folder: Folder): FolderMenuItem[] => [
    { key: 'new', icon: <FilePlus2 size={14} aria-hidden />, label: t('sidebar.newDocument'), onSelect: () => { setSection({ kind: 'folder', folderId: folder.id }); onNewDocument(); } },
    { key: 'child', icon: <FolderPlus size={14} aria-hidden />, label: t('folders.newChild'), onSelect: () => { setFolderExpanded(folder.id, true); onAction({ kind: 'createFolder', parentId: folder.id }); } },
    { key: 'rename', icon: <Pencil size={14} aria-hidden />, label: t('folders.rename'), onSelect: () => onAction({ kind: 'renameFolder', folder }) },
    { key: 'move', icon: <FolderInput size={14} aria-hidden />, label: t('folders.move'), onSelect: () => onAction({ kind: 'moveFolder', folder }) },
    ...(folder.id === syncRoot ? [] : [{ key: 'delete', icon: <Trash2 size={14} aria-hidden />, label: t('folders.delete'), danger: true, onSelect: () => onAction({ kind: 'deleteFolder', folder }) }]),
  ];

  const renderLevel = (parentId: string | null, ancestors: Set<string>): ReactNode[] => [
    ...(subfolders.get(parentId) ?? []).filter((folder) => !ancestors.has(folder.id)).map((folder) => {
      const open = expanded.includes(folder.id);
      const hasChildren = (subfolders.get(folder.id)?.length ?? 0) + (files.get(folder.id)?.length ?? 0) > 0;
      const selected = selectedFolder === folder.id;
      const items = menuItems(folder);
      const select = () => {
        if (selected) return setFolderExpanded(folder.id, !open);
        setSection({ kind: 'folder', folderId: folder.id });
        setFolderExpanded(folder.id, true);
      };
      return <li key={folder.id}>
        <ContextMenu.Root>
          <ContextMenu.Trigger asChild>
            <div
              className={`folder-row ${dropTarget === folder.id ? 'drop-target' : ''}`}
              draggable
              onDragStart={(event) => {
                event.stopPropagation();
                event.dataTransfer.setData(DRAG_FOLDER, folder.id);
                event.dataTransfer.effectAllowed = 'move';
              }}
              {...dropZone(folder.id)}
            >
              {hasChildren ? <button type="button" className="icon-button small" aria-expanded={open} aria-label={t(open ? 'folders.collapse' : 'folders.expand', { name: folder.name })} onClick={() => setFolderExpanded(folder.id, !open)}>
                {open ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
              </button> : <span className="folder-toggle-spacer" />}
              <button type="button" className={`nav-item ${selected ? 'active' : ''}`} aria-current={selected ? 'page' : undefined} onClick={select}>
                {open && hasChildren ? <FolderOpen size={15} aria-hidden /> : <FolderClosed size={15} aria-hidden />}
                <span className="truncate">{folder.name}</span>
                <span className="nav-count">{files.get(folder.id)?.length ?? 0}</span>
              </button>
              <Menu.Root>
                <Menu.Trigger className="icon-button small folder-menu" aria-label={t('folders.actions', { name: folder.name })}><MoreHorizontal size={13} aria-hidden /></Menu.Trigger>
                <Menu.Portal><Menu.Content className="menu" align="end" sideOffset={4}>
                  {items.map((item) => <Menu.Item key={item.key} className={`menu-item ${item.danger ? 'menu-item-danger' : ''}`} onSelect={item.onSelect}>{item.icon}{item.label}</Menu.Item>)}
                </Menu.Content></Menu.Portal>
              </Menu.Root>
            </div>
          </ContextMenu.Trigger>
          <ContextMenu.Portal><ContextMenu.Content className="menu">
            {items.map((item) => <ContextMenu.Item key={item.key} className={`menu-item ${item.danger ? 'menu-item-danger' : ''}`} onSelect={item.onSelect}>{item.icon}{item.label}</ContextMenu.Item>)}
          </ContextMenu.Content></ContextMenu.Portal>
        </ContextMenu.Root>
        {hasChildren && open && <ul className="folder-children" {...dropZone(folder.id)}>{renderLevel(folder.id, new Set([...ancestors, folder.id]))}</ul>}
      </li>;
    }),
    ...(files.get(parentId) ?? []).map((doc) => (
      <DocItem key={doc.id} doc={doc} active={active === doc.id} compact showFileName={duplicateTitles.has(doc.title)} onAction={onAction} />
    )),
  ];

  return (
    <div
      className={`file-tree ${dropTarget === ROOT ? 'drop-target' : ''}`}
      {...dropZone(null)}
      onDragLeave={(event) => !event.currentTarget.contains(event.relatedTarget as Node | null) && setDropTarget(null)}
    >
      {folders.length + documents.length === 0 ? <p className="sidebar-empty">{t('sidebar.noDocuments')}</p> : <ul className="nav-list">{renderLevel(null, new Set())}</ul>}
    </div>
  );
}
