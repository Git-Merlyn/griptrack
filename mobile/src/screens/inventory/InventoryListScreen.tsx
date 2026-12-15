import React, { useLayoutEffect, useState, useMemo, useCallback } from 'react';
import {
  View,
  Text,
  FlatList,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  RefreshControl,
  Alert,
  Platform,
} from 'react-native';
import type { AlertButton } from 'react-native';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import { Ionicons } from '@expo/vector-icons';

import { InventoryStackParamList, EquipmentItem, canManageInventory } from '../../lib/types';
import { useInventory } from '../../hooks/useInventory';
import { useItemChecks, countChecked } from '../../hooks/useItemChecks';
import { getSyncMeta, setSyncMeta } from '../../lib/db';
import { useTeamContext } from '../../context/TeamContext';
import { useAuthContext } from '../../context/AuthContext';
import TeamSwitcher from '../../components/TeamSwitcher';
import OrgOverview from '../../components/OrgOverview';
import { useOrgContext } from '../../context/OrgContext';
import { useSyncContext } from '../../context/SyncContext';
import { usePDFImport } from '../../hooks/usePDFImport';
import { statusColor, getQty, qtyColor } from '../../lib/helpers';
import IconButton from '../../components/IconButton';
import { GapSm } from '../../components/ListSeparators';

// Remembered on the device so a check survives closing the app mid-wrap.
const CHECK_MODE_KEY = 'check_mode';

function readCheckMode(): boolean {
  try {
    return getSyncMeta(CHECK_MODE_KEY) === '1';
  } catch {
    return false;
  }
}

type Props = NativeStackScreenProps<InventoryStackParamList, 'InventoryList'>;

export default function InventoryListScreen({ navigation }: Props) {
  const { filteredEquipment, equipment, loading, error, searchQuery, setSearchQuery, refresh } =
    useInventory();
  const { activeTeam, activeTeamId, canSwitch, loadingTeams } = useTeamContext();
  const { profile } = useAuthContext();
  const { features } = useOrgContext();

  const { isOnline } = useSyncContext();
  const { status: importStatus, pickAndParse } = usePDFImport();

  const teamsActive = canSwitch && features.teamsEnabled;
  const canManage = profile?.role != null && canManageInventory(profile.role);

  const [switcherVisible, setSwitcherVisible] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [showBelowReserve, setShowBelowReserve] = useState(false);

  // Inventory check: tick items as reviewed (a wrap-out count). The marks are
  // shared with the team; the mode and the "left to check" filter are local.
  const { checks, setChecked, startNewCheck } = useItemChecks();
  const [checkMode, setCheckMode] = useState(readCheckMode);
  // On by default: testers want a ticked item to drop off the list while checking.
  const [showUnchecked, setShowUnchecked] = useState(true);
  const [resetting, setResetting] = useState(false);
  const checkedCount = useMemo(() => countChecked(equipment, checks), [equipment, checks]);

  const toggleCheckMode = useCallback(() => {
    setCheckMode((on) => {
      try {
        setSyncMeta(CHECK_MODE_KEY, on ? '0' : '1');
      } catch {
        // Not remembered across restarts; the mode still works now.
      }
      return !on;
    });
    setShowUnchecked(true);
  }, []);

  const handleToggleChecked = useCallback(
    (item: EquipmentItem) => {
      setChecked(item, !checks.has(item.id)).catch((e: any) =>
        Alert.alert('Not saved', e?.message ?? 'Could not save the check mark.')
      );
    },
    [checks, setChecked]
  );

  const confirmNewCheck = useCallback(() => {
    Alert.alert(
      'Start a new check?',
      `This clears ${checkedCount} check mark${checkedCount !== 1 ? 's' : ''} for everyone on the team. Quantities and items are not changed.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear marks',
          style: 'destructive',
          onPress: async () => {
            setResetting(true);
            try {
              await startNewCheck(equipment);
              setShowUnchecked(true);
            } catch (e: any) {
              Alert.alert('Not cleared', e?.message ?? 'Could not start a new check.');
            } finally {
              setResetting(false);
            }
          },
        },
      ],
      { cancelable: true }
    );
  }, [checkedCount, equipment, startNewCheck]);

  const displayItems = useMemo(() => {
    let items = filteredEquipment;
    if (showBelowReserve) {
      items = items.filter((item) => {
        const qty = getQty(item);
        const reserve = Number(item.reserve_min) || 0;
        return reserve > 0 && qty < reserve;
      });
    }
    if (checkMode && showUnchecked) items = items.filter((item) => !checks.has(item.id));
    return items;
  }, [filteredEquipment, showBelowReserve, checkMode, showUnchecked, checks]);

  const belowReserveCount = useMemo(
    () =>
      equipment.filter((i) => {
        const qty = getQty(i);
        const r = Number(i.reserve_min) || 0;
        return r > 0 && qty < r;
      }).length,
    [equipment]
  );

  const showOrgOverview = teamsActive && !activeTeamId && !loadingTeams;

  // Declared before the useLayoutEffect below that lists it as a dependency —
  // referencing it earlier is a TDZ violation that only works on engines that
  // don't enforce TDZ.
  const handleImportPDF = useCallback(async () => {
    if (!isOnline) {
      Alert.alert('Offline', 'PDF import requires a connection. Please reconnect and try again.');
      return;
    }
    try {
      const result = await pickAndParse();
      if (!result) return; // user cancelled
      if (result.items.length === 0) {
        Alert.alert(
          'No Items Found',
          result.pages && result.file
            ? "The PDF did not contain any recognizable line items. Show GripTrack this supplier's layout once and it will read their PDFs from then on."
            : 'The PDF did not contain any recognizable line items.',
          result.pages && result.file
            ? [
                { text: 'Not now', style: 'cancel' },
                {
                  text: 'Teach layout',
                  onPress: () =>
                    navigation.navigate('TeachLayout', {
                      pages: result.pages!,
                      file: result.file!,
                      existing: result.layout,
                    }),
                },
              ]
            : undefined
        );
        return;
      }
      navigation.navigate('PDFReview', {
        parsedItems: result.items,
        layout: result.layout,
        pages: result.pages,
        file: result.file,
      });
    } catch (e: any) {
      Alert.alert('Parse Error', e.message ?? 'Failed to parse PDF');
    }
  }, [isOnline, pickAndParse, navigation]);

  // Android's Alert shows at most 3 buttons, styles the LAST one as the
  // primary action, and ignores back / outside taps unless cancelable is set.
  // So Android gets two buttons ("Add item" primary) and dismisses with back
  // or a tap outside; iOS keeps an explicit Cancel.
  const openAddMenu = useCallback(() => {
    const addItem: AlertButton = {
      text: 'Add item',
      onPress: () => navigation.navigate('ItemForm', { mode: 'add' }),
    };
    const importFile: AlertButton = { text: 'Import PDF / CSV', onPress: handleImportPDF };
    const buttons: AlertButton[] =
      Platform.OS === 'android'
        ? [importFile, addItem]
        : [addItem, importFile, { text: 'Cancel', style: 'cancel' }];
    Alert.alert(
      'Add equipment',
      'Add one item by hand, or import a rental PDF or CSV.',
      buttons,
      { cancelable: true }
    );
  }, [navigation, handleImportPDF]);

  useLayoutEffect(() => {
    navigation.setOptions({
      headerRight: () => (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16, marginRight: 0 }}>
          {canManage && (
            <IconButton
              icon="add"
              label="Add equipment"
              size={28}
              color="#4debf9"
              hitSlop={10}
              onPress={openAddMenu}
            />
          )}
          {teamsActive && activeTeam && (
            <TouchableOpacity
              onPress={() => setSwitcherVisible(true)}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={`Team: ${activeTeam.name}. Switch team`}
            >
              <Ionicons name="people-outline" size={16} color="#4debf9" />
              <Text className="text-accent text-sm font-medium" numberOfLines={1}>
                {activeTeam.name}
              </Text>
              <Ionicons name="chevron-down" size={14} color="#4debf9" />
            </TouchableOpacity>
          )}
        </View>
      ),
    });
  }, [navigation, activeTeam, teamsActive, canManage, openAddMenu]);

  async function handleRefresh() {
    setRefreshing(true);
    await refresh();
    setRefreshing(false);
  }

  if (showOrgOverview) {
    return (
      <View className="flex-1 bg-background">
        <OrgOverview />
        {teamsActive && (
          <TeamSwitcher visible={switcherVisible} onClose={() => setSwitcherVisible(false)} />
        )}
      </View>
    );
  }

  // Crew/dept-heads are locked to their assigned team; without one there is
  // nothing to sync or show. Only relevant when teams are enabled — a teams-off
  // org has one flat pool and needs no team assignment.
  if (features.teamsEnabled && !canSwitch && !activeTeamId && !loadingTeams) {
    return (
      <View className="flex-1 bg-background items-center justify-center px-8">
        <Ionicons name="people-outline" size={44} color="#374151" />
        <Text className="text-slate-100 font-semibold text-base mt-4">
          No team assigned yet
        </Text>
        <Text className="text-text text-sm text-center mt-2">
          Ask your coordinator to assign you to a team, then pull down to
          refresh or reopen the app.
        </Text>
      </View>
    );
  }

  return (
    <View className="flex-1 bg-background">
      {/* Search bar */}
      <View className="px-4 pt-3 pb-2">
        <View className="flex-row items-center bg-surface border border-white/10 rounded-xl px-3 gap-2">
          <Ionicons name="search" size={16} color="#6b7280" />
          <TextInput
 className="flex-1 py-2.5 text-slate-100"
            style={{ fontSize: 14 }}
            placeholder="Search name, category, location…"
            placeholderTextColor="#4b5563"
            value={searchQuery}
            onChangeText={setSearchQuery}
            autoCorrect={false}
            autoCapitalize="none"
          />
          {/* clearButtonMode is iOS-only; this clear button works on both platforms. */}
          {searchQuery.length > 0 && (
            <IconButton
              icon="close-circle"
              label="Clear search"
              size={16}
              onPress={() => setSearchQuery('')}
            />
          )}
        </View>
      </View>

      {/* Filter bar */}
      <View className="px-4 pb-2 flex-row items-center gap-2">
        <TouchableOpacity
          onPress={() => setShowBelowReserve((v) => !v)}
          className={`flex-row items-center gap-1.5 px-3 py-1.5 rounded-full border ${
            showBelowReserve
              ? 'bg-warning/15 border-warning/40'
              : 'bg-surface border-white/10'
          }`}
          activeOpacity={0.8}
        >
          <Ionicons
            name="alert-circle-outline"
            size={14}
            color={showBelowReserve ? '#ffd600' : '#6b7280'}
          />
          <Text className={`text-xs font-medium ${showBelowReserve ? 'text-warning' : 'text-text'}`}>
            Below reserve
          </Text>
          {belowReserveCount > 0 && (
            <View className="bg-warning/25 rounded-full px-1.5 py-0.5">
              <Text className="text-warning text-xs font-bold">{belowReserveCount}</Text>
            </View>
          )}
        </TouchableOpacity>

        <TouchableOpacity
          onPress={toggleCheckMode}
          className={`flex-row items-center gap-1.5 px-3 py-1.5 rounded-full border ${
            checkMode ? 'bg-success/15 border-success/40' : 'bg-surface border-white/10'
          }`}
          activeOpacity={0.8}
          accessibilityRole="button"
          accessibilityState={{ selected: checkMode }}
          accessibilityLabel={checkMode ? 'Inventory check, on. Turn off' : 'Inventory check. Turn on'}
        >
          <Ionicons
            name="checkmark-circle-outline"
            size={14}
            color={checkMode ? '#2ecc71' : '#6b7280'}
          />
          <Text className={`text-xs font-medium ${checkMode ? 'text-success' : 'text-text'}`}>
            Check
          </Text>
          {!checkMode && checkedCount > 0 && (
            <View className="bg-success/25 rounded-full px-1.5 py-0.5">
              <Text className="text-success text-xs font-bold">{checkedCount}</Text>
            </View>
          )}
        </TouchableOpacity>

        {!loading && (
          <Text className="text-text text-xs ml-auto">
            {displayItems.length} item{displayItems.length !== 1 ? 's' : ''}
          </Text>
        )}
      </View>

      {/* Inventory check: progress, "left to check" filter, start over */}
      {checkMode && (
        <View className="mx-4 mb-2 bg-surface border border-white/10 rounded-xl px-4 py-3">
          <View className="flex-row items-center justify-between">
            <Text className="text-slate-100 text-sm font-semibold">
              {checkedCount} of {equipment.length} checked
            </Text>
            {canManage && checkedCount > 0 && (
              <TouchableOpacity
                onPress={confirmNewCheck}
                disabled={resetting}
                hitSlop={8}
                accessibilityRole="button"
              >
                <Text className="text-accent text-xs font-medium">
                  {resetting ? 'Clearing…' : 'Start new check'}
                </Text>
              </TouchableOpacity>
            )}
          </View>
          <View className="h-1.5 bg-white/10 rounded-full mt-2 overflow-hidden">
            <View
              className="h-1.5 bg-success rounded-full"
              style={{ width: `${equipment.length ? (checkedCount / equipment.length) * 100 : 0}%` }}
            />
          </View>
          <View className="flex-row items-center justify-between mt-2.5">
            <Text className="text-text text-xs flex-1 mr-3">
              Tap the circle on an item once you have reviewed it.{showUnchecked ? ' It drops off this list.' : ''}
            </Text>
            <TouchableOpacity
              onPress={() => setShowUnchecked((v) => !v)}
              className={`px-3 py-1.5 rounded-full border ${
                showUnchecked ? 'bg-accent/15 border-accent/40' : 'bg-background border-white/10'
              }`}
              activeOpacity={0.8}
              accessibilityRole="button"
              accessibilityState={{ selected: showUnchecked }}
            >
              <Text className={`text-xs font-medium ${showUnchecked ? 'text-accent' : 'text-text'}`}>
                Left to check
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      {/* Error */}
      {error && (
        <View className="mx-4 mb-2 bg-danger/10 border border-danger/30 rounded-lg px-4 py-3">
          <Text className="text-danger text-sm">{error}</Text>
        </View>
      )}

      {loading && !refreshing ? (
        <View className="flex-1 items-center justify-center">
          <ActivityIndicator color="#4debf9" size="large" />
        </View>
      ) : (
        <FlatList
          data={displayItems}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 24 }}
          ItemSeparatorComponent={GapSm}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor="#4debf9" />
          }
          ListEmptyComponent={
            <View className="items-center justify-center pt-20">
              <Ionicons name="cube-outline" size={40} color="#374151" />
              <Text className="text-text mt-3 text-sm">
                {checkMode && showUnchecked && equipment.length > 0 && checkedCount === equipment.length
                  ? 'Everything is checked'
                  : showBelowReserve
                  ? 'No items below reserve'
                  : searchQuery
                  ? 'No items match your search'
                  : 'No equipment in this team'}
              </Text>
            </View>
          }
          renderItem={({ item }) => (
            <EquipmentCard
              item={item}
              onPress={() => navigation.navigate('ItemDetail', { item })}
              checked={checkMode ? checks.has(item.id) : undefined}
              onToggleChecked={handleToggleChecked}
            />
          )}
        />
      )}

      {/* Parsing overlay */}
      {importStatus === 'parsing' && (
        <View className="absolute inset-0 bg-black/60 items-center justify-center">
          <View className="bg-surface rounded-2xl px-8 py-6 items-center gap-3">
            <ActivityIndicator color="#4debf9" size="large" />
            <Text className="text-slate-300 text-sm">Parsing PDF…</Text>
          </View>
        </View>
      )}

      {teamsActive && (
        <TeamSwitcher visible={switcherVisible} onClose={() => setSwitcherVisible(false)} />
      )}
    </View>
  );
}

// ─── Equipment card ───────────────────────────────────────────────────────────

// `checked` undefined = not in an inventory check: no tick button.
function EquipmentCard({
  item,
  onPress,
  checked,
  onToggleChecked,
}: {
  item: EquipmentItem;
  onPress: () => void;
  checked?: boolean;
  onToggleChecked?: (item: EquipmentItem) => void;
}) {
  const card = <EquipmentCardBody item={item} onPress={onPress} checked={checked === true} />;
  if (checked === undefined) return card;
  return (
    <View className="flex-row items-stretch gap-2">
      <TouchableOpacity
        onPress={() => onToggleChecked?.(item)}
        activeOpacity={0.7}
        className={`w-12 items-center justify-center rounded-xl border ${
          checked ? 'bg-success/15 border-success/40' : 'bg-surface border-white/10'
        }`}
        accessibilityRole="checkbox"
        accessibilityState={{ checked }}
        accessibilityLabel={`${item.name}, ${checked ? 'checked' : 'not checked'}`}
      >
        <Ionicons
          name={checked ? 'checkmark-circle' : 'ellipse-outline'}
          size={26}
          color={checked ? '#2ecc71' : '#6b7280'}
        />
      </TouchableOpacity>
      <View className="flex-1">{card}</View>
    </View>
  );
}

function EquipmentCardBody({
  item,
  onPress,
  checked,
}: {
  item: EquipmentItem;
  onPress: () => void;
  checked: boolean;
}) {
  const qty = getQty(item);
  const qtyCol = qtyColor(item);
  const statusCol = statusColor(item.status);

  return (
    <TouchableOpacity
      onPress={onPress}
      activeOpacity={0.75}
      className={`bg-surface border rounded-xl p-4 ${checked ? 'border-success/40' : 'border-white/10'}`}
    >
      <View className="flex-row items-start justify-between gap-2">
        <Text className="text-accent font-semibold text-base flex-1" numberOfLines={2}>
          {item.name}
        </Text>
        <View className="flex-row items-center gap-1.5 mt-0.5">
          <View style={{ backgroundColor: statusCol }} className="w-2 h-2 rounded-full" />
          <Text style={{ color: statusCol }} className="text-xs font-medium">
            {item.status ?? '—'}
          </Text>
        </View>
      </View>

      <View className="flex-row flex-wrap gap-x-4 gap-y-1 mt-2.5">
        <MetaField label="Category" value={item.category} />
        <MetaField label="Location" value={item.location} />
        <MetaField label="Source" value={item.source} />
        <View className="flex-row items-center gap-1">
          <Text className="text-text text-xs">Qty:</Text>
          <Text style={{ color: qtyCol }} className="text-xs font-semibold">{qty}</Text>
          {item.reserve_min > 0 && (
            <Text className="text-text text-xs">/ {item.reserve_min} min</Text>
          )}
        </View>
      </View>
    </TouchableOpacity>
  );
}

function MetaField({ label, value }: { label: string; value: string | null | undefined }) {
  if (!value) return null;
  return (
    <View className="flex-row items-center gap-1">
      <Text className="text-text text-xs">{label}:</Text>
      <Text className="text-slate-300 text-xs">{value}</Text>
    </View>
  );
}
