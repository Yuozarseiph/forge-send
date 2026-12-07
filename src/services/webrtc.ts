import { deflate, inflate } from "pako";
import { generateClientTokenFromNonce } from "./crypto.ts";
import { SignalingConnection, type WsServerSdpMessage } from "./signaling.ts";
import { decodeBase64, encodeBase64 } from "../utils/base64.ts";
import {
  chunkStream,
  LOW_BUFFERED_AMOUNT,
  MAX_BUFFERED_AMOUNT,
  waitBufferDrained,
} from "../utils/dataChannel.ts";
import {
  computeSha256Hex,
  type SaveDirectoryHandle,
  saveReceivedBlob,
} from "../utils/fileSaver.ts";
import { generateNonce, validateNonce } from "../utils/nonce.ts";
import { StreamController } from "../utils/streamController.ts";

export const protocolVersion = "2.3";
export const defaultStun = ["stun:stun.l.google.com:19302"];

export type TransferStage = "connecting" | "answer" | "approval" | "sending";
const CHANNEL_TIMEOUT = 25000;
const APPROVAL_TIMEOUT = 120000;
const IO_TIMEOUT = 45000;

export class TransferStageError extends Error {
  readonly stage: TransferStage;

  constructor(stage: TransferStage, cause?: unknown) {
    super(`Transfer failed during ${stage}`, { cause });
    this.stage = stage;
  }
}

function waitForTransfer<T>(
  operation: Promise<T>,
  signal: AbortSignal | undefined,
  stage: TransferStage,
  timeout: number,
): Promise<T> {
  const timeoutSignal = AbortSignal.timeout(timeout);
  const deadline = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal?.aborted ? signal.reason : new TransferStageError(stage));
    deadline.addEventListener("abort", onAbort, { once: true });
    if (deadline.aborted) onAbort();
    void operation.then(resolve, reject).finally(() => {
      deadline.removeEventListener("abort", onAbort);
    });
  });
}

export type PinConfig = {
  pin: string;
  maxTries: number;
};

export type FileProgress = {
  id: string;
  curr: number;
  success?: boolean;
  error?: string;
};

export type FileMetadata = {
  modified?: string;
  accessed?: string;
};

export type FileDto = {
  id: string;
  fileName: string;
  size: number;
  fileType: string;
  sha256?: string;
  preview?: string;
  metadata?: FileMetadata;
};

type RTCNonceMessage = {
  nonce: string;
};

type RTCTokenRequest = {
  token: string;
};

type RTCTokenResponse =
  | { status: "OK"; token: string }
  | { status: "PIN_REQUIRED"; token: string }
  | { status: "INVALID_SIGNATURE" };

type RTCPinMessage = {
  pin: string;
};

type RTCPinReceivingResponse = {
  status: "OK" | "PIN_REQUIRED" | "TOO_MANY_ATTEMPTS";
};

type RTCPinSendingResponse =
  | { status: "OK"; files: FileDto[] }
  | { status: "PIN_REQUIRED" }
  | { status: "TOO_MANY_ATTEMPTS" };

type RTCFileListResponse =
  | { status: "OK"; files: Record<string, string> }
  | { status: "PAIR"; publicKey: string }
  | { status: "DECLINED" }
  | { status: "INVALID_SIGNATURE" };

type RTCPairResponse =
  | { status: "OK"; publicKey: string }
  | { status: "PAIR_DECLINED" }
  | { status: "INVALID_SIGNATURE" };

type RTCSendFileHeaderRequest = {
  id: string;
  token: string;
};

type RTCSendFileResponse = {
  id: string;
  success: boolean;
  error?: string;
};

export async function sendFiles({
  signaling,
  stunServers,
  fileDtoList,
  fileMap,
  targetId,
  signingKey,
  pin,
  onPin,
  onFilesSkip,
  onFileProgress,
  signal,
  onStage,
}: {
  signaling: SignalingConnection;
  stunServers: string[];
  fileDtoList: FileDto[];
  fileMap: Record<string, File>;
  targetId: string;
  signingKey: CryptoKeyPair;
  pin?: PinConfig;
  onPin: () => Promise<string | null>;
  onFilesSkip: (fileIds: string[]) => void;
  onFileProgress: (progress: FileProgress) => void;
  signal: AbortSignal;
  onStage: (stage: TransferStage) => void;
}) {
  signal.throwIfAborted();
  const peerConnection = await createPeerConnection(stunServers);
  const dataChannel = peerConnection.createDataChannel("data");
  dataChannel.binaryType = "arraybuffer";
  dataChannel.bufferedAmountLowThreshold = LOW_BUFFERED_AMOUNT;
  const dataChannelStream = createStreamController(dataChannel);
  const stop = () => {
    dataChannel.onmessage = null;
    dataChannelStream.fail(signal.reason);
    peerConnection.close();
  };
  signal.addEventListener("abort", stop, { once: true });
  let stage: TransferStage = "connecting";
  const updateStage = (next: TransferStage) => {
    stage = next;
    onStage(next);
  };
  const wait = <T>(operation: Promise<T>, timeout = IO_TIMEOUT) =>
    waitForTransfer(operation, signal, stage, timeout);

  try {
    signal.throwIfAborted();
    const offer = await peerConnection.createOffer();
    await peerConnection.setLocalDescription(offer);
    await waitICEGathering(peerConnection, signal);
    const localSdp = peerConnection.localDescription!.sdp;

    const sessionId = Math.random().toString(36).substring(2, 15);
    updateStage("answer");
    const answer = await signaling.requestAnswer({
      type: "OFFER",
      sessionId,
      target: targetId,
      sdp: encodeSdp(localSdp),
    }, AbortSignal.any([signal, AbortSignal.timeout(CHANNEL_TIMEOUT)]));
    updateStage("connecting");
    const answerSdp = decodeSdp(answer.sdp);

    await peerConnection.setRemoteDescription({
      type: "answer",
      sdp: answerSdp,
    });

    await wait(waitForChannelOpen(dataChannel), CHANNEL_TIMEOUT);

    const localNonce = await generateNonce();
    dataChannel.send(
      JSON.stringify({
        nonce: encodeBase64(localNonce),
      } satisfies RTCNonceMessage),
    );
    const remoteNonce = await wait(receiveNonce(dataChannelStream), CHANNEL_TIMEOUT);
    const nonce = new Uint8Array(localNonce.length + remoteNonce.length);
    nonce.set(localNonce);
    nonce.set(remoteNonce, localNonce.length);

    const localToken = await generateClientTokenFromNonce(signingKey, nonce);
    dataChannel.send(
      JSON.stringify({
        token: localToken,
      } satisfies RTCTokenRequest),
    );

    const tokenResponseRaw = await wait(dataChannelStream.readNext());
    if (typeof tokenResponseRaw !== "string") {
      throw new Error("Expected string");
    }
    const tokenResponse = JSON.parse(tokenResponseRaw) as RTCTokenResponse;
    if (tokenResponse.status === "INVALID_SIGNATURE") {
      return;
    }

    if (tokenResponse.status === "PIN_REQUIRED") {
      updateStage("approval");
      await wait(handlePin<number>(
        dataChannelStream,
        dataChannel,
        onPin,
        false,
        (response) => {
          const parsed = JSON.parse(response) as RTCPinReceivingResponse;
          if (
            parsed.status === "PIN_REQUIRED" ||
            parsed.status === "TOO_MANY_ATTEMPTS"
          ) {
            return parsed.status;
          }
          return 1;
        },
      ), APPROVAL_TIMEOUT);
    } else if (tokenResponse.status !== "OK") {
      return;
    }

    if (pin) {
      let remotePin = "";
      let pinTry = 0;

      while (true) {
        if (remotePin === pin.pin) {
          break;
        }

        if (pinTry >= pin.maxTries) {
          sendStringInChunks(
            dataChannel,
            JSON.stringify({
              status: "TOO_MANY_ATTEMPTS",
            } satisfies RTCPinSendingResponse),
          );
          sendDelimiter(dataChannel);
          await wait(waitBufferEmpty(dataChannel));
          return;
        }

        sendStringInChunks(
          dataChannel,
          JSON.stringify({
            status: "PIN_REQUIRED",
          } satisfies RTCPinSendingResponse),
        );
        sendDelimiter(dataChannel);

        const remotePinRaw = await wait(dataChannelStream.readNext(), APPROVAL_TIMEOUT);
        if (typeof remotePinRaw !== "string") {
          throw new Error("Expected string");
        }
        remotePin = (JSON.parse(remotePinRaw) as RTCPinMessage).pin;
        pinTry++;
      }
    }

    sendStringInChunks(
      dataChannel,
      JSON.stringify({
        status: "OK",
        files: fileDtoList,
      } satisfies RTCPinSendingResponse),
    );
    sendDelimiter(dataChannel);

    updateStage("approval");
    let fileListResponseRaw = await wait(receiveStringFromChunks(dataChannelStream), APPROVAL_TIMEOUT);
    let fileListResponse = JSON.parse(
      fileListResponseRaw,
    ) as RTCFileListResponse;
    let fileTokens: Record<string, string>;

    if (fileListResponse.status === "OK") {
      fileTokens = fileListResponse.files;
    } else if (fileListResponse.status === "PAIR") {
      dataChannel.send(
        JSON.stringify({
          status: "PAIR_DECLINED",
        } satisfies RTCPairResponse),
      );
      fileListResponseRaw = await wait(receiveStringFromChunks(dataChannelStream), APPROVAL_TIMEOUT);
      fileListResponse = JSON.parse(
        fileListResponseRaw,
      ) as RTCFileListResponse;
      if (fileListResponse.status === "OK") {
        fileTokens = fileListResponse.files;
      } else {
        return;
      }
    } else {
      return;
    }

    const skippedFiles: string[] = [];
    const selectedDtoList = fileDtoList.filter((file) => {
      const hasToken = Boolean(fileTokens[file.id]);
      if (!hasToken) {
        skippedFiles.push(file.id);
      }
      return hasToken;
    });

    if (skippedFiles.length > 0) {
      onFilesSkip(skippedFiles);
    }

    if (selectedDtoList.length === 0) {
      return;
    }

    signal.throwIfAborted();
    updateStage("sending");
    const firstFileDto = selectedDtoList[0];
    dataChannel.send(
      JSON.stringify({
        id: firstFileDto.id,
        token: fileTokens[firstFileDto.id],
      } satisfies RTCSendFileHeaderRequest),
    );

    for (let i = 0; i < selectedDtoList.length; i++) {
      const fileDto = selectedDtoList[i];
      const file = fileMap[fileDto.id];
      const fileSize = file.size;

      await sendFileInChunks(dataChannel, file, (bytes) => {
        onFileProgress({
          id: fileDto.id,
          curr: bytes,
        });
      });

      if (i + 1 < selectedDtoList.length) {
        const nextFileDto = selectedDtoList[i + 1];
        dataChannel.send(
          JSON.stringify({
            id: nextFileDto.id,
            token: fileTokens[nextFileDto.id],
          } satisfies RTCSendFileHeaderRequest),
        );
      } else {
        sendDelimiter(dataChannel);
      }

      const fileStatus = await wait(dataChannelStream.readNext());
      if (typeof fileStatus !== "string") {
        throw new Error("Expected string");
      }

      const response = JSON.parse(fileStatus) as RTCSendFileResponse;
      onFileProgress({
        id: fileDto.id,
        curr: fileSize,
        success: response.success,
        error: response.error,
      });
    }
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    if (error instanceof TransferStageError) throw error;
    throw new TransferStageError(stage, error);
  } finally {
    signal.removeEventListener("abort", stop);
    dataChannel.close();
    peerConnection.close();
  }
}

export async function receiveFiles({
  signaling,
  stunServers,
  offer,
  signingKey,
  pin,
  verifyChecksums,
  saveDirectoryHandle,
  onPin,
  selectFiles,
  onFileProgress,
  onTextReceived,
  onFileCompleted,
}: {
  signaling: SignalingConnection;
  stunServers: string[];
  offer: WsServerSdpMessage;
  signingKey: CryptoKeyPair;
  pin?: PinConfig;
  verifyChecksums?: boolean;
  saveDirectoryHandle?: SaveDirectoryHandle | null;
  onPin: () => Promise<string | null>;
  selectFiles: (files: FileDto[], signal: AbortSignal) => Promise<string[]>;
  onFileProgress: (progress: FileProgress) => void;
  onTextReceived?: (text: string, fileName: string) => void;
  onFileCompleted?: (meta: FileDto, textPreview?: string) => void;
}) {
  const peerConnection = await createPeerConnection(stunServers);

  const dataChannelPromise = new Promise<RTCDataChannel>((resolve) => {
    peerConnection.ondatachannel = (event) => {
      resolve(event.channel);
    };
  });

  try {
    await peerConnection.setRemoteDescription({
      type: "offer",
      sdp: decodeSdp(offer.sdp),
    });

    const answer = await peerConnection.createAnswer();
    await peerConnection.setLocalDescription(answer);
    await waitICEGathering(peerConnection);
    const localSdp = peerConnection.localDescription!.sdp;

    signaling.send({
      type: "ANSWER",
      sessionId: offer.sessionId,
      target: offer.peer.id,
      sdp: encodeSdp(localSdp),
    });

    const dataChannel = await waitForTransfer(dataChannelPromise, undefined, "connecting", CHANNEL_TIMEOUT);
    dataChannel.binaryType = "arraybuffer";
    const dataChannelStream = createStreamController(dataChannel);

    await waitForTransfer(waitForChannelOpen(dataChannel), undefined, "connecting", CHANNEL_TIMEOUT);

    const remoteNonce = await receiveNonce(dataChannelStream);
    const localNonce = await generateNonce();
    dataChannel.send(
      JSON.stringify({
        nonce: encodeBase64(localNonce),
      } satisfies RTCNonceMessage),
    );
    const nonce = new Uint8Array(localNonce.length + remoteNonce.length);
    nonce.set(remoteNonce);
    nonce.set(localNonce, remoteNonce.length);

    const remoteTokenRaw = await dataChannelStream.readNext();
    if (typeof remoteTokenRaw !== "string") {
      throw new Error("Expected string");
    }
    JSON.parse(remoteTokenRaw) as RTCTokenRequest;

    const localToken = await generateClientTokenFromNonce(signingKey, nonce);
    if (pin) {
      let remotePin = "";
      let pinTry = 0;

      dataChannel.send(
        JSON.stringify({
          status: "PIN_REQUIRED",
          token: localToken,
        } satisfies RTCTokenResponse),
      );

      while (true) {
        if (remotePin === pin.pin) {
          break;
        }

        if (pinTry >= pin.maxTries) {
          dataChannel.send(
            JSON.stringify({
              status: "TOO_MANY_ATTEMPTS",
            } satisfies RTCPinReceivingResponse),
          );
          await waitBufferEmpty(dataChannel);
          return;
        }

        if (pinTry !== 0) {
          dataChannel.send(
            JSON.stringify({
              status: "PIN_REQUIRED",
            } satisfies RTCPinReceivingResponse),
          );
        }

        const remotePinRaw = await dataChannelStream.readNext();
        if (typeof remotePinRaw !== "string") {
          throw new Error("Expected string");
        }
        remotePin = (JSON.parse(remotePinRaw) as RTCPinMessage).pin;
        pinTry++;
      }

      dataChannel.send(
        JSON.stringify({
          status: "OK",
        } satisfies RTCPinReceivingResponse),
      );
    } else {
      dataChannel.send(
        JSON.stringify({
          status: "OK",
          token: localToken,
        } satisfies RTCTokenResponse),
      );
    }

    const pinSendingResponseRaw =
      await receiveStringFromChunks(dataChannelStream);
    const pinSendingResponse = JSON.parse(
      pinSendingResponseRaw,
    ) as RTCPinSendingResponse;

    let fileList: FileDto[];
    switch (pinSendingResponse.status) {
      case "OK":
        fileList = pinSendingResponse.files;
        break;
      case "TOO_MANY_ATTEMPTS":
        return;
      case "PIN_REQUIRED":
        fileList = await handlePin<FileDto[]>(
          dataChannelStream,
          dataChannel,
          onPin,
          true,
          (response) => {
            const parsed = JSON.parse(response) as RTCPinSendingResponse;
            if (
              parsed.status === "PIN_REQUIRED" ||
              parsed.status === "TOO_MANY_ATTEMPTS"
            ) {
              return parsed.status;
            }
            return parsed.files;
          },
        );
        break;
    }

    const approval = new AbortController();
    const onChannelClose = () => approval.abort();
    dataChannel.addEventListener("close", onChannelClose);
    dataChannel.addEventListener("error", onChannelClose);
    let selectedFiles: string[];
    try {
      if (dataChannel.readyState !== "open") approval.abort();
      selectedFiles = await selectFiles(
        fileList,
        AbortSignal.any([approval.signal, AbortSignal.timeout(APPROVAL_TIMEOUT)]),
      );
    } finally {
      dataChannel.removeEventListener("close", onChannelClose);
      dataChannel.removeEventListener("error", onChannelClose);
    }
    if (selectedFiles.length === 0) {
      sendStringInChunks(
        dataChannel,
        JSON.stringify({
          status: "DECLINED",
        } satisfies RTCFileListResponse),
      );
      sendDelimiter(dataChannel);
      await waitBufferEmpty(dataChannel);
      return;
    }

    const selectedFilesMap: Record<string, FileDto> = {};
    const selectedFilesTokens: Record<string, string> = {};
    for (const file of fileList) {
      if (selectedFiles.includes(file.id)) {
        selectedFilesMap[file.id] = file;
        selectedFilesTokens[file.id] = Math.random().toString();
      }
    }

    sendStringInChunks(
      dataChannel,
      JSON.stringify({
        status: "OK",
        files: selectedFilesTokens,
      } satisfies RTCFileListResponse),
    );
    sendDelimiter(dataChannel);

    const dataChannelIterator = dataChannelStream.createAsyncIterator();
    let fileState: { id: string; chunks: ArrayBuffer[]; curr: number } | null =
      null;

    try {
      for await (const chunk of dataChannelIterator.asyncIterator) {
        if (typeof chunk === "string") {
          if (fileState) {
            const meta = selectedFilesMap[fileState.id];
            const blob = new Blob(fileState.chunks);

            let checksumError: string | undefined;
            if (verifyChecksums && meta.sha256) {
              const actualHash = await computeSha256Hex(blob);
              if (actualHash.toLowerCase() !== meta.sha256.toLowerCase()) {
                checksumError = "SHA-256 checksum mismatch";
              }
            }

            if (checksumError) {
              onFileProgress({
                id: fileState.id,
                curr: fileState.curr,
                success: false,
                error: checksumError,
              });
              dataChannel.send(
                JSON.stringify({
                  id: fileState.id,
                  success: false,
                  error: checksumError,
                } satisfies RTCSendFileResponse),
              );
            } else {
              let receivedTextContent: string | undefined;
              if (
                onTextReceived &&
                meta.fileType === "text/plain" &&
                meta.size <= 64 * 1024 &&
                meta.fileName.endsWith(".txt") &&
                meta.preview
              ) {
                receivedTextContent = await blob.text();
                onTextReceived(receivedTextContent, meta.fileName);
              } else {
                await saveReceivedBlob(blob, meta.fileName, saveDirectoryHandle);
              }

              onFileCompleted?.(meta, receivedTextContent);

              onFileProgress({
                id: fileState.id,
                curr: fileState.curr,
                success: true,
              });

              dataChannel.send(
                JSON.stringify({
                  id: fileState.id,
                  success: true,
                } satisfies RTCSendFileResponse),
              );
            }

            if (chunk.length <= 1) {
              fileState = null;
              await waitBufferEmpty(dataChannel);
              break;
            }
          }

          const header = JSON.parse(chunk) as RTCSendFileHeaderRequest;
          fileState = {
            id: header.id,
            chunks: [],
            curr: 0,
          };
        } else {
          if (!fileState) {
            throw new Error("Expected file state");
          }
          fileState.chunks.push(chunk);
          fileState.curr += chunk.byteLength;
          onFileProgress({
            id: fileState.id,
            curr: fileState.curr,
          });
        }
      }
    } finally {
      dataChannelIterator.releaseLock();
    }

    dataChannel.close();
  } finally {
    peerConnection.close();
  }
}

async function createPeerConnection(
  stunServers: string[],
): Promise<RTCPeerConnection> {
  return new RTCPeerConnection({
    iceServers:
      stunServers.length === 0 ? undefined : [{ urls: stunServers }],
  });
}

function createStreamController(dataChannel: RTCDataChannel) {
  const dataChannelStream = new StreamController<string | ArrayBuffer>();
  dataChannel.onmessage = (event) => {
    dataChannelStream.add(event.data);
  };
  const fail = () => {
    dataChannel.onmessage = null;
    dataChannelStream.fail(new Error("Transfer channel closed"));
  };
  dataChannel.addEventListener("close", fail, { once: true });
  dataChannel.addEventListener("error", fail, { once: true });
  return dataChannelStream;
}

export function encodeSdp(s: string): string {
  const data = new TextEncoder().encode(s);
  const compressed = deflate(data);
  return encodeBase64(compressed);
}

export function decodeSdp(s: string): string {
  const compressed = decodeBase64(s);
  const decompressed = inflate(compressed);
  if (!decompressed) {
    throw new Error("Decompression failed.");
  }
  return new TextDecoder().decode(decompressed);
}

async function receiveNonce(
  dataChannelStream: StreamController<string | ArrayBuffer>,
): Promise<Uint8Array> {
  const remoteNonce = await dataChannelStream.readNext();
  if (typeof remoteNonce !== "string") {
    throw new Error("Expected string");
  }
  const nonceMsg = JSON.parse(remoteNonce) as RTCNonceMessage;
  const decodedNonce = decodeBase64(nonceMsg.nonce);
  if (!validateNonce(decodedNonce)) {
    throw new Error("Invalid remote nonce");
  }
  return decodedNonce;
}

async function handlePin<T>(
  dataChannelStream: StreamController<string | ArrayBuffer>,
  dataChannel: RTCDataChannel,
  onPin: () => Promise<string | null>,
  receiveInChunks: boolean,
  parseResponse: (response: string) => T | "PIN_REQUIRED" | "TOO_MANY_ATTEMPTS",
): Promise<T> {
  while (true) {
    const pin = await onPin();
    if (!pin) {
      dataChannel.close();
      throw new Error("PIN required");
    }

    dataChannel.send(
      JSON.stringify({
        pin,
      } satisfies RTCPinMessage),
    );

    let response: string;
    if (receiveInChunks) {
      response = await receiveStringFromChunks(dataChannelStream);
    } else {
      const tmp = await dataChannelStream.readNext();
      if (typeof tmp !== "string") {
        throw new Error("Expected string");
      }
      response = tmp;
    }

    const parsedResponse = parseResponse(response);
    if (parsedResponse && typeof parsedResponse !== "string") {
      return parsedResponse as T;
    }

    if (parsedResponse === "TOO_MANY_ATTEMPTS") {
      throw new Error("Too many attempts");
    }
  }
}

async function receiveStringFromChunks(
  dataChannelStream: StreamController<string | ArrayBuffer>,
): Promise<string> {
  const dataChannelIterator = dataChannelStream.createAsyncIterator();
  const chunks: ArrayBuffer[] = [];
  try {
    for await (const chunk of dataChannelIterator.asyncIterator) {
      if (typeof chunk === "string") {
        break;
      }
      chunks.push(chunk);
    }
  } finally {
    dataChannelIterator.releaseLock();
  }
  return arrayBufferToString(chunks);
}

function sendDelimiter(dataChannel: RTCDataChannel) {
  dataChannel.send("0");
}

const CHUNK_SIZE = 16 * 1024; // 16 KiB

function sendStringInChunks(dataChannel: RTCDataChannel, str: string) {
  const utf8Binary = new TextEncoder().encode(str);
  for (let i = 0; i < utf8Binary.length; i += CHUNK_SIZE) {
    dataChannel.send(utf8Binary.slice(i, i + CHUNK_SIZE));
  }
}

async function sendFileInChunks(
  dataChannel: RTCDataChannel,
  file: File,
  onProgress: (bytes: number) => void,
) {
  let bytesSent = 0;
  for await (const chunk of chunkStream(file, CHUNK_SIZE)) {
    if (dataChannel.bufferedAmount > MAX_BUFFERED_AMOUNT) {
      await waitBufferDrained(dataChannel);
    }
    dataChannel.send(chunk);
    bytesSent += chunk.length;
    onProgress(bytesSent);
  }
}

function arrayBufferToString(arrayBuffers: ArrayBuffer[]): string {
  const totalLength = arrayBuffers.reduce(
    (sum, buffer) => sum + buffer.byteLength,
    0,
  );
  const combinedArray = new Uint8Array(totalLength);
  let offset = 0;
  for (const buffer of arrayBuffers) {
    combinedArray.set(new Uint8Array(buffer), offset);
    offset += buffer.byteLength;
  }
  return new TextDecoder().decode(combinedArray);
}

async function waitBufferEmpty(dataChannel: RTCDataChannel) {
  const deadline = performance.now() + IO_TIMEOUT;
  while (
    dataChannel.readyState === "open" &&
    dataChannel.bufferedAmount > 0
  ) {
    if (performance.now() >= deadline) throw new Error("Send buffer stalled");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function waitForChannelOpen(channel: RTCDataChannel) {
  return new Promise<void>((resolve, reject) => {
    if (channel.readyState === "open") {
      resolve();
      return;
    }
    if (channel.readyState !== "connecting") {
      reject(new Error("Transfer channel closed"));
      return;
    }
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    const fail = () => {
      listeners.abort();
      reject(new Error("Transfer channel closed before opening"));
    };
    channel.addEventListener("open", () => {
      listeners.abort();
      resolve();
    }, options);
    channel.addEventListener("error", fail, options);
    channel.addEventListener("close", fail, options);
  });
}

function waitICEGathering(connection: RTCPeerConnection, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal?.throwIfAborted();
    const finish = () => {
      clearTimeout(timer);
      connection.removeEventListener("icegatheringstatechange", onChange);
      signal?.removeEventListener("abort", finish);
      if (signal?.aborted) reject(signal.reason);
      else resolve();
    };
    const onChange = () => {
      if (connection.iceGatheringState === "complete") finish();
    };
    // Share gathered LAN candidates even when the external STUN server is slow.
    const timer = setTimeout(finish, 8000);
    connection.addEventListener("icegatheringstatechange", onChange);
    signal?.addEventListener("abort", finish, { once: true });
    onChange();
  });
}
