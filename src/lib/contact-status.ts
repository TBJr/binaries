import type { SubscriptionStatus } from "@/lib/recipients-api";

/** User-facing marketing status for binary edit controls. */
export type MarketingStatus = "subscribed" | "unsubscribed";

export function isSubscribed(status: SubscriptionStatus): boolean {
  return status === "subscribed";
}

export function marketingStatus(status: SubscriptionStatus): MarketingStatus {
  return isSubscribed(status) ? "subscribed" : "unsubscribed";
}

export function contactStatusLabel(status: SubscriptionStatus): string {
  switch (status) {
    case "subscribed":
      return "Subscribed";
    case "unsubscribed":
      return "Unsubscribed";
    case "pending":
      return "Pending";
    case "unknown":
    default:
      return "Unknown";
  }
}

export function contactStatusBadgeVariant(
  status: SubscriptionStatus,
): "default" | "secondary" | "destructive" {
  if (status === "subscribed") return "default";
  if (status === "unsubscribed") return "destructive";
  return "secondary";
}

export const MARKETING_STATUS_OPTIONS: { value: MarketingStatus; label: string }[] = [
  { value: "subscribed", label: "Subscribed" },
  { value: "unsubscribed", label: "Unsubscribed" },
];

/** Edit-dialog status that can preserve unknown/pending until the user changes it. */
export type ContactStatusEdit = MarketingStatus | "unchanged";

export function initialContactStatusEdit(status: SubscriptionStatus): ContactStatusEdit {
  if (status === "subscribed") return "subscribed";
  if (status === "unsubscribed") return "unsubscribed";
  return "unchanged";
}

export function contactStatusEditOptions(status: SubscriptionStatus): {
  value: ContactStatusEdit;
  label: string;
}[] {
  const options: { value: ContactStatusEdit; label: string }[] = [];
  if (status === "unknown" || status === "pending") {
    options.push({ value: "unchanged", label: `Keep current (${contactStatusLabel(status)})` });
  }
  options.push(...MARKETING_STATUS_OPTIONS);
  return options;
}
