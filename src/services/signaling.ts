import { encodeStringToBase64 } from "../utils/base64.ts";

export const DEFAULT_SIGNALING_URL =
  import.meta.env?.VITE_SIGNALING_URL || "wss://public.localsend.org/v1/ws";

export const PeerDeviceType = {
  mobile: "MOBILE",
  desktop: "DESKTOP",
  web: "WEB",
  headless: "HEADLESS",
  server: "SERVER",
} as const;

export type PeerDeviceType =
  (typeof PeerDeviceType)[keyof typeof PeerDeviceType];

export type ClientInfoWithoutId = {
  alias: string;
  version: string;
  deviceModel?: string;
  deviceType?: PeerDeviceType | string;
  token: string;
};

export type ClientInfo = ClientInfoWithoutId & { id: string };

export type HelloMessage = {
  type: "HELLO";
  client: ClientInfo;
  peers: ClientInfo[];
};

export type JoinMessage = {
  type: "JOIN";
  peer: ClientInfo;
};

export type UpdateMessage = {
  type: "UPDATE";
  peer: ClientInfo;
};

export type LeftMessage = {
  type: "LEFT";
  peerId: string;
};

export type WsServerSdpMessage = {
  peer: ClientInfo;
  sessionId: string;
  sdp: string;
};

export type OfferMessage = WsServerSdpMessage & { type: "OFFER" };
export type AnswerMessage = WsServerSdpMessage & { type: "ANSWER" };

export type ErrorMessage = {
  type: "ERROR";
  code: number;
};

export type WsServerMessage =
  | HelloMessage
  | JoinMessage
  | LeftMessage
  | UpdateMessage
  | OfferMessage
  | AnswerMessage
  | ErrorMessage;

export type WsClientUpdateMessage = {
  type: "UPDATE";
  info: ClientInfoWithoutId;
};

export type WsClientSdpMessage = {
  type: "OFFER" | "ANSWER";
  sessionId: string;
  target: string;
  sdp: string;
};

export type WsClientMessage = WsClientUpdateMessage | WsClientSdpMessage;

type OnMessageCallback = (message: WsServerMessage) => void;

export class SignalingConnection {
  private _socket: WebSocket;
  private readonly _answers = new Map<string, (message: AnswerMessage) => void>();

  private constructor(socket: WebSocket) {
    this._socket = socket;
  }

  public static async connect({
    url,
    info,
    onMessage,
    generateNewInfo,
    onClose,
    signal,
  }: {
    url: string;
    info: ClientInfoWithoutId;
    onMessage: OnMessageCallback;
    generateNewInfo: () => Promise<ClientInfoWithoutId>;
    onClose: () => void;
    signal: AbortSignal;
  }): Promise<SignalingConnection> {
    signal.throwIfAborted();
    const endpoint = new URL(url);
    endpoint.searchParams.set("d", encodeStringToBase64(JSON.stringify(info)));
    const socket = new WebSocket(endpoint);
    const abort = () => socket.close();
    signal.addEventListener("abort", abort, { once: true });
    socket.addEventListener("close", () => {
      signal.removeEventListener("abort", abort);
    }, { once: true });

    const instance = new SignalingConnection(socket);

    socket.onmessage = (event) => {
      if (!event.data) return;
      let message: WsServerMessage;
      try {
        message = JSON.parse(event.data) as WsServerMessage;
      } catch {
        return;
      }
      if (!message || typeof message.type !== "string") return;
      if (message.type === "ANSWER") {
        instance._answers.get(message.sessionId)?.(message);
      }
      onMessage(message);
    };

    await new Promise<void>((resolve, reject) => {
      // A socket that opens without a HELLO has not joined discovery.
      const timeout = setTimeout(() => socket.close(), 15000);
      socket.addEventListener("close", () => {
        clearTimeout(timeout);
        reject(new Error("Signaling closed before opening"));
      }, { once: true });
      socket.onopen = () => resolve();
      socket.addEventListener("message", function confirmHello(event) {
        try {
          if (JSON.parse(event.data)?.type !== "HELLO") return;
          clearTimeout(timeout);
          socket.removeEventListener("message", confirmHello);
        } catch {
          // Ignore frames that are not signaling messages.
        }
      });
    });

    const pingInterval = setInterval(() => {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send("");
      }
    }, 120 * 1000);

    const fingerprintInterval = setInterval(
      async () => {
        if (socket.readyState === WebSocket.OPEN) {
          const nextInfo = await generateNewInfo();
          if (socket.readyState !== WebSocket.OPEN) return;
          socket.send(
            JSON.stringify({
              type: "UPDATE",
              info: nextInfo,
            } satisfies WsClientUpdateMessage),
          );
        }
      },
      30 * 60 * 1000,
    );

    socket.onclose = () => {
      clearInterval(pingInterval);
      clearInterval(fingerprintInterval);
      onClose();
    };

    return instance;
  }

  public send(message: WsClientMessage) {
    if (this._socket.readyState === WebSocket.OPEN) {
      this._socket.send(JSON.stringify(message));
    }
  }

  public close() {
    this._socket.close();
  }

  public requestAnswer(
    offer: WsClientSdpMessage,
    signal: AbortSignal,
  ): Promise<AnswerMessage> {
    return new Promise((resolve, reject) => {
      signal.throwIfAborted();
      if (this._socket.readyState !== WebSocket.OPEN) {
        throw new Error("Signaling connection is closed");
      }

      const cleanup = () => {
        this._answers.delete(offer.sessionId);
        this._socket.removeEventListener("close", onClose);
        signal.removeEventListener("abort", onAbort);
      };
      const onClose = () => {
        cleanup();
        reject(new Error("Signaling connection closed before answer"));
      };
      const onAbort = () => {
        cleanup();
        reject(signal.reason);
      };

      this._answers.set(offer.sessionId, (message) => {
        cleanup();
        resolve(message);
      });
      this._socket.addEventListener("close", onClose, { once: true });
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        this.send(offer);
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  }

  public async waitUntilClose(): Promise<void> {
    if (this._socket.readyState === WebSocket.CLOSED) return;
    return new Promise((resolve) => {
      this._socket.addEventListener("close", () => resolve(), { once: true });
    });
  }
}
