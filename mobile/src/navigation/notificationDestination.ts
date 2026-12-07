import type { Href } from "expo-router";
import { nav, ROUTES } from "./routes";

export type NotificationDestinationInput = {
  type?: string | null;
  resourceType?: string | null;
  resourceId?: string | null;
  payload?: {
    scheduleId?: string;
    date?: string;
    [key: string]: unknown;
  } | null;
};

export function resolveNotificationDestination(input: NotificationDestinationInput): Href | null {
  const type = String(input.type ?? "");
  const resourceType = String(input.resourceType ?? "").toLowerCase();
  const resourceId = typeof input.resourceId === "string" && input.resourceId.trim()
    ? input.resourceId.trim()
    : null;

  if (type === "SYNC_CONFLICT_REVIEW" || resourceType === "syncconflict" || resourceType === "sync_conflict") {
    return resourceId ? nav.conflictDetail(resourceId) : nav.conflicts;
  }

  const scheduleId = typeof input.payload?.scheduleId === "string" && input.payload.scheduleId.trim()
    ? input.payload.scheduleId.trim()
    : resourceType === "schedule"
      ? resourceId
      : null;

  if (resourceType === "schedule" || scheduleId) {
    const rawDate = typeof input.payload?.date === "string" ? input.payload.date : undefined;
    const params: Record<string, string> = {};
    if (scheduleId) params.scheduleId = scheduleId;
    if (rawDate) params.date = rawDate.slice(0, 10);
    return Object.keys(params).length > 0
      ? { pathname: ROUTES.schedules.path, params }
      : nav.schedules;
  }

  return null;
}
