export const MAX_BUFFERED_AMOUNT = 1024 * 1024; // 1 MiB
export const LOW_BUFFERED_AMOUNT = 256 * 1024; // 256 KiB

export function waitBufferDrained(dataChannel: RTCDataChannel): Promise<void> {
  return new Promise((resolve, reject) => {
    if (dataChannel.readyState !== "open") {
      reject(new Error("Data channel closed while sending"));
      return;
    }

    const cleanup = () => {
      clearTimeout(timeout);
      dataChannel.removeEventListener("bufferedamountlow", onDrained);
      dataChannel.removeEventListener("close", onClosed);
      dataChannel.removeEventListener("error", onClosed);
    };

    const onDrained = () => {
      cleanup();
      resolve();
    };

    const onClosed = () => {
      cleanup();
      reject(new Error("Data channel closed while sending"));
    };

    const timeout = setTimeout(onClosed, 45000);
    dataChannel.addEventListener("bufferedamountlow", onDrained);
    dataChannel.addEventListener("close", onClosed);
    dataChannel.addEventListener("error", onClosed);

    if (dataChannel.bufferedAmount <= dataChannel.bufferedAmountLowThreshold) {
      onDrained();
    }
  });
}

export async function* chunkStream(
  file: File,
  chunkSize: number,
): AsyncGenerator<Uint8Array<ArrayBuffer>> {
  const reader = file.stream().getReader();
  let pending: Uint8Array<ArrayBuffer> | null = null;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }

      let block: Uint8Array<ArrayBuffer> = value;
      if (pending) {
        const merged = new Uint8Array(pending.length + value.length);
        merged.set(pending);
        merged.set(value, pending.length);
        block = merged;
        pending = null;
      }

      let offset = 0;
      while (block.length - offset >= chunkSize) {
        yield block.subarray(offset, offset + chunkSize);
        offset += chunkSize;
      }

      if (offset < block.length) {
        pending = block.subarray(offset);
      }
    }

    if (pending && pending.length > 0) {
      yield pending;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}
