// ─── Roles ────────────────────────────────────────────────────────────────────
// Single source of truth shared with the web app — see <repo>/shared/roles.ts.
// Re-exported here so existing imports from './types' keep working.

import type { Role } from '../../../shared/roles';

export {
  canManageInventory,
  canSwitchTeams,
  isOrgAdmin,
  canReviewRequests,
  canManageTeams,
  canEditLocations,
  canDeleteLocations,
  ASSIGNABLE_ROLES,
} from '../../../shared/roles';
export type { Role } from '../../../shared/roles';

// ─── Equipment status constants ───────────────────────────────────────────────

// Core statuses that always appear in pickers regardless of data
export const CORE_STATUSES = ['Available', 'Out', 'Damaged'] as const;

// ─── Core domain types ────────────────────────────────────────────────────────

export interface EquipmentItem {
  id: string;
  org_id: string;
  team_id: string | null; // null = flat org pool (teams disabled)
  item_id: string | null;
  name: string;
  category: string | null;
  source: string | null;
  quantity: number;
  reserve_min: number;
  location: string;
  status: string;            // 'Available' | 'Out' | 'Damaged' | etc.
  start_date: string | null;
  end_date: string | null;
  updated_by: string;
  updated_at: string;
  created_at: string;
}

/** An inventory check mark: someone ticked this item as reviewed. */
export interface ItemCheck {
  item_id: string;
  org_id: string;
  checked_by: string | null;
  checked_at: string | null;
}

export interface Location {
  id: string;
  org_id: string;
  name: string;
  is_active: boolean;
}

export interface Team {
  id: string;
  org_id: string;
  name: string;
  max_seats: number | null;
}

export interface OrgMember {
  org_id: string;
  user_id: string;
  team_id: string;
  role: Role;
  status: string;
}

// ─── Auth / session ───────────────────────────────────────────────────────────

export interface UserProfile {
  id: string;
  email: string;
  full_name: string | null;
  org_id: string;
  team_id: string | null;
  role: Role;
}

// ─── Navigation param lists ───────────────────────────────────────────────────

export type RootStackParamList = {
  Auth: undefined;
  App: undefined;
};

export type AuthStackParamList = {
  SignIn: { email?: string; notice?: string } | undefined;
  SignUp: undefined;
  ForgotPassword: undefined;
};

export type AppTabParamList = {
  Inventory: undefined;
  Move: undefined;
  Requests: undefined;
  Settings: undefined;
};

export type SettingsStackParamList = {
  SettingsHome: undefined;
  ProfileHome: undefined;
  ManageMembers: undefined;
  ManageLocations: undefined;
};

// ─── PDF import ───────────────────────────────────────────────────────────────

export interface ParsedPDFItem {
  id: string;           // client-generated UUID for list keying, not persisted
  name: string;
  category: string;
  quantity: number;
  source: string;
  location: string;
  start_date: string | null;
  end_date: string | null;
}

/** Saved supplier layout used to read a PDF (WP26 Phase 3); null = general reader. */
export interface PdfLayoutUse {
  id: string;
  name: string;
  drift: boolean;
}

/** A picked PDF that can be read again (WP26 Phase 3b "teach it"). */
export interface PdfFileRef {
  uri: string;
  name: string;
  size: number | null;
}

export type InventoryStackParamList = {
  InventoryList: undefined;
  ItemDetail: { item: EquipmentItem };
  ItemForm: { mode: 'add' } | { mode: 'edit'; item: EquipmentItem };
  AuditLog: { item: EquipmentItem };
  PDFReview: {
    parsedItems: ParsedPDFItem[];
    layout?: PdfLayoutUse | null;
    /** First pages' text items and the file, for "teach it" (WP26 Phase 3b). */
    pages?: { str: string; transform: number[]; width: number }[][] | null;
    file?: PdfFileRef | null;
  };
  TeachLayout: {
    pages: { str: string; transform: number[]; width: number }[][];
    file: PdfFileRef;
    existing: PdfLayoutUse | null;
  };
};
