import { secp256k1 } from '@noble/curves/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';

function hexToBytes(value: string): Uint8Array {
  const hex = value.startsWith('0x') ? value.slice(2) : value;
  if (hex.length === 0 || hex.length % 2 !== 0 || /[^0-9a-fA-F]/.test(hex)) throw new Error('invalid_signature');
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function eip191Hash(message: string): Uint8Array {
  const body = new TextEncoder().encode(message);
  const prefix = new TextEncoder().encode(`\x19Ethereum Signed Message:\n${body.length}`);
  const payload = new Uint8Array(prefix.length + body.length);
  payload.set(prefix, 0);
  payload.set(body, prefix.length);
  return keccak_256(payload);
}

export function addressFromPublicKey(publicKey: Uint8Array): string {
  const uncompressed = publicKey.length === 65
    ? publicKey
    : secp256k1.Point.fromBytes(publicKey).toBytes(false);
  if (uncompressed.length !== 65 || uncompressed[0] !== 0x04) throw new Error('invalid_signature');
  return `0x${bytesToHex(keccak_256(uncompressed.slice(1)).slice(12))}`;
}

export function recoverPersonalSignAddress(message: string, signature: string): string {
  const bytes = hexToBytes(signature);
  if (bytes.length !== 65) throw new Error('invalid_signature');
  let recovery = bytes[64]!;
  if (recovery >= 27) recovery -= 27;
  if (recovery !== 0 && recovery !== 1) throw new Error('invalid_signature');
  const recovered = new Uint8Array(65);
  recovered[0] = recovery;
  recovered.set(bytes.slice(0, 64), 1);
  try {
    const publicKey = secp256k1.Signature.fromBytes(recovered, 'recovered')
      .recoverPublicKey(eip191Hash(message))
      .toBytes(false);
    return addressFromPublicKey(publicKey);
  } catch {
    throw new Error('invalid_signature');
  }
}
