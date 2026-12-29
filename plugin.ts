import { plugin } from "@earendil-works/pi-roam/v1";

/** Namespace for the persistent mode worker. */
export const persistentPlugin = plugin("homelab.persistent");

export const persistentActions = [
  "progress",
  "finish",
  "pause",
  "stop",
] as const;

export type PersistentAction = (typeof persistentActions)[number];

export const persistentStatusTool = "persistent_status";

export const persistentActionTools: Record<PersistentAction, string> = {
  progress: "persistent_progress",
  finish: "persistent_finish",
  pause: "persistent_pause",
  stop: "persistent_stop",
};
