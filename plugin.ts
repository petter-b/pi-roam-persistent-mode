import { plugin } from "@earendil-works/pi-roam/v1";

/** Namespace for the persistent mode worker. */
export const persistentPlugin = plugin("homelab.persistent");

export const persistentActions = [
  "progress",
  "finish",
  "pause",
  "stop",
] as const;
export const persistentStatusTool = "persistent_status";
