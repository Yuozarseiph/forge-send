import {
  ArrowDownToLine,
  Check,
  ClipboardPaste,
  Copy,
  Dices,
  Download,
  ExternalLink,
  FilePlus2,
  FileText,
  FolderOpen,
  FolderUp,
  Globe,
  HardDrive,
  History,
  Image,
  KeyRound,
  Laptop,
  Lock,
  Moon,
  Pencil,
  Radio,
  RefreshCw,
  RotateCcw,
  Send,
  Server,
  Settings,
  ShieldCheck,
  Smartphone,
  Star,
  Sun,
  Terminal,
  Trash2,
  Upload,
  Wifi,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LocalSendBanner } from "./components/LocalSendBanner";
import { SettingsDropdown } from "./components/SettingsDropdown";
import { type LocaleCode, translations } from "./i18n";
import {
  generateClientTokenFromCurrentTimestamp,
  generateKeyPair,
  isWebCryptoSupported,
  upgradeToEd25519IfSupported,
} from "./services/crypto";
import {
  type ForgeSendSettings,
  getDefaultSettings,
  type HistoryEntry,
  loadFavorites,
  loadHistory,
  loadSettings,
  type QuickSaveMode,
  saveFavorites,
  saveHistory,
  saveSettings,
  type SendMode,
} from "./services/settings";
import {
  type ClientInfo,
  type ClientInfoWithoutId,
  DEFAULT_SIGNALING_URL,
  PeerDeviceType,
  SignalingConnection,
  type WsServerMessage,
  type WsServerSdpMessage,
} from "./services/signaling";
import {
  defaultStun,
  type FileDto,
  type FileProgress,
  protocolVersion,
  receiveFiles,
  sendFiles,
  TransferStageError,
  type TransferStage,
} from "./services/webrtc";
import { generateRandomAlias } from "./utils/alias";
import {
  computeSha256Hex,
  isDirectoryPickerSupported,
  pickSaveDirectory,
  type SaveDirectoryHandle,
  saveFileFromBytes,
} from "./utils/fileSaver";
import { formatBytes } from "./utils/fileSize";
import { getAgentInfoString } from "./utils/userAgent";

type ActiveTab = "receive" | "send" | "settings";
type SessionMode = "idle" | "sending" | "receiving" | "done" | "failed";

type FileStateItem = {
  id: string;
  name: string;
  curr: number;
  total: number;
  state: "pending" | "skipped" | "sending" | "finished" | "error";
  error?: string;
};

type PinPromptState = {
  resolve: (value: string | null) => void;
};

type IncomingPromptState = {
  peer: ClientInfo;
  files: FileDto[];
  resolve: (selectedIds: string[]) => void;
};

const STORAGE_LOCALE_KEY = "qodeforge_locale";
const PIN_MAX_TRIES = 3;
const MAX_HASHABLE_FILE_BYTES = 256 * 1024 * 1024; // 256 MiB safe in-browser SHA-256 limit

function DeviceIcon({ type }: { type?: string }) {
  const normalized = (type || "").toUpperCase();
  const iconClass = "size-[18px] shrink-0 text-[var(--app-accent)]";
  switch (normalized) {
    case "MOBILE":
      return <Smartphone className={iconClass} strokeWidth={1.75} />;
    case "DESKTOP":
      return <Laptop className={iconClass} strokeWidth={1.75} />;
    case "WEB":
      return <Globe className={iconClass} strokeWidth={1.75} />;
    case "HEADLESS":
      return <Terminal className={iconClass} strokeWidth={1.75} />;
    case "SERVER":
      return <Server className={iconClass} strokeWidth={1.75} />;
    default:
      return <HardDrive className={iconClass} strokeWidth={1.75} />;
  }
}

export function App() {
  const [locale, setLocale] = useState<LocaleCode>(() => {
    const saved = localStorage.getItem(STORAGE_LOCALE_KEY);
    return saved === "en" || saved === "fa" ? saved : "fa";
  });

  const [settings, setSettings] = useState<ForgeSendSettings>(() =>
    loadSettings(),
  );
  const [activeTab, setActiveTab] = useState<ActiveTab>("send");

  const [favorites, setFavorites] = useState<string[]>(() => loadFavorites());
  const [history, setHistory] = useState<HistoryEntry[]>(() => loadHistory());
  const [historyOpen, setHistoryOpen] = useState(false);

  const [saveDirHandle, setSaveDirHandle] =
    useState<SaveDirectoryHandle | null>(null);

  // Queued selection in Send tab
  const [queuedFiles, setQueuedFiles] = useState<File[]>([]);
  const [sendMode, setSendMode] = useState<SendMode>(
    () => loadSettings().sendMode,
  );
  const [clipboardNotice, setClipboardNotice] = useState<string | null>(null);

  // Connection state
  const [reconnectNonce, setReconnectNonce] = useState(0);
  const [webCryptoOk, setWebCryptoOk] = useState<boolean>(true);
  const [connected, setConnected] = useState<boolean>(false);
  const [reconnecting, setReconnecting] = useState<boolean>(false);
  const [client, setClient] = useState<ClientInfo | null>(null);
  const [peers, setPeers] = useState<ClientInfo[]>([]);

  // Session progress state
  const [sessionMode, setSessionMode] = useState<SessionMode>("idle");
  const [transferStage, setTransferStage] = useState<TransferStage>("connecting");
  const [failedStage, setFailedStage] = useState<TransferStage>("connecting");
  const sendControllerRef = useRef<AbortController | null>(null);
  const receivingRef = useRef(false);
  const [fileStates, setFileStates] = useState<Record<string, FileStateItem>>(
    {},
  );

  // Modals
  const [aliasModalOpen, setAliasModalOpen] = useState(false);
  const [aliasDraft, setAliasDraft] = useState("");

  const [pinModalOpen, setPinModalOpen] = useState(false);
  const [pinDraft, setPinDraft] = useState("");

  // Text dialog: if target is null, adds to selection queue; if set, sends immediately
  const [textModalOpen, setTextModalOpen] = useState(false);
  const [textModalTarget, setTextModalTarget] = useState<ClientInfo | null>(
    null,
  );
  const [textDraft, setTextDraft] = useState("");

  // Settings drafts for network fields
  const [networkDraft, setNetworkDraft] = useState({
    alias: settings.alias,
    deviceType: settings.deviceType,
    deviceModel: settings.deviceModel,
    signalingUrl: settings.signalingUrl,
    stunUrl: settings.stunUrl,
  });

  const [pinPrompt, setPinPrompt] = useState<PinPromptState | null>(null);
  const [pinPromptInput, setPinPromptInput] = useState("");

  const [incomingPrompt, setIncomingPrompt] =
    useState<IncomingPromptState | null>(null);
  const [selectedIncomingIds, setSelectedIncomingIds] = useState<string[]>([]);

  const [receivedText, setReceivedText] = useState<{
    text: string;
    fileName: string;
  } | null>(null);
  const [copiedText, setCopiedText] = useState(false);

  const [droppedFiles, setDroppedFiles] = useState<File[] | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const t = translations[locale];
  const isRtl = locale === "fa";

  // Refs for async WebRTC/signaling callbacks
  const signalingRef = useRef<SignalingConnection | null>(null);
  const keyRef = useRef<CryptoKeyPair | null>(null);
  const proposingInfoRef = useRef<ClientInfoWithoutId | null>(null);
  const settingsRef = useRef<ForgeSendSettings>(settings);
  const favoritesRef = useRef<string[]>(favorites);
  const saveDirRef = useRef<SaveDirectoryHandle | null>(saveDirHandle);

  useEffect(() => {
    settingsRef.current = settings;
    saveSettings(settings);
  }, [settings]);

  useEffect(() => {
    favoritesRef.current = favorites;
    saveFavorites(favorites);
  }, [favorites]);

  useEffect(() => {
    saveDirRef.current = saveDirHandle;
  }, [saveDirHandle]);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const mediaInputRef = useRef<HTMLInputElement | null>(null);
  const directTargetRef = useRef<string | null>(null);

  const updateSetting = useCallback(
    <K extends keyof ForgeSendSettings>(
      key: K,
      value: ForgeSendSettings[K],
    ) => {
      setSettings((prev) => ({ ...prev, [key]: value }));
    },
    [],
  );

  // Sync locale
  useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dir = isRtl ? "rtl" : "ltr";
    document.title = t.title;
    localStorage.setItem(STORAGE_LOCALE_KEY, locale);
  }, [locale, isRtl, t.title]);

  // Sync theme brightness, OLED, and animations
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const applyTheme = () => {
      const isDark =
        settings.brightness === "dark" ||
        (settings.brightness === "system" && media.matches);
      const isOled = isDark && settings.colorStyle === "oled";
      document.documentElement.classList.toggle("dark", isDark);
      document.documentElement.classList.toggle("oled", isOled);
      document.documentElement.style.colorScheme = isDark ? "dark" : "light";
      localStorage.setItem(
        "app-theme",
        !isDark
          ? "royal-blue-light"
          : isOled
            ? "royal-blue-oled"
            : "royal-blue-dark",
      );
    };
    applyTheme();
    media.addEventListener("change", applyTheme);
    return () => media.removeEventListener("change", applyTheme);
  }, [settings.brightness, settings.colorStyle]);

  useEffect(() => {
    document.documentElement.classList.toggle(
      "no-animations",
      !settings.animations,
    );
  }, [settings.animations]);

  const appendHistory = useCallback((entry: Omit<HistoryEntry, "id">) => {
    if (!settingsRef.current.saveToHistory) return;
    const item: HistoryEntry = {
      ...entry,
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    };
    setHistory((prev) => {
      const next = [item, ...prev].slice(0, 100);
      saveHistory(next);
      return next;
    });
  }, []);

  const requestPinFromUser = useCallback((): Promise<string | null> => {
    setPinPromptInput("");
    return new Promise((resolve) => {
      setPinPrompt({ resolve });
    });
  }, []);

  const handleFileProgress = useCallback((progress: FileProgress) => {
    setFileStates((prev) => {
      const existing = prev[progress.id];
      if (!existing) return prev;
      const nextState: FileStateItem["state"] = progress.success
        ? "finished"
        : progress.error
          ? "error"
          : "sending";
      return {
        ...prev,
        [progress.id]: {
          ...existing,
          curr: progress.curr,
          state: nextState,
          error: progress.error,
        },
      };
    });
  }, []);

  const isPeerFavorite = useCallback(
    (peer: ClientInfo) => {
      const key = `${peer.alias}|${peer.deviceModel || ""}`;
      return favorites.includes(key);
    },
    [favorites],
  );

  const togglePeerFavorite = useCallback((peer: ClientInfo) => {
    const key = `${peer.alias}|${peer.deviceModel || ""}`;
    setFavorites((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  }, []);

  const acceptIncomingOffer = useCallback(
    async (offer: WsServerSdpMessage) => {
      if (!signalingRef.current || !keyRef.current || sendControllerRef.current || receivingRef.current) return;
      receivingRef.current = true;
      const cfg = settingsRef.current;
      const activePin =
        cfg.requirePin && cfg.pin.trim()
          ? { pin: cfg.pin.trim(), maxTries: PIN_MAX_TRIES }
          : undefined;
      const stunList = cfg.stunUrl.trim() ? [cfg.stunUrl.trim()] : defaultStun;

      try {
        await receiveFiles({
          signaling: signalingRef.current,
          stunServers: stunList,
          offer,
          signingKey: keyRef.current,
          pin: activePin,
          verifyChecksums: cfg.verifyChecksums,
          saveDirectoryHandle: saveDirRef.current,
          onPin: requestPinFromUser,
          selectFiles: async (files, signal) => {
            signal.throwIfAborted();
            const peerFavKey = `${offer.peer.alias}|${offer.peer.deviceModel || ""}`;
            const autoAccept =
              cfg.quickSave === "on" ||
              (cfg.quickSave === "favorites" &&
                favoritesRef.current.includes(peerFavKey));

            let chosenIds: string[];
            if (autoAccept) {
              chosenIds = files.map((f) => f.id);
            } else {
              chosenIds = await new Promise<string[]>((resolve, reject) => {
                const onAbort = () => {
                  setIncomingPrompt(null);
                  reject(signal.reason);
                };
                signal.addEventListener("abort", onAbort, { once: true });
                setSelectedIncomingIds(files.map((f) => f.id));
                setIncomingPrompt({
                  peer: offer.peer,
                  files,
                  resolve: (ids) => {
                    signal.removeEventListener("abort", onAbort);
                    resolve(ids);
                  },
                });
              });
            }

            if (chosenIds.length > 0) {
              const map: Record<string, FileStateItem> = {};
              for (const f of files) {
                if (chosenIds.includes(f.id)) {
                  map[f.id] = {
                    id: f.id,
                    name: f.fileName,
                    curr: 0,
                    total: f.size,
                    state: "pending",
                  };
                }
              }
              setFileStates(map);
              setSessionMode("receiving");
            }
            return chosenIds;
          },
          onFileProgress: handleFileProgress,
          onTextReceived: (text, fileName) => {
            setReceivedText({ text, fileName });
          },
          onFileCompleted: (meta, textPreview) => {
            appendHistory({
              direction: "received",
              peerAlias: offer.peer.alias,
              fileName: meta.fileName,
              size: meta.size,
              timestamp: Date.now(),
              textPreview,
            });
          },
        });
        setSessionMode((prev) => {
          if (prev !== "receiving") return prev;
          return settingsRef.current.autoFinish ? "idle" : "done";
        });
      } catch (err) {
        if (!(err instanceof DOMException && err.name === "AbortError")) {
          console.error("Receive session error:", err);
        }
        setSessionMode("idle");
      } finally {
        receivingRef.current = false;
      }
    },
    [appendHistory, handleFileProgress, requestPinFromUser],
  );

  // Signaling connection lifecycle
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const disconnect = () => controller.abort();
    const suspend = () => {
      disconnect();
      signalingRef.current = null;
      setConnected(false);
      setClient(null);
      setPeers([]);
    };
    const resume = (event: PageTransitionEvent) => {
      if (event.persisted) setReconnectNonce((nonce) => nonce + 1);
    };
    window.addEventListener("pagehide", suspend);
    window.addEventListener("pageshow", resume);

    async function boot() {
      const supported = isWebCryptoSupported();
      setWebCryptoOk(supported);
      if (!supported) return;

      await upgradeToEd25519IfSupported();
      if (signal.aborted) return;

      if (!keyRef.current) {
        keyRef.current = await generateKeyPair();
      }
      while (!signal.aborted) {
        try {
          const cfg = settingsRef.current;
          const token = await generateClientTokenFromCurrentTimestamp(
            keyRef.current,
          );
          const info: ClientInfoWithoutId = {
            alias: cfg.alias,
            version: protocolVersion,
            deviceModel: cfg.deviceModel,
            deviceType: cfg.deviceType,
            token,
          };
          proposingInfoRef.current = info;

          const conn = await SignalingConnection.connect({
            url: cfg.signalingUrl,
            signal,
            info,
            onMessage: (msg: WsServerMessage) => {
              if (signal.aborted) return;
              switch (msg.type) {
                case "HELLO":
                  setClient(msg.client);
                  setPeers([...new Map(
                    msg.peers.filter((peer) => peer.id !== msg.client.id)
                      .map((peer) => [peer.id, peer]),
                  ).values()]);
                  setConnected(true);
                  setReconnecting(false);
                  break;
                case "JOIN":
                  setPeers((prev) => [
                    ...prev.filter((p) => p.id !== msg.peer.id),
                    msg.peer,
                  ]);
                  break;
                case "UPDATE":
                  setPeers((prev) =>
                    prev.map((p) => (p.id === msg.peer.id ? msg.peer : p)),
                  );
                  break;
                case "LEFT":
                  setPeers((prev) => prev.filter((p) => p.id !== msg.peerId));
                  break;
                case "OFFER":
                  void acceptIncomingOffer(msg);
                  break;
              }
            },
            generateNewInfo: async () => {
              const nextToken = await generateClientTokenFromCurrentTimestamp(
                keyRef.current!,
              );
              const latest = settingsRef.current;
              const updated: ClientInfoWithoutId = {
                alias: latest.alias,
                version: protocolVersion,
                deviceModel: latest.deviceModel,
                deviceType: latest.deviceType,
                token: nextToken,
              };
              proposingInfoRef.current = updated;
              setClient((prev) =>
                prev ? { ...prev, token: nextToken } : null,
              );
              return updated;
            },
            onClose: () => {
              if (signal.aborted) return;
              signalingRef.current = null;
              setConnected(false);
              setReconnecting(true);
              setClient(null);
              setPeers([]);
            },
          });

          if (signal.aborted) return;

          signalingRef.current = conn;
          await conn.waitUntilClose();
        } catch {
          if (signal.aborted) return;
          setConnected(false);
          setReconnecting(true);
          setClient(null);
          setPeers([]);
        }

        if (!signal.aborted) {
          await new Promise((resolve) => setTimeout(resolve, 4000));
        }
      }
    }

    void boot();

    return () => {
      disconnect();
      window.removeEventListener("pagehide", suspend);
      window.removeEventListener("pageshow", resume);
      signalingRef.current = null;
    };
  }, [settings.signalingUrl, reconnectNonce, acceptIncomingOffer]);

  const broadcastIdentityUpdate = useCallback(
    (nextAlias: string, nextType: PeerDeviceType, nextModel: string) => {
      if (!client || !signalingRef.current || !proposingInfoRef.current) return;
      const updatedInfo: ClientInfoWithoutId = {
        ...proposingInfoRef.current,
        alias: nextAlias,
        deviceType: nextType,
        deviceModel: nextModel,
      };
      proposingInfoRef.current = updatedInfo;
      setClient({
        ...client,
        alias: nextAlias,
        deviceType: nextType,
        deviceModel: nextModel,
      });
      signalingRef.current.send({
        type: "UPDATE",
        info: updatedInfo,
      });
    },
    [client],
  );

  const sendFileArrayToPeer = useCallback(
    async (
      files: File[],
      targetPeer: ClientInfo,
      clearQueueAfterSend = false,
    ) => {
      const signaling = signalingRef.current;
      const signingKey = keyRef.current;
      if (!signaling || !signingKey || sendControllerRef.current || files.length === 0) return;

      const cfg = settingsRef.current;
      const fileDtoList: FileDto[] = [];
      const fileMap: Record<string, File> = {};
      const states: Record<string, FileStateItem> = {};

      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const id = i.toString();
        const displayName =
          file.webkitRelativePath && file.webkitRelativePath.length > 0
            ? file.webkitRelativePath
            : file.name;

        const isShortText =
          file.type === "text/plain" && file.size > 0 && file.size <= 4096;
        const preview = isShortText ? await file.text() : undefined;

        const sha256 =
          cfg.createChecksums && file.size <= MAX_HASHABLE_FILE_BYTES
            ? await computeSha256Hex(file)
            : undefined;

        fileDtoList.push({
          id,
          fileName: displayName,
          size: file.size,
          fileType: file.type || "application/octet-stream",
          sha256,
          preview,
          metadata: {
            modified: new Date(file.lastModified).toISOString(),
          },
        });
        fileMap[id] = file;
        states[id] = {
          id,
          name: displayName,
          curr: 0,
          total: file.size,
          state: "pending",
        };
      }

      if (sendControllerRef.current || receivingRef.current) return;
      const controller = new AbortController();
      sendControllerRef.current = controller;
      setFileStates(states);
      setTransferStage("connecting");
      setSessionMode("sending");

      const activePin =
        cfg.requirePin && cfg.pin.trim()
          ? { pin: cfg.pin.trim(), maxTries: PIN_MAX_TRIES }
          : undefined;
      const stunList = cfg.stunUrl.trim() ? [cfg.stunUrl.trim()] : defaultStun;

      try {
        await sendFiles({
          signaling,
          signal: controller.signal,
          onStage: setTransferStage,
          stunServers: stunList,
          fileDtoList,
          fileMap,
          targetId: targetPeer.id,
          signingKey,
          pin: activePin,
          onPin: requestPinFromUser,
          onFilesSkip: (skippedIds) => {
            setFileStates((prev) => {
              const next = { ...prev };
              for (const id of skippedIds) {
                if (next[id]) {
                  next[id] = { ...next[id], state: "skipped" };
                }
              }
              return next;
            });
          },
          onFileProgress: handleFileProgress,
        });

        for (const dto of fileDtoList) {
          appendHistory({
            direction: "sent",
            peerAlias: targetPeer.alias,
            fileName: dto.fileName,
            size: dto.size,
            timestamp: Date.now(),
            textPreview: dto.preview,
          });
        }

        if (clearQueueAfterSend) {
          setQueuedFiles([]);
        }

        setSessionMode(cfg.autoFinish ? "idle" : "done");
      } catch (err) {
        setPinPrompt(null);
        if (controller.signal.aborted) {
          setSessionMode("idle");
        } else {
          console.error("Send session error:", err);
          setFailedStage(err instanceof TransferStageError ? err.stage : "connecting");
          setSessionMode("failed");
        }
      } finally {
        sendControllerRef.current = null;
      }
    },
    [appendHistory, handleFileProgress, requestPinFromUser],
  );

  const addFilesToQueue = useCallback((incoming: File[]) => {
    if (incoming.length === 0) return;
    setQueuedFiles((prev) => [...prev, ...incoming]);
    setActiveTab("send");
  }, []);

  // Drag & drop support
  useEffect(() => {
    const onDragOver = (e: DragEvent) => {
      e.preventDefault();
      if (e.dataTransfer?.types.includes("Files")) {
        setIsDragging(true);
      }
    };
    const onDragLeave = (e: DragEvent) => {
      if (e.relatedTarget === null) {
        setIsDragging(false);
      }
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      setIsDragging(false);
      const list = e.dataTransfer?.files;
      if (!list || list.length === 0) return;
      const arr = Array.from(list);
      if (peers.length === 0) {
        addFilesToQueue(arr);
      } else if (peers.length === 1 && queuedFiles.length === 0) {
        void sendFileArrayToPeer(arr, peers[0]);
      } else {
        setDroppedFiles(arr);
      }
    };

    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, [addFilesToQueue, peers, queuedFiles.length, sendFileArrayToPeer]);

  const handlePasteClipboard = async () => {
    try {
      if (navigator.clipboard.read) {
        const items = await navigator.clipboard.read();
        const extracted: File[] = [];
        for (const item of items) {
          for (const mime of item.types) {
            if (mime.startsWith("image/")) {
              const blob = await item.getType(mime);
              const ext = mime.split("/")[1] || "png";
              extracted.push(
                new File([blob], `clipboard-${Date.now()}.${ext}`, {
                  type: mime,
                }),
              );
            }
          }
        }
        if (extracted.length > 0) {
          addFilesToQueue(extracted);
          return;
        }
      }
      const text = await navigator.clipboard.readText();
      if (text && text.trim()) {
        const file = new File([text], `clipboard-${Date.now()}.txt`, {
          type: "text/plain",
        });
        addFilesToQueue([file]);
        return;
      }
      setClipboardNotice(t.sendTab.clipboardEmpty);
      setTimeout(() => setClipboardNotice(null), 2500);
    } catch {
      setTextDraft("");
      setTextModalTarget(null);
      setTextModalOpen(true);
    }
  };

  const handleSaveQuickAlias = () => {
    const trimmed = aliasDraft.trim();
    if (!trimmed) {
      setAliasModalOpen(false);
      return;
    }
    updateSetting("alias", trimmed);
    setNetworkDraft((prev) => ({ ...prev, alias: trimmed }));
    broadcastIdentityUpdate(trimmed, settings.deviceType, settings.deviceModel);
    setAliasModalOpen(false);
  };

  const handleSaveQuickPin = () => {
    const trimmed = pinDraft.trim();
    setSettings((prev) => ({
      ...prev,
      requirePin: trimmed.length > 0,
      pin: trimmed,
    }));
    setPinModalOpen(false);
  };

  const refreshDiscovery = () => {
    setConnected(false);
    setClient(null);
    setPeers([]);
    setReconnectNonce((nonce) => nonce + 1);
  };

  const handleApplyNetworkSettings = () => {
    const nextAlias = networkDraft.alias.trim() || generateRandomAlias();
    const nextModel =
      networkDraft.deviceModel.trim() ||
      getAgentInfoString(navigator.userAgent);
    const nextSignaling =
      networkDraft.signalingUrl.trim() || DEFAULT_SIGNALING_URL;
    const nextStun = networkDraft.stunUrl.trim() || defaultStun[0];
    const urlChanged = nextSignaling !== settings.signalingUrl;

    setSettings((prev) => ({
      ...prev,
      alias: nextAlias,
      deviceType: networkDraft.deviceType,
      deviceModel: nextModel,
      signalingUrl: nextSignaling,
      stunUrl: nextStun,
    }));

    if (urlChanged) {
      refreshDiscovery();
    } else {
      broadcastIdentityUpdate(nextAlias, networkDraft.deviceType, nextModel);
    }
  };

  const handleResetAllSettings = () => {
    localStorage.removeItem("forgesend_settings_v1");
    const fresh = getDefaultSettings();
    setSettings(fresh);
    setSendMode(fresh.sendMode);
    setNetworkDraft({
      alias: fresh.alias,
      deviceType: fresh.deviceType,
      deviceModel: fresh.deviceModel,
      signalingUrl: fresh.signalingUrl,
      stunUrl: fresh.stunUrl,
    });
    setSaveDirHandle(null);
    refreshDiscovery();
  };

  const handleSubmitTextModal = async () => {
    if (!textDraft.trim()) return;
    const content = textDraft;
    const target = textModalTarget;
    setTextModalOpen(false);
    setTextModalTarget(null);
    setTextDraft("");

    const file = new File([content], "message.txt", {
      type: "text/plain",
      lastModified: Date.now(),
    });

    if (target) {
      await sendFileArrayToPeer([file], target, false);
    } else {
      addFilesToQueue([file]);
    }
  };

  const handleSendToAllPeers = async () => {
    if (queuedFiles.length === 0 || peers.length === 0) return;
    for (const peer of peers) {
      await sendFileArrayToPeer(queuedFiles, peer, false);
    }
  };

  const queuedTotalBytes = useMemo(
    () => queuedFiles.reduce((sum, f) => sum + f.size, 0),
    [queuedFiles],
  );

  const sortedPeers = useMemo(() => {
    return [...peers].sort((a, b) => {
      const aFav = isPeerFavorite(a) ? 1 : 0;
      const bFav = isPeerFavorite(b) ? 1 : 0;
      return bFav - aFav;
    });
  }, [peers, isPeerFavorite]);

  const progressTotals = useMemo(() => {
    const items = Object.values(fileStates);
    const curr = items.reduce((acc, item) => acc + item.curr, 0);
    const total = items.reduce(
      (acc, item) => acc + (item.state === "skipped" ? 0 : item.total),
      0,
    );
    const ratio = total > 0 ? Math.min(1, curr / total) : 1;
    return { items, curr, total, ratio };
  }, [fileStates]);

  const toggleQuickTheme = () => {
    const isCurrentlyDark = document.documentElement.classList.contains("dark");
    updateSetting("brightness", isCurrentlyDark ? "light" : "dark");
  };

  return (
    <div className="min-h-screen flex flex-col bg-[var(--app-bg)] text-[var(--app-text)] pb-20 sm:pb-8">
      {/* Hidden File Inputs */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          const list = e.target.files;
          if (list && list.length > 0) {
            const arr = Array.from(list);
            const targetId = directTargetRef.current;
            directTargetRef.current = null;
            const peer = targetId
              ? peers.find((p) => p.id === targetId)
              : undefined;
            if (peer) {
              void sendFileArrayToPeer(arr, peer, false);
            } else {
              addFilesToQueue(arr);
            }
          }
          e.target.value = "";
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        webkitdirectory=""
        multiple
        className="hidden"
        onChange={(e) => {
          const list = e.target.files;
          if (list && list.length > 0) {
            addFilesToQueue(Array.from(list));
          }
          e.target.value = "";
        }}
      />
      <input
        ref={mediaInputRef}
        type="file"
        accept="image/*,video/*,audio/*"
        multiple
        className="hidden"
        onChange={(e) => {
          const list = e.target.files;
          if (list && list.length > 0) {
            addFilesToQueue(Array.from(list));
          }
          e.target.value = "";
        }}
      />

      {/* Drag overlay */}
      {isDragging && (
        <div className="fixed inset-0 z-40 bg-black/60 flex items-center justify-center p-6 pointer-events-none">
          <div className="rounded-xl border border-[var(--app-accent)] bg-[var(--app-card)] px-8 py-6 text-[var(--app-text)] flex items-center gap-3">
            <Upload
              className="size-5 text-[var(--app-accent)] shrink-0"
              strokeWidth={1.75}
            />
            <span className="text-base font-bold">{t.dropFilesHere}</span>
          </div>
        </div>
      )}

      {/* Floating QodeForge Glass Header */}
      <header className="site-header sticky z-30">
        <div className="mx-auto px-3 sm:px-5 h-full flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src="/icons/qodeforge.png"
              alt="Forge Send"
              className="brand-logo h-10 w-10 rounded-lg p-1 object-contain"
            />
            <div className="flex flex-col min-w-0">
              <div className="flex items-center gap-2">
                <span
                  className="text-sm sm:text-base font-bold tracking-tight"
                  dir="ltr"
                >
                  Forge <span className="text-[var(--app-accent)]">Send</span>
                </span>
                <span className="hidden md:inline-flex text-[11px] font-semibold px-2 py-0.5 rounded-md border border-[var(--app-border)] bg-[var(--app-secondary-bg)] text-[var(--app-secondary-text)]">
                  <bdi>v{protocolVersion}</bdi>
                </span>
              </div>
              <span className="hidden lg:block text-xs text-[var(--app-text-muted)] truncate">
                {t.subtitle}
              </span>
            </div>
          </div>

          {/* Desktop Center Tabs (LocalSend Receive / Send / Settings) */}
          <nav
            aria-label="Tabs"
            className="hidden sm:flex items-center gap-1 p-1 rounded-xl border border-[var(--app-border)] bg-[var(--app-bg)]"
          >
            {(
              [
                { id: "receive", label: t.tabs.receive, Icon: ArrowDownToLine },
                { id: "send", label: t.tabs.send, Icon: Send },
                { id: "settings", label: t.tabs.settings, Icon: Settings },
              ] as const
            ).map(({ id, label, Icon }) => {
              const active = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveTab(id)}
                  className={`h-9 px-3.5 rounded-lg text-xs font-bold flex items-center gap-2 transition-colors cursor-pointer ${
                    active
                      ? "bg-[var(--app-primary-bg)] text-white"
                      : "text-[var(--app-text-muted)] hover:text-[var(--app-text)] hover:bg-[var(--app-secondary-bg)]"
                  }`}
                >
                  <Icon
                    className={`size-4 ${
                      id === "send" && isRtl ? "-scale-x-100" : ""
                    }`}
                    strokeWidth={1.75}
                  />
                  <span>{label}</span>
                  {id === "send" && queuedFiles.length > 0 && (
                    <span
                      className={`px-1.5 py-0.2 rounded-full text-[11px] tabular-nums ${
                        active
                          ? "bg-white/20 text-white"
                          : "bg-[var(--app-secondary-bg)] text-[var(--app-accent)]"
                      }`}
                    >
                      {queuedFiles.length}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Header Right Actions */}
          <div className="flex items-center gap-2">
            <div
              title={
                connected
                  ? t.connectedStatus
                  : reconnecting
                    ? t.reconnecting
                    : t.connecting
              }
              className="hidden xl:flex items-center gap-2 px-3 h-10 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] text-xs text-[var(--app-text-muted)]"
            >
              <span
                className={`size-2 rounded-full ${
                  connected
                    ? "bg-[#0067ce] dark:bg-[#8ac2ff]"
                    : reconnecting
                      ? "bg-amber-500"
                      : "bg-slate-400"
                }`}
              />
              <span className="font-semibold">
                {connected ? (
                  <bdi>{client?.alias || t.connectedStatus}</bdi>
                ) : reconnecting ? (
                  t.reconnecting
                ) : (
                  t.connecting
                )}
              </span>
            </div>

            <a
              href={`https://qodeforge.ir/${locale}`}
              className="hidden md:inline-flex h-10 px-3 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] hover:bg-[var(--app-secondary-bg)] hover:border-[var(--app-accent)] text-xs font-semibold text-[var(--app-text)] items-center gap-1.5 transition-colors"
            >
              <span>{t.backToQodeForge}</span>
              <ExternalLink
                className="size-3.5 text-[var(--app-accent)]"
                strokeWidth={1.75}
              />
            </a>

            <button
              type="button"
              onClick={() => setHistoryOpen(true)}
              title={t.history.title}
              aria-label={t.history.title}
              className="size-10 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] hover:bg-[var(--app-secondary-bg)] hover:border-[var(--app-accent)] flex items-center justify-center text-[var(--app-text)] transition-colors cursor-pointer"
            >
              <History className="size-[18px]" strokeWidth={1.75} />
            </button>

            <button
              type="button"
              onClick={() => setLocale(locale === "fa" ? "en" : "fa")}
              title={locale === "fa" ? "Switch to English" : "تغییر به فارسی"}
              className="size-10 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] hover:bg-[var(--app-secondary-bg)] hover:border-[var(--app-accent)] flex items-center justify-center text-xs font-bold text-[var(--app-text)] transition-colors cursor-pointer"
            >
              {locale === "fa" ? "EN" : "فا"}
            </button>

            <button
              type="button"
              onClick={toggleQuickTheme}
              aria-label="Toggle theme"
              className="size-10 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] hover:bg-[var(--app-secondary-bg)] hover:border-[var(--app-accent)] flex items-center justify-center text-[var(--app-text)] transition-colors cursor-pointer"
            >
              {settings.brightness === "light" ? (
                <Moon className="size-[18px]" strokeWidth={1.75} />
              ) : (
                <Sun className="size-[18px]" strokeWidth={1.75} />
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Mobile Bottom Tab Bar (matching LocalSend mobile app) */}
      <nav
        aria-label="Mobile tabs"
        className="sm:hidden fixed bottom-0 inset-x-0 z-30 border-t border-[var(--app-border)] bg-[var(--app-card)] px-3 py-1.5 grid grid-cols-3 gap-2"
      >
        {(
          [
            { id: "receive", label: t.tabs.receive, Icon: ArrowDownToLine },
            { id: "send", label: t.tabs.send, Icon: Send },
            { id: "settings", label: t.tabs.settings, Icon: Settings },
          ] as const
        ).map(({ id, label, Icon }) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`h-12 rounded-xl flex flex-col items-center justify-center gap-0.5 text-xs font-bold transition-colors cursor-pointer ${
                active
                  ? "bg-[var(--app-secondary-bg)] text-[var(--app-accent)]"
                  : "text-[var(--app-text-muted)]"
              }`}
            >
              <Icon
                className={`size-[18px] ${
                  id === "send" && isRtl ? "-scale-x-100" : ""
                }`}
                strokeWidth={1.75}
              />
              <span>{label}</span>
            </button>
          );
        })}
      </nav>

      {/* Main Content */}
      <main className="flex-1 w-full max-w-[1120px] mx-auto px-4 sm:px-5 py-6 flex flex-col gap-6">
        {!webCryptoOk && (
          <section className="rounded-xl border border-[var(--app-error-border)] bg-[var(--app-error-bg)] p-6 text-center">
            <p className="text-sm font-semibold text-[var(--app-error-text)]">
              {t.webCryptoNotSupported}
            </p>
          </section>
        )}

        {/* ═══════════════════════ TAB 1: RECEIVE ═══════════════════════ */}
        {activeTab === "receive" && (
          <>
            <section className="rounded-xl border border-[var(--app-border)] bg-[var(--app-card)] p-6 flex flex-col items-center text-center gap-4">
              <div className="size-16 rounded-2xl bg-[var(--app-secondary-bg)] flex items-center justify-center">
                <Wifi
                  className="size-8 text-[var(--app-accent)]"
                  strokeWidth={1.75}
                />
              </div>

              <div>
                <p className="text-xs font-semibold text-[var(--app-text-muted)]">
                  {t.receiveTab.yourDevice}
                </p>
                <h1 className="text-2xl font-bold text-[var(--app-text)] mt-1">
                  <bdi>{client?.alias || settings.alias}</bdi>
                </h1>
                <div className="flex flex-wrap items-center justify-center gap-2 mt-2">
                  <span className="text-xs font-semibold px-2.5 py-1 rounded-md border border-[var(--app-border)] bg-[var(--app-bg)] text-[var(--app-text-muted)]">
                    <bdi>{settings.deviceModel}</bdi>
                  </span>
                  <span className="text-xs font-mono font-semibold px-2.5 py-1 rounded-md border border-[var(--app-border)] bg-[var(--app-secondary-bg)] text-[var(--app-accent)]">
                    <bdi>WebRTC v{protocolVersion}</bdi>
                  </span>
                  <span className="text-xs font-semibold px-2.5 py-1 rounded-md border border-[var(--app-border)] bg-[var(--app-bg)] text-[var(--app-text-muted)] inline-flex items-center gap-1.5">
                    <ShieldCheck
                      className="size-3.5 text-[var(--app-accent)]"
                      strokeWidth={1.75}
                    />
                    <span>{t.receiveTab.encryptedValue}</span>
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setAliasDraft(settings.alias);
                    setAliasModalOpen(true);
                  }}
                  className="h-10 px-4 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] hover:bg-[var(--app-secondary-bg)] hover:border-[var(--app-accent)] text-xs font-semibold flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <Pencil
                    className="size-4 text-[var(--app-accent)]"
                    strokeWidth={1.75}
                  />
                  <span>{t.editAlias}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setPinDraft(settings.pin);
                    setPinModalOpen(true);
                  }}
                  className="h-10 px-4 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] hover:bg-[var(--app-secondary-bg)] hover:border-[var(--app-accent)] text-xs font-semibold flex items-center gap-2 transition-colors cursor-pointer"
                >
                  {settings.requirePin && settings.pin ? (
                    <Lock
                      className="size-4 text-[var(--app-accent)]"
                      strokeWidth={1.75}
                    />
                  ) : (
                    <KeyRound
                      className="size-4 text-[var(--app-text-muted)]"
                      strokeWidth={1.75}
                    />
                  )}
                  <span>
                    {t.pinLabel}:{" "}
                    <strong className="font-bold tabular-nums text-[var(--app-accent)]">
                      <bdi>
                        {settings.requirePin && settings.pin
                          ? settings.pin
                          : t.pinNone}
                      </bdi>
                    </strong>
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setHistoryOpen(true)}
                  className="h-10 px-4 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] hover:bg-[var(--app-secondary-bg)] hover:border-[var(--app-accent)] text-xs font-semibold flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <History
                    className="size-4 text-[var(--app-accent)]"
                    strokeWidth={1.75}
                  />
                  <span>{t.receiveTab.historyBtn}</span>
                </button>
              </div>

              {/* Quick Save Segmented Control (matching LocalSend Receive Tab) */}
              <div className="w-full max-w-md pt-4 border-t border-[var(--app-border)] flex flex-col items-center gap-2">
                <span className="text-xs font-bold text-[var(--app-text)]">
                  {t.receiveTab.quickSave}
                </span>
                <div className="w-full grid grid-cols-3 gap-1 p-1 rounded-xl border border-[var(--app-border)] bg-[var(--app-bg)]">
                  {(
                    [
                      { id: "off", label: t.receiveTab.quickSaveOff },
                      {
                        id: "favorites",
                        label: t.receiveTab.quickSaveFavorites,
                      },
                      { id: "on", label: t.receiveTab.quickSaveOn },
                    ] as const
                  ).map((opt) => {
                    const active = settings.quickSave === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() =>
                          updateSetting("quickSave", opt.id as QuickSaveMode)
                        }
                        className={`h-9 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                          active
                            ? "bg-[var(--app-primary-bg)] text-white"
                            : "text-[var(--app-text-muted)] hover:text-[var(--app-text)]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
                <p className="text-xs text-[var(--app-text-muted)] leading-6">
                  {t.receiveTab.quickSaveHint}
                </p>
              </div>
            </section>

            <section className="rounded-xl border border-[var(--app-border)] bg-[var(--app-card)] p-6 flex items-center gap-4">
              <div className="size-11 rounded-xl bg-[var(--app-secondary-bg)] flex items-center justify-center shrink-0">
                <Radio
                  className="size-5 text-[var(--app-accent)]"
                  strokeWidth={1.75}
                />
              </div>
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-[var(--app-text)]">
                  {connected
                    ? t.receiveTab.waitingTitle
                    : reconnecting
                      ? t.reconnecting
                      : t.connecting}
                </h2>
                <p className="text-xs text-[var(--app-text-muted)] mt-1 leading-6">
                  {t.receiveTab.waitingDesc}
                </p>
              </div>
            </section>

            <LocalSendBanner locale={locale} />
          </>
        )}

        {/* ═══════════════════════ TAB 2: SEND ═══════════════════════ */}
        {activeTab === "send" && (
          <>
            {/* Selection Tray (File / Folder / Media / Text / Paste) */}
            <section className="rounded-xl border border-[var(--app-border)] bg-[var(--app-card)] p-5 flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-[var(--app-text)]">
                  {t.sendTab.selectionTitle}
                </h2>
                {queuedFiles.length > 0 && (
                  <div className="flex items-center gap-3 text-xs">
                    <span className="text-[var(--app-text-muted)] font-semibold">
                      {t.sendTab.filesCount}:{" "}
                      <strong className="text-[var(--app-text)] tabular-nums">
                        {queuedFiles.length}
                      </strong>{" "}
                      • {t.sendTab.totalSize}:{" "}
                      <strong className="text-[var(--app-accent)] font-mono tabular-nums">
                        <bdi dir="ltr">{formatBytes(queuedTotalBytes)}</bdi>
                      </strong>
                    </span>
                    <button
                      type="button"
                      onClick={() => setQueuedFiles([])}
                      className="text-red-500 hover:underline font-bold flex items-center gap-1 cursor-pointer"
                    >
                      <Trash2 className="size-3.5" strokeWidth={1.75} />
                      <span>{t.sendTab.clearSelection}</span>
                    </button>
                  </div>
                )}
              </div>

              {/* 5 Picker Buttons (matching LocalSend Send Tab) */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    directTargetRef.current = null;
                    fileInputRef.current?.click();
                  }}
                  className="h-11 px-3 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] hover:bg-[var(--app-secondary-bg)] hover:border-[var(--app-accent)] text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <FilePlus2
                    className="size-4 text-[var(--app-accent)] shrink-0"
                    strokeWidth={1.75}
                  />
                  <span>{t.sendTab.pickerFile}</span>
                </button>

                <button
                  type="button"
                  onClick={() => folderInputRef.current?.click()}
                  className="h-11 px-3 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] hover:bg-[var(--app-secondary-bg)] hover:border-[var(--app-accent)] text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <FolderUp
                    className="size-4 text-[var(--app-accent)] shrink-0"
                    strokeWidth={1.75}
                  />
                  <span>{t.sendTab.pickerFolder}</span>
                </button>

                <button
                  type="button"
                  onClick={() => mediaInputRef.current?.click()}
                  className="h-11 px-3 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] hover:bg-[var(--app-secondary-bg)] hover:border-[var(--app-accent)] text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <Image
                    className="size-4 text-[var(--app-accent)] shrink-0"
                    strokeWidth={1.75}
                  />
                  <span>{t.sendTab.pickerMedia}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setTextDraft("");
                    setTextModalTarget(null);
                    setTextModalOpen(true);
                  }}
                  className="h-11 px-3 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] hover:bg-[var(--app-secondary-bg)] hover:border-[var(--app-accent)] text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <FileText
                    className="size-4 text-[var(--app-accent)] shrink-0"
                    strokeWidth={1.75}
                  />
                  <span>{t.sendTab.pickerText}</span>
                </button>

                <button
                  type="button"
                  onClick={() => void handlePasteClipboard()}
                  className="col-span-2 sm:col-span-1 h-11 px-3 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] hover:bg-[var(--app-secondary-bg)] hover:border-[var(--app-accent)] text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <ClipboardPaste
                    className="size-4 text-[var(--app-accent)] shrink-0"
                    strokeWidth={1.75}
                  />
                  <span>{t.sendTab.pickerClipboard}</span>
                </button>
              </div>

              {clipboardNotice && (
                <p className="text-xs text-amber-600 dark:text-amber-400 font-semibold">
                  {clipboardNotice}
                </p>
              )}

              {/* Queued Files List */}
              {queuedFiles.length === 0 ? (
                <p className="text-xs text-[var(--app-text-muted)]">
                  {t.sendTab.emptySelection}
                </p>
              ) : (
                <div className="max-h-44 overflow-y-auto flex flex-col gap-1.5 pe-1">
                  {queuedFiles.map((file, idx) => {
                    const label =
                      file.webkitRelativePath &&
                      file.webkitRelativePath.length > 0
                        ? file.webkitRelativePath
                        : file.name;
                    return (
                      <div
                        key={`${label}-${idx}`}
                        className="px-3 py-2 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] flex items-center justify-between gap-3 text-xs"
                      >
                        <span className="font-semibold truncate">
                          <bdi>{label}</bdi>
                        </span>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="font-mono tabular-nums text-[var(--app-text-muted)]">
                            <bdi dir="ltr">{formatBytes(file.size)}</bdi>
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setQueuedFiles((prev) =>
                                prev.filter((_, i) => i !== idx),
                              )
                            }
                            aria-label="Remove item"
                            className="size-6 rounded flex items-center justify-center text-[var(--app-text-muted)] hover:text-red-500 cursor-pointer"
                          >
                            <X className="size-3.5" strokeWidth={1.75} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Send Mode Bar (Single vs Multiple recipients) */}
              <div className="pt-3 border-t border-[var(--app-border)] flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold text-[var(--app-text-muted)]">
                    {t.sendTab.sendMode}:
                  </span>
                  <div className="inline-flex p-0.5 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)]">
                    {(
                      [
                        { id: "single", label: t.sendTab.modeSingle },
                        { id: "multiple", label: t.sendTab.modeMultiple },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setSendMode(m.id)}
                        className={`h-8 px-3 rounded-md text-xs font-bold transition-colors cursor-pointer ${
                          sendMode === m.id
                            ? "bg-[var(--app-primary-bg)] text-white"
                            : "text-[var(--app-text-muted)] hover:text-[var(--app-text)]"
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>

                {sendMode === "multiple" &&
                  queuedFiles.length > 0 &&
                  peers.length > 1 && (
                    <button
                      type="button"
                      onClick={() => void handleSendToAllPeers()}
                      className="h-9 px-3.5 rounded-lg bg-[var(--app-primary-bg)] hover:bg-[var(--app-primary-hover)] text-white text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <Send
                        className={`size-3.5 ${isRtl ? "-scale-x-100" : ""}`}
                        strokeWidth={1.75}
                      />
                      <span>{t.sendTab.sendToAll}</span>
                    </button>
                  )}
              </div>
              {sendMode === "multiple" && (
                <p className="text-xs text-[var(--app-text-muted)]">
                  {t.sendTab.modeMultipleHint}
                </p>
              )}
            </section>

            {/* Nearby Devices Section */}
            <section className="flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-bold text-[var(--app-text)]">
                    {t.sendTab.nearbyDevices}
                  </h2>
                  <span className="text-xs font-bold tabular-nums px-2 py-0.5 rounded-full bg-[var(--app-secondary-bg)] text-[var(--app-accent)]">
                    {peers.length}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={refreshDiscovery}
                  className="h-9 px-3 rounded-lg border border-[var(--app-border)] bg-[var(--app-card)] hover:bg-[var(--app-secondary-bg)] hover:border-[var(--app-accent)] text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <RefreshCw
                    className="size-3.5 text-[var(--app-accent)]"
                    strokeWidth={1.75}
                  />
                  <span>{t.sendTab.rescan}</span>
                </button>
              </div>

              {!connected ? (
                <div className="rounded-xl border border-[var(--app-border)] bg-[var(--app-card)] p-10 flex flex-col items-center justify-center text-center gap-3">
                  <div className="size-11 rounded-lg bg-[var(--app-secondary-bg)] flex items-center justify-center">
                    <Radio
                      className="size-5 text-[var(--app-accent)]"
                      strokeWidth={1.75}
                    />
                  </div>
                  <p className="text-sm font-bold">
                    {reconnecting ? t.reconnecting : t.connecting}
                  </p>
                </div>
              ) : sortedPeers.length === 0 ? (
                <div className="rounded-xl border border-[var(--app-border)] bg-[var(--app-card)] p-10 flex flex-col items-center justify-center text-center gap-2">
                  <div className="size-12 rounded-lg bg-[var(--app-secondary-bg)] flex items-center justify-center mb-1">
                    <Radio
                      className="size-6 text-[var(--app-accent)]"
                      strokeWidth={1.75}
                    />
                  </div>
                  <h3 className="text-base font-bold">{t.sendTab.emptyTitle}</h3>
                  <p className="text-xs sm:text-sm text-[var(--app-text-muted)] max-w-md leading-7">
                    {t.sendTab.emptyDeviceHint}
                  </p>
                  <p className="text-xs text-[var(--app-text-muted)]">
                    {t.sendTab.emptyLanHint}
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {sortedPeers.map((peer) => {
                    const fav = isPeerFavorite(peer);
                    return (
                      <article
                        key={peer.id}
                        className="rounded-xl border border-[var(--app-border)] hover:border-[var(--app-accent)] bg-[var(--app-card)] p-5 flex flex-col justify-between gap-4 transition-colors"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-start gap-3.5 min-w-0">
                            <div className="size-11 rounded-lg bg-[var(--app-secondary-bg)] flex items-center justify-center shrink-0">
                              <DeviceIcon type={peer.deviceType} />
                            </div>
                            <div className="min-w-0">
                              <h3 className="text-base font-bold text-[var(--app-text)] truncate">
                                <bdi>{peer.alias}</bdi>
                              </h3>
                              <div className="flex flex-wrap items-center gap-1.5 mt-1.5 text-xs">
                                <span className="px-2 py-0.5 rounded-md border border-[var(--app-border)] bg-[var(--app-bg)] text-[var(--app-text-muted)] font-medium">
                                  <bdi>{peer.deviceModel || "Unknown"}</bdi>
                                </span>
                                <span className="px-2 py-0.5 rounded-md border border-[var(--app-border)] bg-[var(--app-secondary-bg)] text-[var(--app-accent)] font-mono font-semibold">
                                  <bdi>WebRTC</bdi>
                                </span>
                              </div>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => togglePeerFavorite(peer)}
                            title={
                              fav ? t.sendTab.unfavorite : t.sendTab.favorite
                            }
                            aria-label={
                              fav ? t.sendTab.unfavorite : t.sendTab.favorite
                            }
                            className={`size-9 rounded-lg border flex items-center justify-center transition-colors cursor-pointer ${
                              fav
                                ? "border-amber-500/50 bg-amber-500/10 text-amber-500"
                                : "border-[var(--app-border)] bg-[var(--app-bg)] text-[var(--app-text-muted)] hover:text-[var(--app-accent)]"
                            }`}
                          >
                            <Star
                              className={`size-4 ${fav ? "fill-current" : ""}`}
                              strokeWidth={1.75}
                            />
                          </button>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-[var(--app-border)]">
                          {queuedFiles.length > 0 ? (
                            <button
                              type="button"
                              onClick={() =>
                                void sendFileArrayToPeer(
                                  queuedFiles,
                                  peer,
                                  sendMode === "single",
                                )
                              }
                              className="flex-1 h-10 px-4 rounded-lg bg-[var(--app-primary-bg)] hover:bg-[var(--app-primary-hover)] text-white text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
                            >
                              <Send
                                className={`size-4 shrink-0 ${
                                  isRtl ? "-scale-x-100" : ""
                                }`}
                                strokeWidth={1.75}
                              />
                              <span>
                                {t.sendTab.sendSelected} ({queuedFiles.length})
                              </span>
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  directTargetRef.current = peer.id;
                                  fileInputRef.current?.click();
                                }}
                                className="flex-1 h-10 px-3.5 rounded-lg bg-[var(--app-primary-bg)] hover:bg-[var(--app-primary-hover)] text-white text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
                              >
                                <Upload
                                  className="size-4 shrink-0"
                                  strokeWidth={1.75}
                                />
                                <span>{t.sendTab.quickSendFile}</span>
                              </button>

                              <button
                                type="button"
                                onClick={() => {
                                  setTextDraft("");
                                  setTextModalTarget(peer);
                                  setTextModalOpen(true);
                                }}
                                className="h-10 px-3.5 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] hover:bg-[var(--app-secondary-bg)] hover:border-[var(--app-accent)] text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
                              >
                                <FileText
                                  className="size-4 text-[var(--app-accent)] shrink-0"
                                  strokeWidth={1.75}
                                />
                                <span>{t.sendTab.quickSendText}</span>
                              </button>
                            </>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>

            <LocalSendBanner locale={locale} />
          </>
        )}

        {/* ═══════════════════════ TAB 3: SETTINGS ═══════════════════════ */}
        {activeTab === "settings" && (
          <div className="flex flex-col gap-5">
            {/* 1. General Settings */}
            <section className="rounded-xl border border-[var(--app-border)] bg-[var(--app-card)] p-5 flex flex-col gap-4">
              <h2 className="text-base font-bold text-[var(--app-text)] border-b border-[var(--app-border)] pb-2.5">
                {t.settingsTab.generalTitle}
              </h2>

              <SettingRow label={t.settingsTab.brightness}>
                <SettingsDropdown
                  label={t.settingsTab.brightness}
                  value={settings.brightness}
                  onChange={(value) => updateSetting("brightness", value)}
                  options={[
                    { value: "system", label: t.settingsTab.themeSystem },
                    { value: "dark", label: t.settingsTab.themeDark },
                    { value: "light", label: t.settingsTab.themeLight },
                  ]}
                />
              </SettingRow>

              <SettingRow label={t.settingsTab.colorMode}>
                <SettingsDropdown
                  label={t.settingsTab.colorMode}
                  value={settings.colorStyle}
                  onChange={(value) => updateSetting("colorStyle", value)}
                  options={[
                    { value: "royal-blue", label: t.settingsTab.colorRoyalBlue },
                    { value: "oled", label: t.settingsTab.colorOled },
                  ]}
                />
              </SettingRow>

              <SettingRow label={t.settingsTab.language}>
                <SettingsDropdown
                  label={t.settingsTab.language}
                  value={locale}
                  onChange={setLocale}
                  options={[
                    { value: "fa", label: "فارسی" },
                    { value: "en", label: "English" },
                  ]}
                />
              </SettingRow>

              <SettingRow label={t.settingsTab.animations}>
                <ToggleSwitch
                  checked={settings.animations}
                  onChange={(val) => updateSetting("animations", val)}
                />
              </SettingRow>
            </section>

            {/* 2. Receive Settings */}
            <section className="rounded-xl border border-[var(--app-border)] bg-[var(--app-card)] p-5 flex flex-col gap-4">
              <h2 className="text-base font-bold text-[var(--app-text)] border-b border-[var(--app-border)] pb-2.5">
                {t.settingsTab.receiveTitle}
              </h2>

              <SettingRow label={t.settingsTab.quickSave}>
                <SettingsDropdown
                  label={t.settingsTab.quickSave}
                  value={settings.quickSave}
                  onChange={(value) => updateSetting("quickSave", value)}
                  options={[
                    { value: "off", label: t.receiveTab.quickSaveOff },
                    { value: "favorites", label: t.receiveTab.quickSaveFavorites },
                    { value: "on", label: t.receiveTab.quickSaveOn },
                  ]}
                />
              </SettingRow>

              <SettingRow label={t.settingsTab.requirePin}>
                <div className="flex items-center gap-2">
                  {settings.requirePin && (
                    <input
                      type="text"
                      value={settings.pin}
                      onChange={(e) => updateSetting("pin", e.target.value)}
                      placeholder={t.settingsTab.pinPlaceholder}
                      dir="ltr"
                      className="h-10 w-32 px-3 rounded-lg border border-[var(--app-input-border)] bg-[var(--app-input-bg)] text-xs font-mono tabular-nums outline-none focus:border-[var(--app-accent)]"
                    />
                  )}
                  <ToggleSwitch
                    checked={settings.requirePin}
                    onChange={(val) => updateSetting("requirePin", val)}
                  />
                </div>
              </SettingRow>

              <SettingRow label={t.settingsTab.autoFinish}>
                <ToggleSwitch
                  checked={settings.autoFinish}
                  onChange={(val) => updateSetting("autoFinish", val)}
                />
              </SettingRow>

              {isDirectoryPickerSupported() && (
                <SettingRow label={t.settingsTab.saveDestination}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-[var(--app-text-muted)] font-mono">
                      <bdi>
                        {saveDirHandle
                          ? saveDirHandle.name
                          : t.settingsTab.defaultDownloads}
                      </bdi>
                    </span>
                    <button
                      type="button"
                      onClick={async () => {
                        const handle = await pickSaveDirectory();
                        if (handle) setSaveDirHandle(handle);
                      }}
                      className="h-9 px-3 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] hover:bg-[var(--app-secondary-bg)] text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                    >
                      <FolderOpen
                        className="size-3.5 text-[var(--app-accent)]"
                        strokeWidth={1.75}
                      />
                      <span>{t.settingsTab.chooseFolder}</span>
                    </button>
                    {saveDirHandle && (
                      <button
                        type="button"
                        onClick={() => setSaveDirHandle(null)}
                        className="h-9 px-2.5 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] text-xs text-[var(--app-text-muted)] cursor-pointer"
                      >
                        {t.settingsTab.resetFolder}
                      </button>
                    )}
                  </div>
                </SettingRow>
              )}

              <SettingRow label={t.settingsTab.saveToHistory}>
                <ToggleSwitch
                  checked={settings.saveToHistory}
                  onChange={(val) => updateSetting("saveToHistory", val)}
                />
              </SettingRow>

              <SettingRow label={t.settingsTab.verifyChecksums}>
                <ToggleSwitch
                  checked={settings.verifyChecksums}
                  onChange={(val) => updateSetting("verifyChecksums", val)}
                />
              </SettingRow>
            </section>

            {/* 3. Send Settings */}
            <section className="rounded-xl border border-[var(--app-border)] bg-[var(--app-card)] p-5 flex flex-col gap-4">
              <h2 className="text-base font-bold text-[var(--app-text)] border-b border-[var(--app-border)] pb-2.5">
                {t.settingsTab.sendTitle}
              </h2>

              <SettingRow label={t.settingsTab.defaultSendMode}>
                <SettingsDropdown
                  label={t.settingsTab.defaultSendMode}
                  value={settings.sendMode}
                  onChange={(value) => {
                    updateSetting("sendMode", value);
                    setSendMode(value);
                  }}
                  options={[
                    { value: "single", label: t.sendTab.modeSingle },
                    { value: "multiple", label: t.sendTab.modeMultiple },
                  ]}
                />
              </SettingRow>

              <SettingRow label={t.settingsTab.createChecksums}>
                <ToggleSwitch
                  checked={settings.createChecksums}
                  onChange={(val) => updateSetting("createChecksums", val)}
                />
              </SettingRow>
            </section>

            {/* 4. Network & Identity Settings */}
            <section className="rounded-xl border border-[var(--app-border)] bg-[var(--app-card)] p-5 flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--app-border)] pb-2.5">
                <h2 className="text-base font-bold text-[var(--app-text)]">
                  {t.settingsTab.networkTitle}
                </h2>
                <button
                  type="button"
                  onClick={refreshDiscovery}
                  className="h-9 px-3 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] hover:bg-[var(--app-secondary-bg)] text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw
                    className="size-3.5 text-[var(--app-accent)]"
                    strokeWidth={1.75}
                  />
                  <span>{t.settingsTab.restartConnection}</span>
                </button>
              </div>

              <SettingRow label={t.settingsTab.alias}>
                <div className="flex items-center gap-2 w-full sm:w-auto">
                  <input
                    type="text"
                    value={networkDraft.alias}
                    onChange={(e) =>
                      setNetworkDraft((p) => ({ ...p, alias: e.target.value }))
                    }
                    dir="auto"
                    className="flex-1 sm:w-52 h-10 px-3 rounded-lg border border-[var(--app-input-border)] bg-[var(--app-input-bg)] text-xs font-semibold outline-none focus:border-[var(--app-accent)]"
                  />
                  <button
                    type="button"
                    title={t.settingsTab.randomAlias}
                    onClick={() =>
                      setNetworkDraft((p) => ({
                        ...p,
                        alias: generateRandomAlias(),
                      }))
                    }
                    className="h-10 px-3 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] hover:bg-[var(--app-secondary-bg)] text-xs font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer"
                  >
                    <Dices
                      className="size-4 text-[var(--app-accent)]"
                      strokeWidth={1.75}
                    />
                  </button>
                </div>
              </SettingRow>

              <SettingRow label={t.settingsTab.deviceType}>
                <SettingsDropdown
                  label={t.settingsTab.deviceType}
                  value={networkDraft.deviceType}
                  onChange={(value) => setNetworkDraft((draft) => ({ ...draft, deviceType: value }))}
                  options={[
                    { value: PeerDeviceType.web, label: PeerDeviceType.web },
                    { value: PeerDeviceType.desktop, label: PeerDeviceType.desktop },
                    { value: PeerDeviceType.mobile, label: PeerDeviceType.mobile },
                    { value: PeerDeviceType.headless, label: PeerDeviceType.headless },
                    { value: PeerDeviceType.server, label: PeerDeviceType.server },
                  ]}
                />
              </SettingRow>

              <SettingRow label={t.settingsTab.deviceModel}>
                <div className="flex items-center gap-2 w-full sm:w-auto">
                  <input
                    type="text"
                    value={networkDraft.deviceModel}
                    onChange={(e) =>
                      setNetworkDraft((p) => ({
                        ...p,
                        deviceModel: e.target.value,
                      }))
                    }
                    dir="auto"
                    className="flex-1 sm:w-52 h-10 px-3 rounded-lg border border-[var(--app-input-border)] bg-[var(--app-input-bg)] text-xs font-semibold outline-none focus:border-[var(--app-accent)]"
                  />
                  <button
                    type="button"
                    title={t.settingsTab.useSystemModel}
                    onClick={() =>
                      setNetworkDraft((p) => ({
                        ...p,
                        deviceModel: getAgentInfoString(navigator.userAgent),
                      }))
                    }
                    className="h-10 px-3 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] hover:bg-[var(--app-secondary-bg)] text-xs font-semibold shrink-0 cursor-pointer"
                  >
                    <RotateCcw
                      className="size-4 text-[var(--app-accent)]"
                      strokeWidth={1.75}
                    />
                  </button>
                </div>
              </SettingRow>

              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold text-[var(--app-text-muted)]">
                    {t.settingsTab.signalingServer}
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      setNetworkDraft((p) => ({
                        ...p,
                        signalingUrl: "wss://public.localsend.org/v1/ws",
                      }))
                    }
                    className="text-xs font-semibold text-[var(--app-accent)] hover:underline cursor-pointer"
                  >
                    {t.settingsTab.resetDefault}
                  </button>
                </div>
                <input
                  type="url"
                  value={networkDraft.signalingUrl}
                  onChange={(e) =>
                    setNetworkDraft((p) => ({
                      ...p,
                      signalingUrl: e.target.value,
                    }))
                  }
                  dir="ltr"
                  className="h-10 px-3 rounded-lg border border-[var(--app-input-border)] bg-[var(--app-input-bg)] text-xs font-mono outline-none focus:border-[var(--app-accent)]"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold text-[var(--app-text-muted)]">
                    {t.settingsTab.stunServers}
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      setNetworkDraft((p) => ({
                        ...p,
                        stunUrl: defaultStun[0],
                      }))
                    }
                    className="text-xs font-semibold text-[var(--app-accent)] hover:underline cursor-pointer"
                  >
                    {t.settingsTab.resetDefault}
                  </button>
                </div>
                <input
                  type="text"
                  value={networkDraft.stunUrl}
                  onChange={(e) =>
                    setNetworkDraft((p) => ({ ...p, stunUrl: e.target.value }))
                  }
                  dir="ltr"
                  className="h-10 px-3 rounded-lg border border-[var(--app-input-border)] bg-[var(--app-input-bg)] text-xs font-mono outline-none focus:border-[var(--app-accent)]"
                />
              </div>

              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  onClick={handleApplyNetworkSettings}
                  className="h-10 px-5 rounded-lg bg-[var(--app-primary-bg)] hover:bg-[var(--app-primary-hover)] text-white text-xs font-bold transition-colors cursor-pointer"
                >
                  {t.settingsTab.applyNetwork}
                </button>
              </div>
            </section>

            {/* 5. LocalSend Download Banner & Reset */}
            <LocalSendBanner locale={locale} />

            <div className="flex justify-end">
              <button
                type="button"
                onClick={handleResetAllSettings}
                className="h-10 px-4 rounded-lg border border-[var(--app-error-border)] bg-[var(--app-error-bg)] text-[var(--app-error-text)] text-xs font-bold flex items-center gap-2 cursor-pointer"
              >
                <RotateCcw className="size-4" strokeWidth={1.75} />
                <span>{t.settingsTab.resetAllSettings}</span>
              </button>
            </div>
          </div>
        )}
      </main>

      {/* Modal: Quick Edit Alias */}
      {aliasModalOpen && (
        <ModalShell
          title={t.editAlias}
          onClose={() => setAliasModalOpen(false)}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSaveQuickAlias();
            }}
            className="flex flex-col gap-4"
          >
            <div className="flex gap-2">
              <input
                type="text"
                autoFocus
                value={aliasDraft}
                onChange={(e) => setAliasDraft(e.target.value)}
                placeholder={t.aliasPlaceholder}
                dir="auto"
                className="flex-1 h-11 px-3 rounded-lg border border-[var(--app-input-border)] bg-[var(--app-input-bg)] text-sm outline-none focus:border-[var(--app-accent)]"
              />
              <button
                type="button"
                onClick={() => setAliasDraft(generateRandomAlias())}
                title={t.settingsTab.randomAlias}
                className="size-11 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] hover:bg-[var(--app-secondary-bg)] flex items-center justify-center shrink-0 cursor-pointer"
              >
                <Dices
                  className="size-4 text-[var(--app-accent)]"
                  strokeWidth={1.75}
                />
              </button>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAliasModalOpen(false)}
                className="h-10 px-4 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] hover:bg-[var(--app-secondary-bg)] text-xs font-semibold cursor-pointer"
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                className="h-10 px-4 rounded-lg bg-[var(--app-primary-bg)] hover:bg-[var(--app-primary-hover)] text-white text-xs font-bold cursor-pointer"
              >
                {t.save}
              </button>
            </div>
          </form>
        </ModalShell>
      )}

      {/* Modal: Quick Edit PIN */}
      {pinModalOpen && (
        <ModalShell title={t.editPin} onClose={() => setPinModalOpen(false)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSaveQuickPin();
            }}
            className="flex flex-col gap-4"
          >
            <input
              type="text"
              autoFocus
              value={pinDraft}
              onChange={(e) => setPinDraft(e.target.value)}
              placeholder={t.settingsTab.pinPlaceholder}
              dir="ltr"
              className="h-11 px-3 rounded-lg border border-[var(--app-input-border)] bg-[var(--app-input-bg)] text-sm font-mono tabular-nums text-start outline-none focus:border-[var(--app-accent)]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPinModalOpen(false)}
                className="h-10 px-4 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] hover:bg-[var(--app-secondary-bg)] text-xs font-semibold cursor-pointer"
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                className="h-10 px-4 rounded-lg bg-[var(--app-primary-bg)] hover:bg-[var(--app-primary-hover)] text-white text-xs font-bold cursor-pointer"
              >
                {t.save}
              </button>
            </div>
          </form>
        </ModalShell>
      )}

      {/* Modal: Text Input (Queue or Immediate Send) */}
      {textModalOpen && (
        <ModalShell
          title={
            textModalTarget
              ? `${t.textMessageTitle} — ${textModalTarget.alias}`
              : t.textMessageTitle
          }
          onClose={() => {
            setTextModalOpen(false);
            setTextModalTarget(null);
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSubmitTextModal();
            }}
            className="flex flex-col gap-4"
          >
            <textarea
              rows={5}
              autoFocus
              value={textDraft}
              onChange={(e) => setTextDraft(e.target.value)}
              placeholder={t.textMessagePlaceholder}
              dir="auto"
              className="p-3 rounded-lg border border-[var(--app-input-border)] bg-[var(--app-input-bg)] text-sm outline-none focus:border-[var(--app-accent)] resize-y leading-7"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setTextModalOpen(false);
                  setTextModalTarget(null);
                }}
                className="h-10 px-4 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] hover:bg-[var(--app-secondary-bg)] text-xs font-semibold cursor-pointer"
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                disabled={!textDraft.trim()}
                className="h-10 px-4 rounded-lg bg-[var(--app-primary-bg)] hover:bg-[var(--app-primary-hover)] disabled:opacity-45 text-white text-xs font-bold flex items-center gap-2 cursor-pointer"
              >
                <Send
                  className={`size-4 ${isRtl ? "-scale-x-100" : ""}`}
                  strokeWidth={1.75}
                />
                <span>
                  {textModalTarget ? t.sendNow : t.addToSelection}
                </span>
              </button>
            </div>
          </form>
        </ModalShell>
      )}

      {/* Modal: History */}
      {historyOpen && (
        <ModalShell
          title={t.history.title}
          onClose={() => setHistoryOpen(false)}
        >
          <div className="flex flex-col gap-3">
            {history.length === 0 ? (
              <p className="text-xs text-[var(--app-text-muted)] py-6 text-center">
                {t.history.empty}
              </p>
            ) : (
              <>
                <div className="max-h-72 overflow-y-auto flex flex-col gap-2 pe-1">
                  {history.map((item) => (
                    <div
                      key={item.id}
                      className="p-3 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="font-bold truncate">
                          <bdi>{item.fileName}</bdi>
                        </p>
                        <p className="text-[11px] text-[var(--app-text-muted)] mt-0.5">
                          {item.direction === "sent"
                            ? t.history.sentTo
                            : t.history.receivedFrom}{" "}
                          <strong>
                            <bdi>{item.peerAlias}</bdi>
                          </strong>{" "}
                          •{" "}
                          <bdi dir="ltr">{formatBytes(item.size)}</bdi>
                        </p>
                      </div>
                      {item.textPreview && (
                        <button
                          type="button"
                          onClick={() => {
                            setHistoryOpen(false);
                            setReceivedText({
                              text: item.textPreview!,
                              fileName: item.fileName,
                            });
                          }}
                          className="h-8 px-2.5 rounded-md border border-[var(--app-border)] bg-[var(--app-card)] hover:border-[var(--app-accent)] text-[11px] font-semibold shrink-0 cursor-pointer"
                        >
                          {t.history.viewText}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setHistory([]);
                      saveHistory([]);
                    }}
                    className="h-9 px-3 rounded-lg border border-[var(--app-error-border)] bg-[var(--app-error-bg)] text-[var(--app-error-text)] text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Trash2 className="size-3.5" strokeWidth={1.75} />
                    <span>{t.history.clearAll}</span>
                  </button>
                </div>
              </>
            )}
          </div>
        </ModalShell>
      )}

      {/* Modal: Dropped files choice */}
      {droppedFiles && (
        <ModalShell
          title={t.selectDeviceForDrop}
          onClose={() => setDroppedFiles(null)}
        >
          <div className="flex flex-col gap-2">
            {sortedPeers.map((peer) => (
              <button
                key={peer.id}
                type="button"
                onClick={() => {
                  const files = droppedFiles;
                  setDroppedFiles(null);
                  void sendFileArrayToPeer(files, peer, false);
                }}
                className="p-3 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] hover:bg-[var(--app-secondary-bg)] hover:border-[var(--app-accent)] flex items-center gap-3 text-start cursor-pointer"
              >
                <DeviceIcon type={peer.deviceType} />
                <span className="text-sm font-bold">
                  <bdi>{peer.alias}</bdi>
                </span>
              </button>
            ))}

            <button
              type="button"
              onClick={() => {
                const files = droppedFiles;
                setDroppedFiles(null);
                addFilesToQueue(files);
              }}
              className="mt-1 h-10 px-4 rounded-lg border border-[var(--app-border)] bg-[var(--app-secondary-bg)] text-[var(--app-accent)] text-xs font-bold cursor-pointer"
            >
              {t.addToQueueInstead}
            </button>
          </div>
        </ModalShell>
      )}

      {/* Modal: Remote PIN Prompt */}
      {pinPrompt && (
        <ModalShell
          title={t.enterPinTitle}
          onClose={() => {
            pinPrompt.resolve(null);
            setPinPrompt(null);
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const val = pinPromptInput.trim();
              pinPrompt.resolve(val || null);
              setPinPrompt(null);
            }}
            className="flex flex-col gap-4"
          >
            <p className="text-xs text-[var(--app-text-muted)]">
              {t.enterPinDesc}
            </p>
            <input
              type="password"
              autoFocus
              value={pinPromptInput}
              onChange={(e) => setPinPromptInput(e.target.value)}
              dir="ltr"
              className="h-11 px-3 rounded-lg border border-[var(--app-input-border)] bg-[var(--app-input-bg)] text-sm font-mono outline-none focus:border-[var(--app-accent)]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  pinPrompt.resolve(null);
                  setPinPrompt(null);
                }}
                className="h-10 px-4 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] text-xs font-semibold cursor-pointer"
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                className="h-10 px-4 rounded-lg bg-[var(--app-primary-bg)] hover:bg-[var(--app-primary-hover)] text-white text-xs font-bold cursor-pointer"
              >
                {t.confirm}
              </button>
            </div>
          </form>
        </ModalShell>
      )}

      {/* Modal: Incoming File Selection */}
      {incomingPrompt && (
        <ModalShell
          title={t.incomingTitle}
          onClose={() => {
            incomingPrompt.resolve([]);
            setIncomingPrompt(null);
          }}
        >
          <div className="flex flex-col gap-4">
            <div className="flex items-center justify-between text-xs text-[var(--app-text-muted)]">
              <span>
                {t.incomingFrom}{" "}
                <strong className="text-[var(--app-text)]">
                  <bdi>{incomingPrompt.peer.alias}</bdi>
                </strong>
              </span>
              <button
                type="button"
                onClick={() => {
                  if (
                    selectedIncomingIds.length === incomingPrompt.files.length
                  ) {
                    setSelectedIncomingIds([]);
                  } else {
                    setSelectedIncomingIds(
                      incomingPrompt.files.map((f) => f.id),
                    );
                  }
                }}
                className="font-semibold text-[var(--app-accent)] hover:underline cursor-pointer"
              >
                {t.selectAll}
              </button>
            </div>

            <div className="max-h-64 overflow-y-auto flex flex-col gap-2 pe-1">
              {incomingPrompt.files.map((file) => {
                const checked = selectedIncomingIds.includes(file.id);
                return (
                  <label
                    key={file.id}
                    className="p-2.5 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] flex items-center justify-between gap-3 cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {
                          setSelectedIncomingIds((prev) =>
                            checked
                              ? prev.filter((id) => id !== file.id)
                              : [...prev, file.id],
                          );
                        }}
                        className="accent-[var(--app-primary-bg)] size-4 shrink-0"
                      />
                      <span className="text-xs font-semibold truncate">
                        <bdi>{file.fileName}</bdi>
                      </span>
                    </div>
                    <span className="text-xs font-mono tabular-nums text-[var(--app-text-muted)] shrink-0">
                      <bdi dir="ltr">{formatBytes(file.size)}</bdi>
                    </span>
                  </label>
                );
              })}
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  incomingPrompt.resolve([]);
                  setIncomingPrompt(null);
                }}
                className="h-10 px-4 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] text-xs font-semibold cursor-pointer"
              >
                {t.decline}
              </button>
              <button
                type="button"
                disabled={selectedIncomingIds.length === 0}
                onClick={() => {
                  const chosen = selectedIncomingIds;
                  incomingPrompt.resolve(chosen);
                  setIncomingPrompt(null);
                }}
                className="h-10 px-4 rounded-lg bg-[var(--app-primary-bg)] hover:bg-[var(--app-primary-hover)] disabled:opacity-45 text-white text-xs font-bold flex items-center gap-2 cursor-pointer"
              >
                <Download className="size-4" strokeWidth={1.75} />
                <span>{t.acceptSelected}</span>
              </button>
            </div>
          </div>
        </ModalShell>
      )}

      {/* Modal: Transfer Session Progress */}
      {sessionMode !== "idle" && (
        <ModalShell
          title={
            sessionMode === "sending"
              ? t.sendingTitle
              : sessionMode === "receiving"
                ? t.receivingTitle
                : sessionMode === "failed"
                  ? t.transferFailed
                  : t.finishedTitle
          }
          onClose={
            sessionMode === "done" || sessionMode === "failed"
              ? () => setSessionMode("idle")
              : undefined
          }
        >
          <div className="flex flex-col gap-4">
            {sessionMode === "sending" && transferStage !== "sending" && (
              <p role="status" className="text-sm text-[var(--app-text-muted)]">
                {t.transferStages[transferStage]}
              </p>
            )}
            {sessionMode === "failed" && (
              <p role="alert" className="text-sm text-[var(--app-error-text)]">
                {t.transferErrors[failedStage]}
              </p>
            )}
            <div>
              <div className="flex items-center justify-between text-xs mb-1.5">
                <span className="font-semibold text-[var(--app-text-muted)]">
                  {t.totalProgress}
                </span>
                <span className="font-mono tabular-nums font-semibold text-[var(--app-text)]">
                  <bdi dir="ltr">
                    {formatBytes(progressTotals.curr)} /{" "}
                    {formatBytes(progressTotals.total)}
                  </bdi>
                </span>
              </div>
              <div className="w-full h-2 rounded-full bg-[var(--app-secondary-bg)] overflow-hidden">
                <div
                  className="h-full bg-[var(--app-primary-bg)] rounded-full"
                  style={{
                    width: `${Math.round(progressTotals.ratio * 100)}%`,
                  }}
                />
              </div>
            </div>

            <div className="flex flex-col gap-2 max-h-64 overflow-y-auto pe-1">
              {progressTotals.items.map((item) => {
                const pct =
                  item.total > 0
                    ? Math.min(100, Math.round((item.curr / item.total) * 100))
                    : 100;
                return (
                  <div
                    key={item.id}
                    className="p-2.5 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] flex flex-col gap-1.5"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold truncate">
                        <bdi>{item.name}</bdi>
                      </span>
                      <span className="font-mono tabular-nums text-[var(--app-text-muted)] shrink-0">
                        <bdi dir="ltr">{formatBytes(item.total)}</bdi>
                      </span>
                    </div>
                    <div className="w-full h-1.5 rounded-full bg-[var(--app-secondary-bg)] overflow-hidden">
                      <div
                        className={`h-full rounded-full ${
                          item.state === "error"
                            ? "bg-red-500"
                            : item.state === "skipped"
                              ? "bg-slate-400"
                              : "bg-[var(--app-primary-bg)]"
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    {item.error && (
                      <span className="text-[11px] text-red-500 font-semibold">
                        {item.error}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>

            {sessionMode !== "receiving" && (
              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  onClick={() => {
                    if (sessionMode === "sending") sendControllerRef.current?.abort();
                    else setSessionMode("idle");
                  }}
                  className="h-10 px-4 rounded-lg bg-[var(--app-primary-bg)] hover:bg-[var(--app-primary-hover)] text-white text-xs font-bold cursor-pointer"
                >
                  {sessionMode === "sending" ? t.cancel : t.close}
                </button>
              </div>
            )}
          </div>
        </ModalShell>
      )}

      {/* Modal: Received Text Message */}
      {receivedText && (
        <ModalShell
          title={t.receivedTextTitle}
          onClose={() => setReceivedText(null)}
        >
          <div className="flex flex-col gap-4">
            <pre
              dir="auto"
              className="p-3 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] text-sm whitespace-pre-wrap break-words max-h-64 overflow-y-auto font-sans leading-7"
            >
              {receivedText.text}
            </pre>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  saveFileFromBytes(
                    new Blob([receivedText.text], { type: "text/plain" }),
                    receivedText.fileName,
                  );
                }}
                className="h-10 px-3.5 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] hover:bg-[var(--app-secondary-bg)] text-xs font-semibold flex items-center gap-2 cursor-pointer"
              >
                <Download
                  className="size-4 text-[var(--app-accent)]"
                  strokeWidth={1.75}
                />
                <span>{t.downloadAsTxt}</span>
              </button>
              <button
                type="button"
                onClick={async () => {
                  await navigator.clipboard.writeText(receivedText.text);
                  setCopiedText(true);
                  setTimeout(() => setCopiedText(false), 1800);
                }}
                className="h-10 px-3.5 rounded-lg bg-[var(--app-primary-bg)] hover:bg-[var(--app-primary-hover)] text-white text-xs font-bold flex items-center gap-2 cursor-pointer"
              >
                {copiedText ? (
                  <Check className="size-4" strokeWidth={1.75} />
                ) : (
                  <Copy className="size-4" strokeWidth={1.75} />
                )}
                <span>{copiedText ? t.copied : t.copy}</span>
              </button>
            </div>
          </div>
        </ModalShell>
      )}
    </div>
  );
}

function SettingRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
      <span className="text-xs sm:text-sm font-semibold text-[var(--app-text)]">
        {label}
      </span>
      <div className="flex items-center justify-end">{children}</div>
    </div>
  );
}

function ToggleSwitch({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`w-11 h-6 rounded-full p-0.5 transition-colors flex items-center cursor-pointer ${
        checked
          ? "bg-[var(--app-primary-bg)] justify-end"
          : "bg-[var(--app-border)] justify-start"
      }`}
    >
      <span className="size-5 rounded-full bg-white block" />
    </button>
  );
}

function ModalShell({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose?: () => void;
  children: React.ReactNode;
}) {
  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-md rounded-xl border border-[var(--app-border)] bg-[var(--app-menu)] p-5 shadow-xl flex flex-col gap-4 text-[var(--app-text)]">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-base font-bold">
            <bdi>{title}</bdi>
          </h3>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="size-8 rounded-lg flex items-center justify-center text-[var(--app-text-muted)] hover:bg-[var(--app-secondary-bg)] hover:text-[var(--app-accent)] transition-colors cursor-pointer"
            >
              <X className="size-4" strokeWidth={1.75} />
            </button>
          )}
        </div>
        {children}
      </div>
    </div>
  );
}

export default App;
