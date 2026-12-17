// The "Upgrade plan" button shown to the owner under a plan-limit message.
// Web only: the iOS and Android apps show the same message with no upgrade
// wording or link.
import { Link } from "react-router-dom";
import useUser from "@/context/useUser";
import { canUpgradePlan, planLimitOf, UPGRADE_PLAN_LABEL, UPGRADE_PLAN_PATH } from "@/lib/plan";

/** Renders nothing unless `message` is a plan-limit message and the viewer is the owner. */
export default function UpgradePlanLink({ message, className = "" }) {
  const { role } = useUser();
  if (!planLimitOf(message) || !canUpgradePlan(role)) return null;
  return (
    <div className={className}>
      <Link
        to={UPGRADE_PLAN_PATH}
        className="inline-block rounded-lg bg-accent px-3 py-1.5 text-sm font-semibold text-black hover:opacity-90"
      >
        {UPGRADE_PLAN_LABEL}
      </Link>
    </div>
  );
}
