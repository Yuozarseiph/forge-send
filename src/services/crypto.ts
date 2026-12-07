import { decodeBase64, encodeBase64 } from "../utils/base64.ts";

type CryptoParams = {
  identifier: string;
  generate: AlgorithmIdentifier | RsaHashedKeyGenParams;
  import: AlgorithmIdentifier | RsaHashedImportParams;
  sign: AlgorithmIdentifier | RsaPssParams;
};

const cryptoParams: Record<"ed25519" | "rsaPss", CryptoParams> = {
  ed25519: {
    identifier: "ed25519",
    generate: { name: "Ed25519" },
    import: { name: "Ed25519" },
    sign: { name: "Ed25519" },
  },
  rsaPss: {
    identifier: "rsa-pss",
    generate: {
      name: "RSA-PSS",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    import: {
      name: "RSA-PSS",
      hash: "SHA-256",
    },
    sign: {
      name: "RSA-PSS",
      saltLength: 32,
    },
  },
};

let selectedParams: CryptoParams = cryptoParams.rsaPss;

export function isWebCryptoSupported(): boolean {
  return Boolean(
    globalThis.crypto &&
      globalThis.crypto.subtle &&
      "generateKey" in globalThis.crypto.subtle,
  );
}

export async function upgradeToEd25519IfSupported(): Promise<void> {
  try {
    await globalThis.crypto.subtle.generateKey(
      cryptoParams.ed25519.generate,
      true,
      ["sign", "verify"],
    );
    selectedParams = cryptoParams.ed25519;
  } catch {
    // Fallback to RSA-PSS
  }
}

export async function generateKeyPair(): Promise<CryptoKeyPair> {
  return (await globalThis.crypto.subtle.generateKey(
    selectedParams.generate,
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
}

export async function cryptoKeyToPem(cryptoKey: CryptoKey): Promise<string> {
  const exported = await globalThis.crypto.subtle.exportKey("spki", cryptoKey);
  let binaryString = "";
  const bytes = new Uint8Array(exported);
  for (let i = 0; i < bytes.length; i++) {
    binaryString += String.fromCharCode(bytes[i]);
  }
  const exportedAsBase64 = btoa(binaryString);
  const pemHeader = "-----BEGIN PUBLIC KEY-----\n";
  const pemFooter = "\n-----END PUBLIC KEY-----";
  const pemBody = exportedAsBase64.match(/.{1,64}/g)!.join("\n");
  return pemHeader + pemBody + pemFooter;
}

export async function generateClientTokenFromCurrentTimestamp(
  key: CryptoKeyPair,
): Promise<string> {
  const salt = unixTimestampU64();
  return await generateClientTokenFromNonce(key, salt);
}

export async function generateClientTokenFromNonce(
  key: CryptoKeyPair,
  nonce: Uint8Array,
): Promise<string> {
  const publicKeyDER = new Uint8Array(
    await globalThis.crypto.subtle.exportKey("spki", key.publicKey),
  );
  const hashInput = concatBytes(publicKeyDER, nonce);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", hashInput);
  const signature = await globalThis.crypto.subtle.sign(
    selectedParams.sign,
    key.privateKey,
    digest,
  );

  const hashMethod = "sha256";
  const hashBase64 = encodeBase64(new Uint8Array(digest));
  const saltBase64 = encodeBase64(nonce);
  const signMethod = selectedParams.identifier;
  const signatureBase64 = encodeBase64(new Uint8Array(signature));

  return [hashMethod, hashBase64, saltBase64, signMethod, signatureBase64].join(
    ".",
  );
}

export async function verifyToken(
  publicKey: CryptoKey,
  token: string,
): Promise<boolean> {
  const parts = token.split(".");
  if (parts.length !== 5) {
    return false;
  }

  const [hashMethod, hashB64, saltB64, signMethod, signB64] = parts;
  if (hashMethod !== "sha256" || signMethod !== selectedParams.identifier) {
    return false;
  }

  const saltBuffer = decodeBase64(saltB64);
  if (saltBuffer.byteLength !== 8) {
    return false;
  }
  const saltSeconds = Number(decodeU64(saltBuffer));
  const nowInSeconds = Math.floor(Date.now() / 1000);
  if (nowInSeconds - saltSeconds > 60 * 60) {
    return false;
  }

  const publicKeyDER = await globalThis.crypto.subtle.exportKey(
    "spki",
    publicKey,
  );
  const hashInput = concatBytes(new Uint8Array(publicKeyDER), saltBuffer);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", hashInput);
  const recomputedHashB64 = encodeBase64(new Uint8Array(digest));

  if (recomputedHashB64 !== hashB64) {
    return false;
  }

  const signatureBuffer = decodeBase64(signB64);
  return await globalThis.crypto.subtle.verify(
    selectedParams.sign,
    publicKey,
    signatureBuffer,
    digest,
  );
}

function unixTimestampU64(): Uint8Array<ArrayBuffer> {
  const nowInSeconds = Math.floor(Date.now() / 1000);
  return encodeU64(BigInt(nowInSeconds));
}

function encodeU64(value: bigint): Uint8Array<ArrayBuffer> {
  const saltBuffer = new ArrayBuffer(8);
  const saltView = new DataView(saltBuffer);
  saltView.setBigUint64(0, value, true);
  return new Uint8Array(saltBuffer);
}

function decodeU64(buffer: Uint8Array): bigint {
  const copy = new ArrayBuffer(buffer.byteLength);
  new Uint8Array(copy).set(buffer);
  const saltView = new DataView(copy);
  return saltView.getBigUint64(0, true);
}

function concatBytes(...arrays: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const totalLength = arrays.reduce((acc, arr) => acc + arr.length, 0);
  const result = new Uint8Array(totalLength);
  let offset = 0;
  for (const arr of arrays) {
    result.set(arr, offset);
    offset += arr.length;
  }
  return result;
}
