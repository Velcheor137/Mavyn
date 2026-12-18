import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render as renderDom, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { addFiles, refreshLibrary } from './workspace.ts';
import { createI18n, I18nextProvider } from '@mdr/i18n';
import { AppError, encodeText, sha256Hex } from '@mdr/core';
import { render } from '@mdr/markdown-engine';
import type { PlatformAdapter } from '@mdr/platform';
import { Library, MemoryBackend, type LibraryOptions } from '@mdr/storage';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { AppShell, DEFAULT_PREFERENCES, getSession, initWorkspace, openDocument, resetSyncForTests, resetWorkspaceForTests, ServicesProvider, usePreferences, useSync, type AppServices } from './index.ts';

const platform: PlatformAdapter = {
  kind: 'web',
  capabilities: { linkFiles: false, fileAssociations: false, print: false },
  pickFiles: async () => [],
  readLinked: async () => {
    throw new Error('not linked');
  },
  writeLinked: async () => {
    throw new Error('not linked');
  },
  saveAs: async () => {},
};

async function setup(text: string, options: LibraryOptions = {}) {
  const library = new Library(new MemoryBackend(), options);
  const i18n = createI18n('en');
  const services: AppServices = {
    library,
    platform,
    i18n,
    renderMarkdown: async (source, options) => render(source, options),
    appVersion: 'test',
  };
  const meta = await library.createDocument({ text, fileName: 'todo.md' });
  usePreferences.setState({ ...DEFAULT_PREFERENCES, locale: 'en', autosaveDelayMs: 200 });
  await initWorkspace(services);
  renderDom(
    <I18nextProvider i18n={i18n}>
      <ServicesProvider services={services}>
        <AppShell />
      </ServicesProvider>
    </I18nextProvider>,
  );
  await act(() => openDocument(meta.id));
  return { library, id: meta.id, i18n };
}

describe('AppShell', () => {
  beforeEach(() => {
    globalThis.matchMedia ??= ((query: string) =>
      ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);
  });
  afterEach(() => {
    cleanup();
    resetWorkspaceForTests();
  });

  it('toggles exactly the clicked task in the source, autosaves, and undoes', async () => {
    const source = '# Todo\r\n\r\n- [ ] same\r\n- [ ] same\r\n- [x] done\r\n';
    const { library, id } = await setup(source);

    const boxes = await screen.findAllByRole('checkbox', { name: /same/ });
    expect(boxes).toHaveLength(2);
    fireEvent.click(boxes[1]!);

    const expected = source.replace('- [ ] same\r\n- [x] done', '- [x] same\r\n- [x] done');
    expect(getSession(id)!.text).toBe(expected);
    await waitFor(async () => expect((await library.readContent(id)).text).toBe(expected), { timeout: 3000 });
    await waitFor(() => expect(screen.getByText('Saved')).toBeTruthy());

    // A second click before re-render must still hit the right marker.
    fireEvent.click(screen.getAllByRole('checkbox', { name: /same/ })[0]!);
    expect(getSession(id)!.text).toBe(expected.replace('- [ ] same', '- [x] same'));

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(getSession(id)!.text).toBe(source);
    await waitFor(async () => expect((await library.readContent(id)).text).toBe(source), { timeout: 3000 });
  });

  it('deletes a table row and a list item from the reader via the context menu, with undo', async () => {
    const user = userEvent.setup();
    const source = '| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n\n- one\n- two\n';
    const { library, id } = await setup(source);
    fireEvent.contextMenu(await screen.findByText('3'));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete table row' }));
    const withoutRow = '| a | b |\n|---|---|\n| 1 | 2 |\n\n- one\n- two\n';
    expect(getSession(id)!.text).toBe(withoutRow);
    await waitFor(() => expect(screen.queryByText('3')).toBeNull());

    fireEvent.contextMenu(screen.getByText('two'));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete list item' }));
    const withoutItem = '| a | b |\n|---|---|\n| 1 | 2 |\n\n- one\n';
    expect(getSession(id)!.text).toBe(withoutItem);
    await waitFor(async () => expect((await library.readContent(id)).text).toBe(withoutItem), { timeout: 3000 });

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(getSession(id)!.text).toBe(withoutRow);
  });

  it('edits text in place in the reader without touching the Markdown around it', async () => {
    const source = '# Title\n\nSome **bold** text\n\n- one\n';
    const { id } = await setup(source);
    const body = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('.markdown-body[contenteditable] [data-src-from]')?.closest<HTMLElement>('.markdown-body');
      if (!el) throw new Error('reader not editable yet');
      return el;
    });
    const text = () => getSession(id)!.text;
    const input = (inputType: string, data: string | null = null) =>
      act(() => {
        body.dispatchEvent(new InputEvent('beforeinput', { inputType, data, bubbles: true, cancelable: true }));
      });
    const caretIn = (content: string, offset: number) => {
      const span = [...body.querySelectorAll('[data-src-from]')].find((s) => s.textContent === content)!;
      document.getSelection()!.collapse(span.firstChild!, offset);
    };
    const rendered = (fragment: string) => waitFor(() => expect(body.textContent).toContain(fragment));

    caretIn('Some ', 4);
    await input('insertText', ',');
    expect(text()).toBe('# Title\n\nSome, **bold** text\n\n- one\n');
    await rendered('Some,');
    await input('insertText', '!');
    expect(text()).toBe('# Title\n\nSome,! **bold** text\n\n- one\n');
    await rendered('Some,!');

    // Backspace at the start of plain text deletes from the bold word, not its asterisks.
    caretIn(' text', 0);
    await input('deleteContentBackward');
    expect(text()).toBe('# Title\n\nSome,! **bol** text\n\n- one\n');
    await rendered('bol text');

    // Enter in a list item starts the next item; typing goes into it before it has any text.
    caretIn('one', 3);
    await input('insertParagraph');
    await input('insertText', 't');
    expect(text()).toBe('# Title\n\nSome,! **bol** text\n\n- one\n- t\n');
    await rendered('one\nt');

    // Enter in a paragraph splits it; Backspace at the start of the new one joins them again.
    caretIn('Title', 2);
    await input('insertParagraph');
    expect(text()).toBe('# Ti\n\ntle\n\nSome,! **bol** text\n\n- one\n- t\n');
    await rendered('tle');
    await input('deleteContentBackward');
    expect(text()).toBe('# Title\n\nSome,! **bol** text\n\n- one\n- t\n');

    await input('historyUndo');
    expect(text()).toBe('# Ti\n\ntle\n\nSome,! **bol** text\n\n- one\n- t\n');
  });

  it('opens the source at the caret placed in the reader', async () => {
    // jsdom has no layout for ranges; CodeMirror measures them when scrolling to the cursor.
    const range = Range.prototype as unknown as Record<string, unknown>;
    range.getClientRects = () => [];
    range.getBoundingClientRect = () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 });
    onTestFinished(() => {
      delete range.getClientRects;
      delete range.getBoundingClientRect;
    });
    await setup('# Title\n\nFirst paragraph\n\nSecond paragraph\n');
    const span = await waitFor(() => {
      const el = [...document.querySelectorAll('[data-src-from]')].find((s) => s.textContent === 'Second paragraph');
      if (!el) throw new Error('not rendered yet');
      return el;
    });
    act(() => {
      document.getSelection()!.collapse(span.firstChild!, 6);
      document.dispatchEvent(new Event('selectionchange'));
    });
    fireEvent.click(screen.getByRole('radio', { name: 'Source' }));
    const content = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('.cm-content');
      if (!el || document.activeElement !== el) throw new Error('editor not focused');
      return el;
    });
    const selection = document.getSelection()!;
    expect(content.contains(selection.anchorNode)).toBe(true);
    expect(selection.anchorNode!.textContent!.slice(0, selection.anchorOffset)).toBe('Second');
  });

  it('favorites, renames and trashes a document from its context menu in the list', async () => {
    const user = userEvent.setup();
    const { library, id } = await setup('# Keep\n');
    const row = () => document.querySelector('.doc-row')!;
    fireEvent.contextMenu(row());
    await user.click(await screen.findByRole('menuitem', { name: 'Add to favorites' }));
    await waitFor(async () => expect((await library.getDocument(id)).favorite).toBe(true));

    fireEvent.contextMenu(row());
    await user.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    const dialog = screen.getByRole('dialog', { name: 'Rename' });
    const input = within(dialog).getByLabelText('File name');
    await user.clear(input);
    await user.type(input, 'kept.md');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect((await library.getDocument(id)).fileName).toBe('kept.md'));

    fireEvent.contextMenu(row());
    await user.click(await screen.findByRole('menuitem', { name: 'Move to trash' }));
    await waitFor(async () => expect((await library.getDocument(id)).deletedAt).not.toBeNull());
  });

  it('shows documents inside their folders and moves them by dragging', async () => {
    const user = userEvent.setup();
    const { library, id } = await setup('# Root doc\n');
    const work = await library.createFolder('Work');
    const inside = await library.createDocument({ text: '# Inside\n', fileName: 'inside.md', folderId: work.id });
    await act(() => refreshLibrary());
    const nav = screen.getByRole('navigation', { name: 'Library navigation' });
    expect(within(nav).queryByText('Inside')).toBeNull();
    await user.click(within(nav).getByRole('button', { name: 'Expand Work' }));
    expect(within(nav).getByText('Inside')).toBeInTheDocument();

    const data = new Map<string, string>();
    const dataTransfer = {
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) ?? '',
      get types() {
        return [...data.keys()];
      },
      effectAllowed: '',
      dropEffect: '',
    };
    const workRow = within(nav).getByRole('button', { name: /^Work/ }).closest('.folder-row')!;
    fireEvent.dragStart(within(nav).getByText('Root doc').closest('li')!, { dataTransfer });
    fireEvent.dragOver(workRow, { dataTransfer });
    fireEvent.drop(workRow, { dataTransfer });
    await waitFor(async () => expect((await library.getDocument(id)).folderId).toBe(work.id));

    data.clear();
    fireEvent.dragStart(within(nav).getByText('Inside').closest('li')!, { dataTransfer });
    fireEvent.drop(nav.querySelector('.file-tree')!, { dataTransfer });
    await waitFor(async () => expect((await library.getDocument(inside.id)).folderId).toBeNull());

    fireEvent.contextMenu(workRow);
    await user.click(await screen.findByRole('menuitem', { name: 'Rename folder' }));
    expect(screen.getByRole('dialog', { name: 'Rename folder' })).toBeTruthy();
  });

  it('switches the interface language at runtime', async () => {
    await setup('# Hi\n');
    expect(screen.getAllByText('New document').length).toBeGreaterThan(0);
    act(() => usePreferences.getState().set({ locale: 'ru' }));
    await waitFor(() => expect(screen.getAllByText('Новый документ').length).toBeGreaterThan(0));
    expect(document.documentElement.lang).toBe('ru');
  });

  it('creates nested folders, collapses them, rejects duplicate rename and moves them', async () => {
    const user = userEvent.setup();
    const { library } = await setup('# Local\n');
    const parent = await library.createFolder('Projects');
    await act(() => refreshLibrary());
    await user.click(screen.getByRole('button', { name: 'Folder actions: Projects' }));
    await user.click(screen.getByRole('menuitem', { name: 'New subfolder' }));
    let dialog = screen.getByRole('dialog', { name: 'New folder' });
    await user.type(within(dialog).getByLabelText('Folder name'), 'Drafts');
    await user.click(within(dialog).getByRole('button', { name: 'Create folder' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const child = (await library.listFolders()).find((f) => f.name === 'Drafts')!;
    expect(child.parentId).toBe(parent.id);
    await user.click(screen.getByRole('button', { name: 'Collapse Projects' }));
    expect(screen.queryByRole('button', { name: 'Folder actions: Drafts' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Expand Projects' }));

    await library.createFolder('Taken', parent.id);
    await act(() => refreshLibrary());
    await user.click(screen.getByRole('button', { name: 'Folder actions: Drafts' }));
    await user.click(screen.getByRole('menuitem', { name: 'Rename folder' }));
    dialog = screen.getByRole('dialog', { name: 'Rename folder' });
    const input = within(dialog).getByLabelText('Folder name');
    await user.clear(input);
    await user.type(input, 'Taken');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('A folder with this name already exists here.');
    expect(input).toHaveValue('Taken');
    await user.clear(input);
    await user.type(input, 'Ready');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await user.click(screen.getByRole('button', { name: 'Folder actions: Ready' }));
    await user.click(screen.getByRole('menuitem', { name: 'Move folder' }));
    dialog = screen.getByRole('dialog', { name: 'Move folder' });
    expect(within(dialog).queryByRole('option', { name: /Ready/ })).toBeNull();
    await user.selectOptions(within(dialog).getByLabelText('Destination'), '');
    await user.click(within(dialog).getByRole('button', { name: 'Move' }));
    await waitFor(async () => expect((await library.listFolders()).find((f) => f.id === child.id)?.parentId).toBeNull());
  }, 20_000);

  it('renames and moves a document without changing its source', async () => {
    const user = userEvent.setup();
    const source = '# Keep\r\n\r\n- [ ] task\r\n';
    const { library, id } = await setup(source);
    const parent = await library.createFolder('Проекты');
    const child = await library.createFolder('Работа', parent.id);
    await act(() => refreshLibrary());
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
    let dialog = screen.getByRole('dialog', { name: 'Rename' });
    const input = within(dialog).getByLabelText('File name');
    await user.clear(input);
    await user.type(input, 'заметки.md');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((await library.getDocument(id)).fileName).toBe('заметки.md');
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Move to folder' }));
    dialog = screen.getByRole('dialog', { name: 'Move to folder' });
    await user.selectOptions(within(dialog).getByLabelText('Destination'), child.id);
    await user.click(within(dialog).getByRole('button', { name: 'Move' }));
    await waitFor(async () => expect((await library.getDocument(id)).folderId).toBe(child.id));
    expect((await library.readContent(id)).text).toBe(source);
    act(() => usePreferences.getState().set({ locale: 'ru' }));
    expect(await screen.findByRole('button', { name: 'Действия с папкой: Работа' })).toBeTruthy();
  });

  it('updates the move warning when a document becomes synced while its dialog is open', async () => {
    const user = userEvent.setup();
    const { library, id } = await setup('# Local\n');
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Move to folder' }));
    const dialog = screen.getByRole('dialog', { name: 'Move to folder' });
    const hint = 'Outside the synced folder this document keeps syncing, but stays in its current place on your other devices.';
    expect(within(dialog).queryByText(hint)).toBeNull();
    await library.updateMeta(id, { remote: { serverId: 'server', libraryId: 'remote', baseRevisionId: 'r', baseHash: 'h', conflict: null } });
    await act(() => refreshLibrary());
    expect(within(dialog).getByText(hint)).toBeTruthy();
  });

  it('offers no version history anywhere', async () => {
    const user = userEvent.setup();
    await setup('# Only the current text\n');
    expect(await screen.findByRole('button', { name: 'Undo' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Version history' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Settings' }));
    const settings = screen.getByRole('dialog', { name: 'Settings' });
    expect(within(settings).queryByRole('combobox', { name: 'History retention' })).toBeNull();
    expect(within(settings).queryByRole('button', { name: 'Clean up history' })).toBeNull();
  });

  it('creates a new document inside the open folder, shows it there and saves typed text', async () => {
    const { library } = await setup('# Existing\n');
    const folder = await library.createFolder('Work');
    await act(() => refreshLibrary());
    fireEvent.click(await screen.findByRole('button', { name: /^Work/ }));
    fireEvent.click(screen.getAllByRole('button', { name: 'New document' })[0]!);

    await waitFor(async () => expect((await library.listDocuments()).length).toBe(2));
    const created = (await library.listDocuments()).find((d) => d.title !== 'Existing')!;
    expect(created.folderId).toBe(folder.id);
    // Visible in the folder the user is looking at.
    const list = screen.getByRole('navigation', { name: 'Library navigation' });
    expect(within(list).getByText('Untitled')).toBeInTheDocument();

    const session = getSession(created.id)!;
    act(() => session.apply([{ from: session.text.length, to: session.text.length, insert: 'typed text' }], 'editor'));
    await waitFor(async () => expect((await library.readContent(created.id)).text).toContain('typed text'), { timeout: 3000 });
  });

  it('creates a code file by name and shows it as source only, without Markdown tools', async () => {
    const user = userEvent.setup();
    const { library } = await setup('# Existing\n');
    await user.click(screen.getByRole('button', { name: 'New file…' }));
    const dialog = screen.getByRole('dialog', { name: 'New file' });
    const input = within(dialog).getByLabelText('File name');
    await user.clear(input);
    await user.type(input, 'script.py');
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));
    await waitFor(async () => expect((await library.listDocuments()).some((d) => d.fileName === 'script.py')).toBe(true));
    const created = (await library.listDocuments()).find((d) => d.fileName === 'script.py')!;
    expect(created.title).toBe('script.py');
    expect((await library.readContent(created.id)).text).toBe('');
    await waitFor(() => expect(screen.queryByRole('radiogroup', { name: 'View mode' })).toBeNull());
    expect(screen.queryByRole('toolbar', { name: 'Formatting' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
  });

  it('imports a windows-1251 text file and downloads it in the same encoding', async () => {
    const saveAs = vi.spyOn(platform, 'saveAs');
    const { library } = await setup('# Existing\n');
    const text = 'Журнал работы сервера: всё в порядке, ошибок нет.\r\n'.repeat(10);
    const bytes = encodeText(text, 'windows-1251');
    await act(async () => {
      await addFiles([{ name: 'server.log', bytes, locator: null, fingerprint: null }]);
    });
    const doc = (await library.listDocuments()).find((d) => d.fileName === 'server.log')!;
    expect(doc.encoding).toBe('windows-1251');
    expect((await library.readContent(doc.id)).text).toBe(text);
    fireEvent.click(await screen.findByRole('button', { name: 'Download' }));
    await waitFor(() => expect(saveAs).toHaveBeenCalledTimes(1));
    expect(saveAs.mock.calls[0]![1]).toEqual(bytes);
  });

  it('shows a CSV file as an editable table and writes edits back as CSV text', async () => {
    const user = userEvent.setup();
    const { library } = await setup('# Existing\n');
    await act(async () => {
      await addFiles([{ name: 'people.csv', bytes: new TextEncoder().encode('name;age\r\nAnna;31\r\n'), locator: null, fingerprint: null }]);
    });
    const doc = (await library.listDocuments()).find((d) => d.fileName === 'people.csv')!;
    const grid = await screen.findByRole('grid', { name: 'people' });
    expect(screen.getByRole('radio', { name: 'Table' })).toHaveAttribute('aria-checked', 'true');
    expect(within(grid).getByText('Anna')).toBeInTheDocument();
    // A2 → type a new name.
    grid.focus();
    await user.keyboard('{ArrowDown}Boris{Enter}');
    await waitFor(async () => expect((await library.readContent(doc.id)).text).toBe('name;age\r\nBoris;31\r\n'), { timeout: 4000 });
    // Text arriving without key events (on-screen keyboards, IME) starts an edit too: B2.
    await user.keyboard('{ArrowUp}{ArrowRight}');
    const cellInput = screen.getByRole('textbox', { name: 'Edit cell B2' });
    expect(cellInput).toHaveFocus();
    fireEvent.change(cellInput, { target: { value: '45' } });
    fireEvent.keyDown(cellInput, { key: 'Enter' });
    await waitFor(async () => expect((await library.readContent(doc.id)).text).toBe('name;age\r\nBoris;45\r\n'), { timeout: 4000 });
    await user.click(screen.getByRole('radio', { name: 'Text' }));
    expect(screen.queryByRole('grid')).toBeNull();
  });

  it('edits an xlsx file in place and autosaves it with recalculated formulas', async () => {
    const { library } = await setup('# Existing\n');
    const bytes = new Uint8Array(readFileSync(resolve(__dirname, '../../../tests/fixtures/files/sample.xlsx')));
    await act(async () => {
      await addFiles([{ name: 'report.xlsx', bytes, locator: null, fingerprint: null }]);
    });
    const doc = (await library.listDocuments()).find((d) => d.fileName === 'report.xlsx')!;
    const grid = await screen.findByRole('grid', { name: 'Отчёт' }, { timeout: 8000 });
    expect(await within(grid).findByText('225')).toBeInTheDocument();
    const user = userEvent.setup();
    grid.focus();
    // B3 (plan for January) 100 → 150; the total in C5 is a formula over C, so edit C3 instead.
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowRight}{ArrowRight}200{Enter}');
    expect(await within(grid).findByText('330')).toBeInTheDocument();
    await waitFor(async () => expect((await library.getDocument(doc.id)).contentHash).not.toBe(doc.contentHash), { timeout: 8000 });
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await library.readFile(doc.id)).bytes.slice().buffer as ArrayBuffer);
    const ws = wb.getWorksheet('Отчёт')!;
    expect(ws.getCell('C3').value).toBe(200);
    expect(ws.getCell('C5').value).toMatchObject({ formula: 'SUM(C3:C4)', result: 330 });
    // The original of import stays for "Restore original".
    expect(await sha256Hex((await library.readOriginal(doc.id)).bytes)).toBe(await sha256Hex(bytes));
  }, 30_000);

  it('edits a Word document: view first, then Edit, autosaved into document.xml', async () => {
    const { library } = await setup('# Existing\n');
    const bytes = new Uint8Array(readFileSync(resolve(__dirname, '../../../tests/fixtures/files/sample.docx')));
    await act(async () => {
      await addFiles([{ name: 'letter.docx', bytes, locator: null, fingerprint: null }]);
    });
    const doc = (await library.listDocuments()).find((d) => d.fileName === 'letter.docx')!;
    const user = userEvent.setup();
    expect(await screen.findByRole('radio', { name: 'View' }, { timeout: 8000 })).toHaveAttribute('aria-checked', 'true');
    await user.click(screen.getByRole('radio', { name: 'Edit' }));
    const editor = await screen.findByRole('textbox', { name: 'Document text' });
    expect(editor.textContent).toContain('Пример документа Word');
    // jsdom cannot type into ProseMirror; a toolbar edit goes through the same save path.
    await user.click(screen.getByRole('button', { name: 'Insert table' }));
    await waitFor(async () => expect((await library.getDocument(doc.id)).contentHash).not.toBe(doc.contentHash), { timeout: 8000 });
    const { unzipSync, strFromU8 } = await import('fflate');
    const xml = strFromU8(unzipSync((await library.readFile(doc.id)).bytes)['word/document.xml']!);
    expect(xml.match(/<w:tbl>/g)).toHaveLength(2);
    // Untouched content keeps its exact XML (link with its relationship).
    expect(xml).toContain('<w:hyperlink r:id="rLink"><w:r><w:t>ссылкой</w:t></w:r></w:hyperlink>');
  }, 30_000);

  it('gives each new document in a folder its own name', async () => {
    const { library } = await setup('# Existing\n');
    await act(() => refreshLibrary());
    for (let i = 0; i < 3; i++) {
      fireEvent.click(screen.getAllByRole('button', { name: 'New document' })[0]!);
      await waitFor(async () => expect((await library.listDocuments()).length).toBe(2 + i));
    }
    const names = (await library.listDocuments()).map((d) => d.fileName).filter((n) => n.startsWith('Untitled')).sort();
    expect(names).toEqual(['Untitled 2.md', 'Untitled 3.md', 'Untitled.md']);
  });

  it('deletes a folder with its subfolders and documents after confirmation', async () => {
    const user = userEvent.setup();
    const { library } = await setup('# Outside\n');
    const old = await library.createFolder('Old');
    const inner = await library.createFolder('Inner', old.id);
    const doc = await library.createDocument({ text: '# Inside\n', fileName: 'inside.md', folderId: inner.id });
    await act(() => refreshLibrary());
    await user.click(screen.getByRole('button', { name: 'Folder actions: Old' }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete folder' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete folder' });
    expect(within(dialog).getByText('“Old”, its subfolders and 1 document will be moved to Trash.')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Move to Trash' }));
    await waitFor(async () => expect(await library.listFolders()).toHaveLength(0));
    expect((await library.getDocument(doc.id)).deletedAt).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Folder actions: Old' })).toBeNull();
  }, 20_000);

  it('adds opened files to the folder being viewed and says so', async () => {
    const { library } = await setup('# Existing\n');
    const folder = await library.createFolder('Work');
    await act(() => refreshLibrary());
    fireEvent.click(await screen.findByRole('button', { name: /^Work/ }));
    await act(async () => {
      await addFiles([{ name: 'notes.md', bytes: new TextEncoder().encode('# Notes\n'), locator: null, fingerprint: null }]);
    });
    const added = (await library.listDocuments()).find((d) => d.fileName === 'notes.md')!;
    expect(added.folderId).toBe(folder.id);
    expect(await screen.findByText('File added to “Work”')).toBeInTheDocument();
    const list = screen.getByRole('navigation', { name: 'Library navigation' });
    expect(within(list).getByText('Notes')).toBeInTheDocument();
  });

  it('opens each dropped file in its own tab and puts it in the synced library folder', async () => {
    const { library } = await setup('# Existing\n');
    const root = await library.createFolder('Server library');
    await act(() => refreshLibrary());
    useSync.setState({ connection: { serverId: 's', baseUrl: 'http://s', userId: 'u', username: 'u', libraryId: 'l', libraryName: 'Server library', folderId: root.id, cursor: '' } });
    try {
      const files = [new File(['# One\n'], 'one.md'), new File(['two'], 'two.txt')];
      const app = document.querySelector('.app')!;
      await act(async () => {
        fireEvent.drop(app, { dataTransfer: { files, types: ['Files'] } });
      });
      await waitFor(() => expect(screen.getAllByRole('tab')).toHaveLength(3));
      expect(screen.getByRole('tab', { name: 'two.txt', selected: true })).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'One' })).toBeInTheDocument();
      const added = (await library.listDocuments()).filter((d) => d.fileName !== 'todo.md');
      expect(added.map((d) => [d.fileName, d.folderId]).sort()).toEqual([['one.md', root.id], ['two.txt', root.id]]);
    } finally {
      resetSyncForTests();
    }
  });

  it('downloads and trashes the open document from the toolbar, with undo', async () => {
    const saveAs = vi.spyOn(platform, 'saveAs');
    const { library, id } = await setup('# Report\n');
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    await waitFor(() => expect(saveAs).toHaveBeenCalledTimes(1));
    const [name, bytes, mime] = saveAs.mock.calls[0]!;
    expect([name, mime]).toEqual(['todo.md', 'text/markdown;charset=utf-8']);
    expect(new TextDecoder().decode(bytes)).toBe('# Report\n');

    fireEvent.click(screen.getByRole('button', { name: 'Move to trash' }));
    const toast = await screen.findByText('“Report” moved to Trash');
    expect((await library.getDocument(id)).deletedAt).not.toBeNull();
    fireEvent.click(within(toast.closest('.toast') as HTMLElement).getByRole('button', { name: 'Undo' }));
    await waitFor(async () => expect((await library.getDocument(id)).deletedAt).toBeNull());
    expect(await screen.findByRole('tab', { name: /Report/ })).toBeInTheDocument();
    saveAs.mockRestore();
  });

  it('creates a new document with the open tag or as a favorite', async () => {
    const { library } = await setup('# Tagged\n');
    const first = (await library.listDocuments())[0]!;
    await library.updateMeta(first.id, { tags: ['ideas'] });
    await act(() => refreshLibrary());
    fireEvent.click(screen.getByRole('button', { name: 'Tags' }));
    fireEvent.click(await screen.findByRole('button', { name: /^ideas/ }));
    fireEvent.click(screen.getAllByRole('button', { name: 'New document' })[0]!);
    await waitFor(async () => expect((await library.listDocuments()).filter((d) => d.tags.includes('ideas'))).toHaveLength(2));
  });

  it('imports a PDF as a view-only document without an editor and downloads the original', async () => {
    const saveAs = vi.spyOn(platform, 'saveAs');
    const { library } = await setup('# Existing\n');
    const bytes = new TextEncoder().encode('%PDF-1.7\nnot really rendered in jsdom');
    await act(async () => {
      await addFiles([{ name: 'Отчёт.pdf', bytes, locator: null, fingerprint: null }]);
    });
    const doc = (await library.listDocuments()).find((d) => d.fileName === 'Отчёт.pdf')!;
    expect(doc).toMatchObject({ kind: 'file', mime: 'application/pdf', title: 'Отчёт' });
    expect(await screen.findByRole('toolbar', { name: 'View only' })).toBeInTheDocument();
    expect(screen.queryByRole('radiogroup', { name: 'View mode' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Version history' })).toBeNull();
    expect(getSession(doc.id)).toBeUndefined();

    fireEvent.click(screen.getByRole('button', { name: 'Download original' }));
    await waitFor(() => expect(saveAs).toHaveBeenCalledTimes(1));
    expect(saveAs.mock.calls[0]![0]).toBe('Отчёт.pdf');
    expect(saveAs.mock.calls[0]![2]).toBe('application/pdf');
    expect(saveAs.mock.calls[0]![1]).toEqual(bytes);
    saveAs.mockRestore();
  });

  it('refuses binary files that are too large or not what their name says', async () => {
    const { library } = await setup('# Existing\n');
    await act(async () => {
      await addFiles([{ name: 'fake.docx', bytes: new TextEncoder().encode('%PDF-1.7'), locator: null, fingerprint: null }]);
    });
    expect(await screen.findByText('This file type is not supported.')).toBeInTheDocument();
    await act(async () => {
      await addFiles([{ name: 'huge.pdf', bytes: new Uint8Array(50 * 1024 * 1024 + 1), locator: null, fingerprint: null }]);
    });
    expect(await screen.findByText('The file is larger than 50 MB.')).toBeInTheDocument();
    expect((await library.listDocuments()).map((d) => d.fileName)).toEqual(['todo.md']);
  });

  it('renders untrusted HTML inert and keeps raw-HTML checkboxes non-interactive', async () => {
    await setup('<input type="checkbox"> fake\n\n<img src=x onerror="window.__pwned=1">\n\n- [ ] real\n');
    const real = await screen.findByRole('checkbox', { name: /real/ });
    expect((real as HTMLInputElement).disabled).toBe(false);
    const all = screen.getAllByRole('checkbox');
    expect(all.filter((b) => !(b as HTMLInputElement).disabled)).toHaveLength(1);
    expect((window as { __pwned?: number }).__pwned).toBeUndefined();
  });
});
