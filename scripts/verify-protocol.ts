import assert from "node:assert/strict";
import { decodeBase64, encodeStringToBase64 } from "../src/utils/base64.ts";
import { chunkStream } from "../src/utils/dataChannel.ts";
import { StreamController } from "../src/utils/streamController.ts";
import {
  generateClientTokenFromCurrentTimestamp,
  generateKeyPair,
  upgradeToEd25519IfSupported,
  verifyToken,
} from "../src/services/crypto.ts";
import { decodeSdp, encodeSdp } from "../src/services/webrtc.ts";
import { computeSha256Hex } from "../src/utils/fileSaver.ts";

// 1. Base64 URL-safe roundtrip & LocalSend test vector
const vector = {
  alias: "Cute Orange",
  version: "2.3",
  deviceModel: "Samsung",
  deviceType: "mobile",
  fingerprint: "123456",
};
assert.equal(
  encodeStringToBase64(JSON.stringify(vector)),
  "eyJhbGlhcyI6IkN1dGUgT3JhbmdlIiwidmVyc2lvbiI6IjIuMyIsImRldmljZU1vZGVsIjoiU2Ftc3VuZyIsImRldmljZVR5cGUiOiJtb2JpbGUiLCJmaW5nZXJwcmludCI6IjEyMzQ1NiJ9",
);
assert.equal(encodeStringToBase64("abcd"), "YWJjZA");
assert.equal(encodeStringToBase64("==?"), "PT0_");
assert.equal(
  new TextDecoder().decode(decodeBase64(encodeStringToBase64("سلام LocalSend"))),
  "سلام LocalSend",
);

// 2. Deflate + Base64 SDP roundtrip
const sampleSdp = "v=0\r\no=- 4611731400430051336 2 IN IP4 127.0.0.1\r\ns=-\r\n";
assert.equal(decodeSdp(encodeSdp(sampleSdp)), sampleSdp);

// 3. Crypto Ed25519/RSA-PSS token signing and verification
await upgradeToEd25519IfSupported();
const keyPair = await generateKeyPair();
const token = await generateClientTokenFromCurrentTimestamp(keyPair);
assert.equal(await verifyToken(keyPair.publicKey, token), true);

// 4. StreamController queue and resume
const sc = new StreamController<number>();
sc.add(1);
sc.add(2);
assert.equal(await sc.readNext(), 1);
assert.equal(await sc.readNext(), 2);

// 5. File chunking across boundaries
const bytes = new Uint8Array(2500).map((_, i) => i & 0xff);
const file = new File([bytes], "sample.bin");
const chunks: number[] = [];
for await (const c of chunkStream(file, 1024)) {
  chunks.push(c.byteLength);
}
assert.deepEqual(chunks, [1024, 1024, 452]);

// 6. SHA-256 checksum verification ("abc")
const sha = await computeSha256Hex(new Blob(["abc"]));
assert.equal(
  sha,
  "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
);

console.log("All LocalSend Web protocol checks passed.");
