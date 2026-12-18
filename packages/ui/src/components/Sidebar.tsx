import { compareNames } from '@mdr/core';
import { useTranslation } from '@mdr/i18n';
import { Clock, FileCode2, Files, FolderOpen, FolderPlus, Hash, Plus, Search, Settings, Star, Trash2, X } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { SyncStatus } from './SyncStatus.tsx';
import { DocItem } from './DocItem.tsx';
import { FileTree } from './FileTree.tsx';
import { LibraryDialog, type LibraryAction } from './LibraryDialogs.tsx';
import { openDocument, search, setSection, useWorkspace } from '../workspace.ts';

type View = 'files' | 'favorites' | 'recent' | 'tags' | 'trash';

export function Sidebar({ onNewDocument, onNewFile, onOpenFile, onOpenSettings }: { onNewDocument(): void; onNewFile(): void; onOpenFile(): void; onOpenSettings(): void }) {
  const { t, i18n } = useTranslation();
  const [action, setAction] = useState<LibraryAction | null>(null);
  const documents = useWorkspace((s) => s.documents);
  const folders = useWorkspace((s) => s.folders);
  const section = useWorkspace((s) => s.section);
  const query = useWorkspace((s) => s.query);
  const hits = useWorkspace((s) => s.hits);
  const active = useWorkspace((s) => s.active);
  const locale = i18n.language;
  // The tag list is a view of its own; the section stays "all" until a tag is picked.
  const [tagsOpen, setTagsOpen] = useState(section.kind === 'tag');
  const view: View = section.kind === 'folder' ? 'files' : section.kind === 'tag' ? 'tags' : section.kind === 'all' ? (tagsOpen ? 'tags' : 'files') : section.kind;
  const openView = (next: View) => {
    setTagsOpen(next === 'tags');
    setSection(next === 'favorites' || next === 'recent' || next === 'trash' ? { kind: next } : { kind: 'all' });
  };

  const live = documents.filter((d) => d.deletedAt === null);
  const tags = useMemo(() => {
    const map = new Map<string, number>();
    for (const doc of live) for (const tag of doc.tags) map.set(tag, (map.get(tag) ?? 0) + 1);
    return [...map].sort((a, b) => compareNames(a[0], b[0], locale));
  }, [live, locale]);

  const visible = useMemo(() => {
    switch (view) {
      case 'favorites':
        return live.filter((d) => d.favorite).sort((a, b) => compareNames(a.title, b.title, locale));
      case 'recent':
        return live.filter((d) => d.openedAt).sort((a, b) => b.openedAt!.localeCompare(a.openedAt!)).slice(0, 30);
      case 'trash':
        return documents.filter((d) => d.deletedAt !== null).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      default:
        return [];
    }
  }, [view, live, documents, locale]);

  // Documents sharing a title (e.g. conflict copies) are told apart by file name.
  const duplicateTitles = useMemo(() => {
    const seen = new Set<string>();
    const dupes = new Set<string>();
    for (const doc of documents) (seen.has(doc.title) ? dupes : seen).add(doc.title);
    return dupes;
  }, [documents]);

  const byId = new Map(documents.map((d) => [d.id, d]));
  const views: Array<[View, ReactNode, string]> = [
    ['files', <Files key="f" size={15} aria-hidden />, t('sidebar.files')],
    ['favorites', <Star key="s" size={15} aria-hidden />, t('sidebar.favorites')],
    ['recent', <Clock key="c" size={15} aria-hidden />, t('sidebar.recent')],
    ['tags', <Hash key="h" size={15} aria-hidden />, t('sidebar.tags')],
    ['trash', <Trash2 key="t" size={15} aria-hidden />, t('sidebar.trash')],
  ];

  return (
    <nav className="sidebar" aria-label={t('a11y.mainNavigation')}>
      <div className="sidebar-actions">
        <button type="button" className="button button-primary flex-1" onClick={onNewDocument}>
          <Plus size={15} aria-hidden />
          {t('sidebar.newDocument')}
        </button>
        <button type="button" className="icon-button" onClick={onNewFile} aria-label={t('sidebar.newFile')} title={`${t('sidebar.newFile')} (Alt+Shift+N)`}>
          <FileCode2 size={16} aria-hidden />
        </button>
        <button type="button" className="icon-button" onClick={onOpenFile} aria-label={t('sidebar.openFile')} title={`${t('sidebar.openFile')} (Ctrl+O)`}>
          <FolderOpen size={16} aria-hidden />
        </button>
      </div>

      <div className="search-box">
        <Search size={14} aria-hidden className="muted" />
        <input
          id="library-search"
          type="search"
          value={query}
          placeholder={t('sidebar.searchPlaceholder')}
          aria-label={t('sidebar.search')}
          onChange={(e) => void search(e.currentTarget.value)}
        />
        {query && (
          <button type="button" className="icon-button small" onClick={() => void search('')} aria-label={t('sidebar.clearSearch')}>
            <X size={12} aria-hidden />
          </button>
        )}
      </div>

      {hits ? (
        <div className="sidebar-scroll">
          <p className="sidebar-heading">{t('sidebar.searchResults', { count: hits.length })}</p>
          {hits.length === 0 && <p className="sidebar-empty">{t('sidebar.noResults')}</p>}
          <ul className="doc-list">
            {hits.map((hit) => {
              const doc = byId.get(hit.documentId);
              if (!doc) return null;
              return (
                <li key={hit.documentId}>
                  <button type="button" className={`doc-item ${active === doc.id ? 'active' : ''}`} onClick={() => void openDocument(doc.id)}>
                    <span className="doc-title">{doc.title}</span>
                    <Highlighted text={hit.snippet} ranges={hit.ranges} />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : (
        <>
          <div className="view-tabs" role="toolbar" aria-label={t('sidebar.library')}>
            {views.map(([key, icon, label]) => (
              <button key={key} type="button" className={`icon-button view-tab ${view === key ? 'active' : ''}`} aria-pressed={view === key} aria-label={label} title={label} onClick={() => openView(key)}>
                {icon}
              </button>
            ))}
          </div>
          <div className="sidebar-scroll">
            <div className="sidebar-heading-row">
              <p className="sidebar-heading">{views.find(([key]) => key === view)![2]}</p>
              {view === 'files' && (
                <button type="button" className="icon-button small" onClick={() => setAction({ kind: 'createFolder', parentId: null })} aria-label={t('sidebar.newFolder')} title={t('sidebar.newFolder')}>
                  <FolderPlus size={13} aria-hidden />
                </button>
              )}
            </div>

            {view === 'files' && <FileTree folders={folders} documents={live} onAction={setAction} onNewDocument={onNewDocument} />}

            {view === 'tags' && (
              <>
                {tags.length === 0 && <p className="sidebar-empty">{t('sidebar.noTags')}</p>}
                <ul className="nav-list">
                  {tags.map(([tag, count]) => {
                    const open = section.kind === 'tag' && section.tag === tag;
                    return (
                      <li key={tag}>
                        <button type="button" className={`nav-item ${open ? 'active' : ''}`} aria-expanded={open} onClick={() => setSection(open ? { kind: 'all' } : { kind: 'tag', tag })}>
                          <Hash size={15} aria-hidden />
                          <span className="truncate">{tag}</span>
                          <span className="nav-count">{count}</span>
                        </button>
                        {open && (
                          <ul className="folder-children">
                            {live.filter((d) => d.tags.includes(tag)).sort((a, b) => compareNames(a.title, b.title, locale)).map((doc) => (
                              <DocItem key={doc.id} doc={doc} active={active === doc.id} compact showFileName={duplicateTitles.has(doc.title)} onAction={setAction} />
                            ))}
                          </ul>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </>
            )}

            {(view === 'favorites' || view === 'recent' || view === 'trash') && (
              <>
                {visible.length === 0 && <p className="sidebar-empty">{t(view === 'trash' ? 'sidebar.emptyTrash' : 'sidebar.noDocuments')}</p>}
                <ul className="doc-list">
                  {visible.map((doc) => (
                    <DocItem key={doc.id} doc={doc} active={active === doc.id} trash={view === 'trash'} showFileName={duplicateTitles.has(doc.title)} onAction={setAction} />
                  ))}
                </ul>
              </>
            )}
          </div>
        </>
      )}

      <div className="sidebar-footer">
        <button type="button" className="nav-item" onClick={onOpenSettings}>
          <Settings size={15} aria-hidden />
          <span>{t('sidebar.settings')}</span>
        </button>
        <SyncStatus />
      </div>
      {action && <LibraryDialog action={action} onClose={() => setAction(null)} />}
    </nav>
  );
}

function Highlighted({ text, ranges }: { text: string; ranges: Array<[number, number]> }) {
  const parts: ReactNode[] = [];
  let pos = 0;
  ranges.forEach(([from, to], i) => {
    if (from < pos) return;
    parts.push(text.slice(pos, from), <mark key={i}>{text.slice(from, to)}</mark>);
    pos = to;
  });
  parts.push(text.slice(pos));
  return <span className="doc-snippet">{parts}</span>;
}
