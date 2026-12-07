import { generateRandomAlias } from "../utils/alias.ts";
import { getAgentInfoString } from "../utils/userAgent.ts";
import { DEFAULT_SIGNALING_URL, PeerDeviceType } from "./signaling.ts";
import { defaultStun } from "./webrtc.ts";

export type ThemeBrightness = "system" | "dark" | "light";
export type ColorStyle = "royal-blue" | "oled";
export type QuickSaveMode = "off" | "favorites" | "on";
export type SendMode = "single" | "multiple";

export type ForgeSendSettings = {
  brightness: ThemeBrightness;
  colorStyle: ColorStyle;
  animations: boolean;
  quickSave: QuickSaveMode;
  requirePin: boolean;
  pin: string;
  autoFinish: boolean;
  saveToHistory: boolean;
  verifyChecksums: boolean;
  sendMode: SendMode;
  createChecksums: boolean;
  alias: string;
  deviceType: PeerDeviceType;
  deviceModel: string;
  signalingUrl: string;
  stunUrl: string;
};

export type HistoryEntry = {
  id: string;
  direction: "sent" | "received";
  peerAlias: string;
  fileName: string;
  size: number;
  timestamp: number;
  textPreview?: string;
};

const SETTINGS_KEY = "forgesend_settings_v1";
const FAVORITES_KEY = "forgesend_favorites_v1";
const HISTORY_KEY = "forgesend_history_v1";

export function getDefaultSettings(): ForgeSendSettings {
  const savedTheme =
    typeof localStorage !== "undefined"
      ? localStorage.getItem("app-theme")
      : null;
  const legacyAlias =
    typeof localStorage !== "undefined"
      ? localStorage.getItem("forgesend_alias")
      : null;
  const legacyPin =
    typeof localStorage !== "undefined"
      ? localStorage.getItem("forgesend_pin")
      : null;

  return {
    brightness:
      savedTheme === "royal-blue-light"
        ? "light"
        : savedTheme === "royal-blue-dark" || savedTheme === "royal-blue-oled"
          ? "dark"
          : "dark",
    colorStyle: savedTheme === "royal-blue-oled" ? "oled" : "royal-blue",
    animations: true,
    quickSave: "off",
    requirePin: Boolean(legacyPin),
    pin: legacyPin || "",
    autoFinish: false,
    saveToHistory: true,
    verifyChecksums: true,
    sendMode: "single",
    createChecksums: false,
    alias: legacyAlias || generateRandomAlias(),
    deviceType: PeerDeviceType.web,
    deviceModel:
      typeof navigator !== "undefined"
        ? getAgentInfoString(navigator.userAgent)
        : "Web",
    signalingUrl: DEFAULT_SIGNALING_URL,
    stunUrl: defaultStun[0],
  };
}

export function loadSettings(): ForgeSendSettings {
  const defaults = getDefaultSettings();
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(defaults));
      return defaults;
    }
    const parsed = JSON.parse(raw) as Partial<ForgeSendSettings>;
    return {
      ...defaults,
      ...parsed,
      alias: parsed.alias?.trim() || defaults.alias,
      signalingUrl: parsed.signalingUrl?.trim() || defaults.signalingUrl,
      stunUrl: parsed.stunUrl?.trim() || defaults.stunUrl,
    };
  } catch {
    return defaults;
  }
}

export function saveSettings(settings: ForgeSendSettings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

export function loadFavorites(): string[] {
  try {
    const raw = localStorage.getItem(FAVORITES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string")
      : [];
  } catch {
    return [];
  }
}

export function saveFavorites(favorites: string[]) {
  localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites));
}

export function loadHistory(): HistoryEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as HistoryEntry[]) : [];
  } catch {
    return [];
  }
}

export function saveHistory(entries: HistoryEntry[]) {
  localStorage.setItem(HISTORY_KEY, JSON.stringify(entries.slice(0, 100)));
}
