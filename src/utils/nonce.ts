export async function generateNonce(): Promise<Uint8Array<ArrayBuffer>> {
  const nonce = new Uint8Array(32);
  globalThis.crypto.getRandomValues(nonce);
  return nonce;
}

export function validateNonce(nonce: Uint8Array): boolean {
  return nonce.byteLength >= 16 && nonce.byteLength <= 128;
}
