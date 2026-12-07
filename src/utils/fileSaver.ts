export type SaveDirectoryHandle = FileSystemDirectoryHandle;

export function isDirectoryPickerSupported(): boolean {
  return typeof window !== "undefined" && "showDirectoryPicker" in window;
}

export async function pickSaveDirectory(): Promise<SaveDirectoryHandle | null> {
  if (!isDirectoryPickerSupported()) return null;
  try {
    const picker = (
      window as unknown as {
        showDirectoryPicker: (opts?: {
          mode?: "read" | "readwrite";
        }) => Promise<FileSystemDirectoryHandle>;
      }
    ).showDirectoryPicker;
    return await picker({ mode: "readwrite" });
  } catch {
    return null;
  }
}

export function saveFileFromBytes(blob: Blob, fileName: string) {
  const safeName = fileName.split("/").filter(Boolean).pop() || "download";
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = safeName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function saveReceivedBlob(
  blob: Blob,
  fileName: string,
  dirHandle?: SaveDirectoryHandle | null,
) {
  if (dirHandle) {
    try {
      const segments = fileName
        .replace(/\\/g, "/")
        .split("/")
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && s !== "." && s !== "..");
      if (segments.length > 0) {
        let currentDir = dirHandle;
        for (let i = 0; i < segments.length - 1; i++) {
          currentDir = await currentDir.getDirectoryHandle(segments[i], {
            create: true,
          });
        }
        const leafName = segments[segments.length - 1];
        const fileHandle = await currentDir.getFileHandle(leafName, {
          create: true,
        });
        const writable = await fileHandle.createWritable();
        await writable.write(blob);
        await writable.close();
        return;
      }
    } catch {
      // Fallback to browser download if folder permission expired or write failed
    }
  }
  saveFileFromBytes(blob, fileName);
}

export async function computeSha256Hex(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const digest = await globalThis.crypto.subtle.digest("SHA-256", buffer);
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}
