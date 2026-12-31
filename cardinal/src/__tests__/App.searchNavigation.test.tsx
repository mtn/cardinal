import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { forwardRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import App from '../App';
import { FilesTabContent } from '../components/FilesTabContent';
import { DIRECTORY_SCOPE_OPEN_STORAGE_KEY } from '../hooks/useFileSearch';
import { SearchStatusCode } from '../types/ipc';

const mocks = vi.hoisted(() => ({
  navigateSearchHistory: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('../components/FilesTabContent', { spy: true });
vi.mock('../runtime/tauriEventRuntime', () => ({
  subscribeIconUpdate: vi.fn(),
  subscribeQuickLookKeydown: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: {
      language: 'en-US',
      changeLanguage: vi.fn().mockResolvedValue(undefined),
    },
  }),
}));

vi.mock('../components/MiddleEllipsisHighlight', () => ({
  MiddleEllipsisHighlight: () => null,
}));

vi.mock('../components/PermissionOverlay', () => ({
  PermissionOverlay: () => null,
}));

vi.mock('../components/PreferencesOverlay', () => ({
  default: () => null,
}));

vi.mock('../components/StatusBar', () => ({
  default: () => null,
}));

vi.mock('../components/FSEventsPanel', () => ({
  default: forwardRef(function MockFSEventsPanel(_props, _ref) {
    return null;
  }),
}));

vi.mock('../hooks/useColumnResize', () => ({
  useColumnResize: () => ({
    colWidths: {
      filename: 200,
      path: 300,
      size: 100,
      modified: 120,
      created: 120,
    },
    onResizeStart: vi.fn(() => vi.fn()),
    autoFitColumns: vi.fn(),
  }),
}));

vi.mock('../hooks/useEventColumnWidths', () => ({
  useEventColumnWidths: () => ({
    eventColWidths: {
      time: 120,
      event: 180,
      name: 180,
      path: 260,
    },
    onEventResizeStart: vi.fn(),
    autoFitEventColumns: vi.fn(),
  }),
}));

vi.mock('../hooks/useRecentFSEvents', () => ({
  useRecentFSEvents: () => ({
    filteredEvents: [],
  }),
}));

vi.mock('../hooks/useQuickLook', () => ({
  useQuickLook: () => ({
    toggleQuickLook: vi.fn(),
    updateQuickLook: vi.fn(),
    closeQuickLook: vi.fn(),
  }),
}));

vi.mock('../hooks/useSearchHistory', () => ({
  useSearchHistory: () => ({
    handleInputChange: vi.fn(),
    navigate: mocks.navigateSearchHistory,
    ensureTailValue: vi.fn(),
    resetCursorToTail: vi.fn(),
  }),
}));

vi.mock('../hooks/useFullDiskAccessPermission', () => ({
  useFullDiskAccessPermission: () => ({
    status: 'granted',
    isChecking: false,
    requestPermission: vi.fn(),
  }),
}));

vi.mock('../hooks/useAppPreferences', () => ({
  useAppPreferences: () => ({
    isPreferencesOpen: false,
    closePreferences: vi.fn(),
    trayIconEnabled: false,
    setTrayIconEnabled: vi.fn(),
    watchRoot: '/',
    defaultWatchRoot: '/',
    ignorePaths: ['/Volumes'],
    defaultIgnorePaths: ['/Volumes'],
    preferencesResetToken: 0,
    handleWatchConfigChange: vi.fn(),
    handleResetPreferences: vi.fn(),
  }),
}));

vi.mock('../hooks/useAppWindowListeners', () => ({
  useAppWindowListeners: () => ({ isWindowFocused: true }),
}));

vi.mock('../hooks/useContextMenu', () => ({
  useContextMenu: () => ({
    showContextMenu: vi.fn(),
    showHeaderContextMenu: vi.fn(),
  }),
}));

describe('App search result keyboard navigation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.navigateSearchHistory.mockReturnValue(null);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === 'get_app_status') return 'Ready';
      if (command === 'search') {
        const { query } = args as { query: string | null };
        const results = query === 'none' ? [] : query ? [101, 202] : [303];
        return { results, statusCode: SearchStatusCode.OK };
      }
      if (command === 'get_nodes_info') {
        const paths: Record<number, string> = {
          101: '/first-result',
          202: '/second-result',
          303: '/unfiltered',
        };
        return (args as { results: number[] }).results.map((id) => ({ path: paths[id] }));
      }
      if (command === 'get_sorted_view') return [202, 101];
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.removeItem(DIRECTORY_SCOPE_OPEN_STORAGE_KEY);
  });

  const selectedPaths = () =>
    Array.from(document.querySelectorAll('.row-selected[aria-selected="true"]'), (row) =>
      row.getAttribute('data-row-path'),
    );

  const renderSearch = async (query = 'needle') => {
    render(<App />);
    await screen.findByTitle('/unfiltered');
    const input = screen.getByLabelText('search.aria.searchInput');
    act(() => input.focus());
    if (query) {
      fireEvent.change(input, { target: { value: query } });
      await waitFor(() => expect(selectedPaths()).toEqual(['/first-result']));
    }
    return input;
  };

  it('passes main query and folder scope separately to the files tab content', async () => {
    await renderSearch();
    fireEvent.click(screen.getByRole('button', { name: 'search.options.directoryScope' }));
    const scope = screen.getByRole('textbox', { name: 'search.options.directoryScope' });
    fireEvent.change(scope, { target: { value: 'Work/Docs' } });
    await waitFor(() =>
      expect(vi.mocked(FilesTabContent).mock.lastCall?.[0]).toMatchObject({
        currentDirectoryQuery: 'Work/Docs',
        currentQuery: 'needle',
      }),
    );
  });

  it('selects the first loaded result without stealing focus or opening it until Return', async () => {
    const input = await renderSearch();
    expect(input).toHaveFocus();
    expect(invoke).not.toHaveBeenCalledWith('open_path', expect.anything());
    vi.mocked(invoke).mockClear();
    fireEvent.keyDown(input, { key: 'Enter', repeat: true });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(invoke).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(invoke).toHaveBeenCalledExactlyOnceWith('open_path', { path: '/first-result' });
  });

  it('moves down from the default selection at the history tail and opens that row', async () => {
    const input = await renderSearch();
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(mocks.navigateSearchHistory).toHaveBeenCalledWith('newer');
    expect(input).not.toHaveFocus();
    expect(selectedPaths()).toEqual(['/second-result']);
    fireEvent.keyDown(document.body, { key: 'Enter' });
    expect(invoke).toHaveBeenCalledWith('open_path', { path: '/second-result' });
  });

  it('uses the first displayed result after sorting', async () => {
    const input = await renderSearch();
    fireEvent.click(screen.getByRole('button', { name: 'columns.filename' }));
    await waitFor(() => expect(selectedPaths()).toEqual(['/second-result']));
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(invoke).toHaveBeenCalledWith('open_path', { path: '/second-result' });
  });

  it('does not open the previous selection while another search is pending', async () => {
    const input = await renderSearch();
    fireEvent.change(input, { target: { value: 'none' } });
    expect(selectedPaths()).toEqual([]);
    fireEvent.keyDown(input, { key: 'Enter' });
    await screen.findByText('stateDisplay.emptyTitle');
    expect(invoke).not.toHaveBeenCalledWith('open_path', expect.anything());
  });

  it('leaves a blank search unselected until ArrowDown', async () => {
    const input = await renderSearch('');
    expect(selectedPaths()).toEqual([]);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(selectedPaths()).toEqual(['/unfiltered']);
    expect(input).not.toHaveFocus();
  });
});
