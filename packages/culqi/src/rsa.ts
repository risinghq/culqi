/** The public key Culqi issues in the panel (Desarrollo > RSA Keys). */
export interface EncryptionKey {
  /** The id sent in the `x-culqi-rsa-id` header. */
  id: string;
  /** PEM, "-----BEGIN PUBLIC KEY-----". */
  publicKey: string;
}

export interface EncryptedBody {
  encrypted_data: string;
  encrypted_key: string;
  encrypted_iv: string;
}

const subtle = (): SubtleCrypto => globalThis.crypto.subtle;

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function pemToDer(pem: string): Uint8Array<ArrayBuffer> {
  const body = pem.replace(/-----[A-Z ]+-----|\s/g, "");
  return Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
}

/**
 * Culqi's optional payload encryption: the JSON body is sealed with a fresh
 * AES-256-GCM key, and that key is sealed with the merchant's RSA public key
 * (OAEP, SHA-256).
 */
export async function encryptBody(
  body: unknown,
  key: EncryptionKey,
): Promise<EncryptedBody> {
  const aes = await subtle().generateKey(
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt"],
  );
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const sealed = await subtle().encrypt(
    { name: "AES-GCM", iv },
    aes,
    new TextEncoder().encode(JSON.stringify(body)),
  );
  const rsa = await subtle().importKey(
    "spki",
    pemToDer(key.publicKey),
    { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    ["encrypt"],
  );
  const sealedKey = await subtle().encrypt(
    { name: "RSA-OAEP" },
    rsa,
    await subtle().exportKey("raw", aes),
  );
  return {
    encrypted_data: base64(new Uint8Array(sealed)),
    encrypted_key: base64(new Uint8Array(sealedKey)),
    encrypted_iv: base64(iv),
  };
}
