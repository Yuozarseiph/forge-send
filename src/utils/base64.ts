export function encodeStringToBase64(str: string): string {
  return encodeBase64(new TextEncoder().encode(str));
}

export function encodeBase64(binary: Uint8Array): string {
  let binaryString = "";
  for (let i = 0; i < binary.length; i++) {
    binaryString += String.fromCharCode(binary[i]);
  }
  const base64 = btoa(binaryString);
  return base64.replaceAll("=", "").replaceAll("+", "-").replaceAll("/", "_");
}

export function decodeBase64(base64: string): Uint8Array<ArrayBuffer> {
  const padded = base64.padEnd(
    base64.length + ((4 - (base64.length % 4)) % 4),
    "=",
  );
  const urlSafe = padded.replaceAll("-", "+").replaceAll("_", "/");
  const binaryString = atob(urlSafe);
  const out = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    out[i] = binaryString.charCodeAt(i);
  }
  return out;
}
