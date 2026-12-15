import React from 'react';
import { Alert } from 'react-native';
import { render, screen, fireEvent, act } from '@testing-library/react-native';
import InventoryListScreen from './InventoryListScreen';
import type { EquipmentItem, ItemCheck } from '../../lib/types';

jest.setTimeout(15000);

// Inventory check mode on the list: tick buttons, progress, "left to check",
// and who may start a new check.

const item = (id: string, name: string) =>
  ({ id, org_id: 'org', team_id: null, name, quantity: 3, reserve_min: 0, location: 'Truck 1', status: 'Available' }) as EquipmentItem;
const mockItems = [item('a', 'Tarps'), item('b', 'C-Stand'), item('c', 'Apple box')];
const items = mockItems;

const mockSetChecked = jest.fn((..._a: unknown[]) => Promise.resolve());
const mockStartNewCheck = jest.fn((..._a: unknown[]) => Promise.resolve());
let mockChecks = new Map<string, ItemCheck>();
let mockRole = 'owner';
const mockMeta: Record<string, string> = {};

jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('../../components/TeamSwitcher', () => () => null);
jest.mock('../../components/OrgOverview', () => () => null);
jest.mock('../../hooks/useInventory', () => ({
  useInventory: () => ({
    filteredEquipment: mockItems,
    equipment: mockItems,
    loading: false,
    error: null,
    searchQuery: '',
    setSearchQuery: jest.fn(),
    refresh: jest.fn(),
  }),
}));
jest.mock('../../hooks/useItemChecks', () => ({
  countChecked: (list: { id: string }[], checks: Map<string, unknown>) => list.filter((i) => checks.has(i.id)).length,
  useItemChecks: () => ({ checks: mockChecks, setChecked: mockSetChecked, startNewCheck: mockStartNewCheck }),
}));
jest.mock('../../hooks/usePDFImport', () => ({ usePDFImport: () => ({ status: 'idle', pickAndParse: jest.fn() }) }));
jest.mock('../../context/TeamContext', () => ({
  useTeamContext: () => ({ activeTeam: null, activeTeamId: null, canSwitch: false, loadingTeams: false }),
}));
jest.mock('../../context/AuthContext', () => ({
  useAuthContext: () => ({ profile: { org_id: 'org', role: mockRole } }),
}));
jest.mock('../../context/OrgContext', () => ({ useOrgContext: () => ({ features: { teamsEnabled: false } }) }));
jest.mock('../../context/SyncContext', () => ({ useSyncContext: () => ({ isOnline: true }) }));
jest.mock('../../lib/db', () => ({
  getSyncMeta: (k: string) => mockMeta[k] ?? null,
  setSyncMeta: (k: string, v: string) => {
    mockMeta[k] = v;
  },
}));

const mark = (item_id: string): ItemCheck => ({ item_id, org_id: 'org', checked_by: 'u', checked_at: 't' });
const navigation = { navigate: jest.fn(), setOptions: jest.fn() };
const renderScreen = () =>
  render(<InventoryListScreen navigation={navigation as never} route={{ key: 'k', name: 'InventoryList' } as never} />);

let alertSpy: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  mockChecks = new Map();
  mockRole = 'owner';
  for (const k of Object.keys(mockMeta)) delete mockMeta[k];
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => alertSpy.mockRestore());

it('shows no tick buttons until check mode is on, and remembers the mode', async () => {
  mockChecks = new Map([['a', mark('a')]]);
  await renderScreen();
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.queryByText('1 of 3 checked')).toBeNull();

  await act(async () => {
    fireEvent.press(screen.getByLabelText('Inventory check. Turn on'));
  });

  // Ticked items drop off the list by default; the count still includes them.
  expect(screen.getByText('1 of 3 checked')).toBeTruthy();
  expect(screen.getAllByRole('checkbox')).toHaveLength(2);
  expect(screen.queryByLabelText('Tarps, checked')).toBeNull();
  expect(mockMeta.check_mode).toBe('1');
});

it('ticks and unticks an item', async () => {
  mockMeta.check_mode = '1';
  mockChecks = new Map([['a', mark('a')]]);
  await renderScreen();

  await act(async () => {
    fireEvent.press(screen.getByLabelText('C-Stand, not checked'));
  });
  expect(mockSetChecked).toHaveBeenLastCalledWith(items[1], true);

  // Turn "Left to check" off to see, and undo, what is already ticked.
  await act(async () => {
    fireEvent.press(screen.getByText('Left to check'));
  });

  await act(async () => {
    fireEvent.press(screen.getByLabelText('Tarps, checked'));
  });
  expect(mockSetChecked).toHaveBeenLastCalledWith(items[0], false);
});

it('turning "Left to check" off shows the ticked items again', async () => {
  mockMeta.check_mode = '1';
  mockChecks = new Map([['a', mark('a')]]);
  await renderScreen();
  expect(screen.getAllByRole('checkbox')).toHaveLength(2);

  await act(async () => {
    fireEvent.press(screen.getByText('Left to check'));
  });

  expect(screen.getByLabelText('Tarps, checked')).toBeTruthy();
  expect(screen.getAllByRole('checkbox')).toHaveLength(3);
  expect(screen.getByText('1 of 3 checked')).toBeTruthy();
});

it('an owner starts a new check after confirming', async () => {
  mockMeta.check_mode = '1';
  mockChecks = new Map([['a', mark('a')], ['b', mark('b')]]);
  await renderScreen();

  await act(async () => {
    fireEvent.press(screen.getByText('Start new check'));
  });
  expect(mockStartNewCheck).not.toHaveBeenCalled();
  const [title, message, buttons] = alertSpy.mock.calls[0];
  expect(title).toBe('Start a new check?');
  expect(message).toContain('2 check marks');

  await act(async () => {
    await buttons.find((b: { text: string }) => b.text === 'Clear marks').onPress();
  });
  expect(mockStartNewCheck).toHaveBeenCalledWith(items);
});

it('crew can tick but cannot start a new check', async () => {
  mockRole = 'crew';
  mockMeta.check_mode = '1';
  mockChecks = new Map([['a', mark('a')]]);
  await renderScreen();

  expect(screen.getAllByRole('checkbox')).toHaveLength(2);
  expect(screen.queryByText('Start new check')).toBeNull();
});
