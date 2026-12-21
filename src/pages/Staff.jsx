// src/pages/Staff.jsx
// Admin/owner view for managing org members — roles and team assignments.

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import { invokeFn } from "@/lib/invokeFn";
import useUser from "@/context/useUser";
import useTeam from "@/context/useTeam";
import PaywallGate from "@/components/PaywallGate";
import { planLimitMessage } from "@/lib/plan";
import UpgradePlanLink from "@/components/UpgradePlanLink";
import { ASSIGNABLE_ROLES as SHARED_ASSIGNABLE_ROLES } from "@shared/roles";
import { revokeInvite, resendInviteBody } from "@/lib/orgInvites";
import useConfirm from "@/hooks/useConfirm";
import { track } from "@/lib/activity";

// Role options available when inviting or changing an existing member.
// The list itself is shared with mobile (owner is never assignable);
// only the display labels live here.
const ASSIGNABLE_ROLES = SHARED_ASSIGNABLE_ROLES.map((value) => ({
  value,
  label: roleLabel(value),
}));

function roleBadgeClass(role) {
  switch (role) {
    case "owner":           return "bg-accent/20 text-accent light:bg-cyan-100 light:text-cyan-800";
    case "admin":           return "bg-blue-500/20 text-blue-300 light:bg-blue-100 light:text-blue-800";
    case "department_head": return "bg-purple-500/20 text-purple-300 light:bg-purple-100 light:text-purple-800";
    case "crew":            return "bg-gray-600 text-gray-300 light:bg-slate-200 light:text-slate-700";
    default:                return "bg-gray-700 text-gray-400";
  }
}

function roleLabel(role) {
  switch (role) {
    case "owner":           return "Owner";
    case "admin":           return "Admin";
    case "department_head": return "Dept Head";
    case "crew":            return "Crew";
    default:                return role;
  }
}

// ── Member row ────────────────────────────────────────────────────────────────
function MemberRow({ member, teams, onChangeRole, onChangeTeam, onRemove, isSelf, canManage = false }) {
  const [rolebusy, setRoleBusy] = useState(false);
  const [teamBusy, setTeamBusy] = useState(false);
  const isOwner = member.role === "owner";

  const handleRoleChange = async (e) => {
    const newRole = e.target.value;
    if (newRole === member.role) return;
    setRoleBusy(true);
    try { await onChangeRole(member.user_id, newRole); }
    finally { setRoleBusy(false); }
  };

  const handleTeamChange = async (e) => {
    const newTeamId = e.target.value || null;
    if (newTeamId === (member.team_id ?? "")) return;
    setTeamBusy(true);
    try { await onChangeTeam(member.user_id, newTeamId); }
    finally { setTeamBusy(false); }
  };

  return (
    <div className="flex flex-col gap-2 px-4 py-3 rounded-xl border border-gray-700 bg-surface">
      {/* Identity */}
      <div className="flex items-center gap-2 flex-wrap min-w-0">
        <span className="font-medium text-text truncate">
          {member.profile?.full_name || "Unnamed user"}
        </span>
        {isSelf && (
          <span className="text-xs px-1.5 py-0.5 rounded-full bg-gray-700 text-gray-400">
            You
          </span>
        )}
        <span className={`text-xs px-1.5 py-0.5 rounded-full font-semibold ${roleBadgeClass(member.role)}`}>
          {roleLabel(member.role)}
        </span>
        <div className="w-full text-xs text-gray-400 truncate">
          {member.profile?.email || member.user_id}
        </div>
      </div>

      {/* Controls: team + role + remove — flex-wrap so they never overflow */}
      {canManage && !isOwner && !isSelf && (
        <div className="flex items-center gap-2 flex-wrap">
          <select
            value={member.team_id ?? ""}
            onChange={handleTeamChange}
            disabled={teamBusy}
            className="px-2 py-1.5 rounded bg-white text-black text-sm flex-1 min-w-[110px] max-w-[200px]"
          >
            <option value="">No team</option>
            {teams
              .filter((t) => t.status !== "archived")
              .map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
          </select>

          <select
            value={member.role}
            onChange={handleRoleChange}
            disabled={rolebusy}
            className="px-2 py-1.5 rounded bg-white text-black text-sm"
          >
            {ASSIGNABLE_ROLES.map((r) => (
              <option key={r.value} value={r.value}>{r.label}</option>
            ))}
          </select>

          <button
            type="button"
            className="btn-secondary-sm text-danger border-danger/30 hover:bg-danger/10"
            onClick={() => onRemove(member.user_id, member.profile?.full_name)}
          >
            Remove
          </button>
        </div>
      )}
    </div>
  );
}

// ── Staff Page ────────────────────────────────────────────────────────────────
export default function Staff() {
  const { orgId, authUser, isCoordinator, ghostReadOnly, role } = useUser();
  const { teams, loadingTeams, activeTeamId } = useTeam();
  const [confirm, confirmDialog] = useConfirm();

  const [members, setMembers]           = useState([]);
  const [invites, setInvites]           = useState([]);
  const [loadingMembers, setLoadingMembers] = useState(true);

  const [email, setEmail]               = useState("");
  const [inviteRole, setInviteRole]     = useState("crew");
  const [inviteTeamId, setInviteTeamId] = useState("");
  // Default the invite team picker to the inviter's active team once teams
  // load. Only fires while the picker is untouched, so a deliberate "No team"
  // (or any manual pick) is never overridden.
  const [inviteTeamTouched, setInviteTeamTouched] = useState(false);
  useEffect(() => {
    if (!inviteTeamTouched && activeTeamId) setInviteTeamId(activeTeamId);
  }, [activeTeamId, inviteTeamTouched]);
  const [inviting, setInviting]         = useState(false);
  const [inviteBusyId, setInviteBusyId] = useState(null);

  const [error, setError]               = useState("");
  const [success, setSuccess]           = useState("");

  // Invite + member controls: owner/admin (shared/roles isOrgAdmin via
  // isCoordinator), never a read-only ghost.
  const isAdmin = isCoordinator && !ghostReadOnly;

  const loadData = useCallback(async () => {
    if (!orgId) return;
    setLoadingMembers(true);
    setError("");

    // Load members with team_id
    const { data: m, error: membersErr } = await supabase
      .from("organization_members")
      .select("org_id, user_id, role, status, created_at, team_id")
      .eq("org_id", orgId)
      .order("created_at", { ascending: true });

    if (membersErr) {
      setError(membersErr.message || "Failed to load members");
      setLoadingMembers(false);
      return;
    }

    // Fetch profiles for all member user IDs
    const userIds = (m ?? []).map((r) => r.user_id).filter(Boolean);
    let profileMap = new Map();
    if (userIds.length > 0) {
      const { data: profiles } = await supabase
        .from("profiles")
        .select("id, email, full_name")
        .in("id", userIds);
      profileMap = new Map((profiles ?? []).map((p) => [p.id, p]));
    }

    setMembers(
      (m ?? []).map((row) => ({ ...row, profile: profileMap.get(row.user_id) ?? null }))
    );

    // Pending invites
    const { data: i, error: invitesErr } = await supabase
      .from("org_invites")
      .select("*")
      .eq("org_id", orgId)
      .eq("status", "pending")
      .order("created_at", { ascending: false });

    if (!invitesErr) setInvites(i ?? []);

    setLoadingMembers(false);
  }, [orgId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const sendInvite = async (e) => {
    e.preventDefault();
    setError("");
    setSuccess("");

    const sentTo = email.trim();
    if (!sentTo) { setError("Email is required"); return; }
    const normalizedEmail = sentTo.toLowerCase();
    if (members.some((m) => m.profile?.email?.toLowerCase() === normalizedEmail)) {
      setError("That person is already a member. Change their role from the list below.");
      return;
    }

    setInviting(true);
    try {
      // invokeFn surfaces the function's own message ("Admins only",
      // "Invite limit reached (20 per hour)", "Team not found ...").
      await invokeFn("invite-staff", {
        body: { email: sentTo, orgId, role: inviteRole, teamId: inviteTeamId || null },
      });
    } catch (inviteErr) {
      setError(planLimitMessage(inviteErr, role) ?? (inviteErr.message || "Invite failed"));
      return;
    } finally {
      setInviting(false);
    }

    // Same message whether or not the address already has an account: the
    // server deliberately does not reveal which (C1). Existing users are
    // attached by accept_org_invite_for_user() on their next sign-in.
    track("action", "staff_invite");
    setSuccess(
      `Invite sent to ${sentTo}. If they already have a GripTrack account, they'll join the next time they sign in.`,
    );

    setEmail("");
    await loadData();
  };

  const handleChangeRole = async (userId, newRole) => {
    setError("");
    setSuccess("");
    const { data: updated, error: err } = await supabase
      .from("organization_members")
      .update({ role: newRole })
      .eq("org_id", orgId)
      .eq("user_id", userId)
      .select("user_id");

    if (err) { setError(err.message || "Failed to update role"); return; }
    // RLS-refused UPDATE: 2xx with zero rows (not an admin, or the owner's row).
    if (!updated?.length) { setError("You don't have permission to change this member's role."); return; }
    setSuccess("Role updated.");
    await loadData();
  };

  const handleChangeTeam = async (userId, newTeamId) => {
    setError("");
    setSuccess("");
    const { data: updated, error: err } = await supabase
      .from("organization_members")
      .update({ team_id: newTeamId })
      .eq("org_id", orgId)
      .eq("user_id", userId)
      .select("user_id");

    if (err) { setError(err.message || "Failed to update team"); return; }
    if (!updated?.length) { setError("You don't have permission to change this member's team."); return; }
    setSuccess("Team updated.");
    await loadData();
  };

  const handleRemove = async (userId, name) => {
    if (userId === authUser?.id) {
      setError("You cannot remove your own account.");
      return;
    }
    if (!(await confirm({
      title: "Remove member?",
      message: `Remove ${name || "this member"} from the organization? They lose access straight away.`,
      confirmLabel: "Remove",
      danger: true,
    }))) return;

    setError("");
    setSuccess("");
    const { data: deleted, error: err } = await supabase
      .from("organization_members")
      .delete()
      .eq("org_id", orgId)
      .eq("user_id", userId)
      .select("user_id");

    if (err || !deleted?.length) {
      setError(err?.message || "Failed to remove member.");
      return;
    }
    setSuccess("Member removed.");
    await loadData();
  };

  const handleRevokeInvite = async (inv) => {
    if (!(await confirm({
      title: "Revoke invite?",
      message: `Revoke the invite for ${inv.email}? The link in their email stops working.`,
      confirmLabel: "Revoke",
      danger: true,
    }))) return;
    setError("");
    setSuccess("");
    setInviteBusyId(inv.id);
    try {
      await revokeInvite(supabase, inv.id);
      setSuccess("Invite revoked.");
    } catch (err) {
      setError(err?.message || "Failed to revoke invite.");
    } finally {
      setInviteBusyId(null);
    }
    await loadData();
  };

  const handleResendInvite = async (inv) => {
    setError("");
    setSuccess("");
    setInviteBusyId(inv.id);
    try {
      await invokeFn("invite-staff", { body: resendInviteBody(inv, orgId) });
    } catch (resendErr) {
      setError(resendErr?.message || "Resend failed");
      return;
    } finally {
      setInviteBusyId(null);
    }
    setSuccess(`Invite re-sent to ${inv.email}.`);
    await loadData();
  };

  // Group members by team for a cleaner view
  const membersByTeam = members.reduce((acc, m) => {
    const key = m.team_id ?? "__none__";
    if (!acc[key]) acc[key] = [];
    acc[key].push(m);
    return acc;
  }, {});

  // Build ordered section list: teams with members first, unassigned last
  const teamSections = [
    ...teams
      .filter((t) => t.status !== "archived" && membersByTeam[t.id]?.length > 0)
      .map((t) => ({ id: t.id, label: t.name })),
    ...(membersByTeam["__none__"]?.length > 0
      ? [{ id: "__none__", label: "No team assigned" }]
      : []),
  ];

  return (
    <div className="max-w-3xl mx-auto px-4 py-6 flex flex-col gap-6 text-text">
      <h1 className="text-2xl font-bold text-accent">Staff</h1>

      {/* ── Invite form (Pro feature — audit M9) ── */}
      {isAdmin && (
        <PaywallGate requiredPlan="pro" featureName="Staff invites">
        <div className="bg-surface border border-gray-700 rounded-xl p-5">
          <h2 className="text-base font-semibold text-text mb-4">Invite member</h2>
          <form onSubmit={sendInvite} className="flex flex-col gap-3">
            <div className="flex flex-col sm:flex-row gap-3">
              <input
                type="email"
                className="flex-1 px-3 py-2 rounded bg-white text-black"
                placeholder="Email address"
                value={email}
                onChange={(e) => { setError(""); setEmail(e.target.value); }}
                required
              />

              <select
                className="px-3 py-2 rounded bg-white text-black"
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value)}
              >
                {ASSIGNABLE_ROLES.map((r) => (
                  <option key={r.value} value={r.value}>{r.label}</option>
                ))}
              </select>

              <select
                className="px-3 py-2 rounded bg-white text-black"
                value={inviteTeamId}
                onChange={(e) => { setInviteTeamTouched(true); setInviteTeamId(e.target.value); }}
                disabled={loadingTeams}
              >
                <option value="">No team</option>
                {teams
                  .filter((t) => t.status !== "archived")
                  .map((t) => (
                    <option key={t.id} value={t.id}>{t.name}</option>
                  ))}
              </select>
            </div>

            <div className="flex items-center gap-3">
              <button
                type="submit"
                disabled={inviting}
                className={inviting ? "btn-disabled" : "btn-accent"}
              >
                {inviting ? "Sending…" : "Send Invite"}
              </button>
            </div>
          </form>
        </div>
        </PaywallGate>
      )}

      {/* ── Feedback ── */}
      {error   && <div className="text-red-400 text-sm">{error}</div>}
      <UpgradePlanLink message={error} />
      {success && <div className="text-green-400 text-sm">{success}</div>}

      {/* ── Members grouped by team ── */}
      <div className="flex flex-col gap-6">
        {loadingMembers ? (
          <p className="text-gray-400 text-sm">Loading…</p>
        ) : teamSections.length === 0 ? (
          <p className="text-gray-500 text-sm">No members yet.</p>
        ) : (
          teamSections.map(({ id, label }) => (
            <div key={id}>
              <h2 className="text-xs uppercase tracking-widest text-gray-500 mb-2">
                {label}
              </h2>
              <div className="flex flex-col gap-2">
                {(membersByTeam[id] ?? []).map((m) => (
                  <MemberRow
                    key={m.user_id}
                    member={m}
                    teams={teams}
                    onChangeRole={handleChangeRole}
                    onChangeTeam={handleChangeTeam}
                    onRemove={handleRemove}
                    isSelf={m.user_id === authUser?.id}
                    canManage={isAdmin}
                  />
                ))}
              </div>
            </div>
          ))
        )}
      </div>

      {/* ── Pending invites ── */}
      {invites.length > 0 && (
        <div>
          <h2 className="text-xs uppercase tracking-widest text-gray-500 mb-2">
            Pending invites
          </h2>
          <div className="flex flex-col gap-2">
            {invites.map((inv) => (
              <div key={inv.id}
                   className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 rounded-xl border border-gray-700 bg-surface">
                <div className="min-w-0">
                  <span className="text-sm text-text break-all">{inv.email}</span>
                  <span className={`ml-2 text-xs px-1.5 py-0.5 rounded-full font-semibold ${roleBadgeClass(inv.role)}`}>
                    {roleLabel(inv.role)}
                  </span>
                </div>
                {isAdmin ? (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      className="btn-secondary-sm"
                      disabled={inviteBusyId === inv.id}
                      onClick={() => handleResendInvite(inv)}
                    >
                      Resend
                    </button>
                    <button
                      type="button"
                      className="btn-secondary-sm text-danger border-danger/30 hover:bg-danger/10"
                      disabled={inviteBusyId === inv.id}
                      onClick={() => handleRevokeInvite(inv)}
                    >
                      Revoke
                    </button>
                  </div>
                ) : (
                  <span className="text-xs text-gray-500">Pending</span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
      {confirmDialog}
    </div>
  );
}
