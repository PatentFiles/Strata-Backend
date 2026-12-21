import { recoverMessageAddress } from 'viem';
import { normalizeAddress } from './assets';

export interface SiweFields {
  domain: string;
  address: string;
  statement: string;
  uri: string;
  version: '1';
  chainId: number;
  nonce: string;
  issuedAt: string;
  expirationTime: string;
}

const NONCE = /^[A-Za-z0-9]{8,96}$/;

export function buildSiweMessage(fields: SiweFields): string {
  if (!NONCE.test(fields.nonce)) throw new Error('invalid_nonce');
  return [
    `${fields.domain} wants you to sign in with your Ethereum account:`,
    fields.address,
    '',
    fields.statement,
    '',
    `URI: ${fields.uri}`,
    `Version: ${fields.version}`,
    `Chain ID: ${fields.chainId}`,
    `Nonce: ${fields.nonce}`,
    `Issued At: ${fields.issuedAt}`,
    `Expiration Time: ${fields.expirationTime}`,
  ].join('\n');
}

export function parseSiweMessage(message: string): SiweFields {
  if (typeof message !== 'string' || message.length > 2000) throw new Error('invalid_siwe_message');
  const lines = message.split('\n');
  if (lines.length < 10) throw new Error('invalid_siwe_message');
  const header = /^(?:([a-z][a-z0-9+.-]*):\/\/)?([^/\s]+) wants you to sign in with your Ethereum account:$/.exec(lines[0] ?? '');
  if (!header) throw new Error('invalid_siwe_domain');
  const address = lines[1] ?? '';
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new Error('invalid_siwe_address');
  const uri = required(lines, 'URI: ');
  const version = required(lines, 'Version: ');
  if (version !== '1') throw new Error('invalid_siwe_version');
  const chainId = Number(required(lines, 'Chain ID: '));
  if (!Number.isInteger(chainId) || chainId <= 0) throw new Error('invalid_siwe_chain');
  const nonce = required(lines, 'Nonce: ');
  if (!NONCE.test(nonce)) throw new Error('invalid_nonce');
  return {
    domain: header[2],
    address,
    statement: lines[3] ?? '',
    uri,
    version: '1',
    chainId,
    nonce,
    issuedAt: required(lines, 'Issued At: '),
    expirationTime: required(lines, 'Expiration Time: '),
  };
}

function required(lines: string[], prefix: string): string {
  const line = lines.find((entry) => entry.startsWith(prefix));
  if (!line) throw new Error('invalid_siwe_message');
  return line.slice(prefix.length);
}

export async function recoverSiweAddress(message: string, signature: string): Promise<string> {
  if (typeof signature !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(signature)) throw new Error('invalid_signature');
  const recovered = await recoverMessageAddress({ message, signature: signature as `0x${string}` });
  return normalizeAddress(recovered);
}

export function assertSiweBinding(fields: SiweFields, expected: {
  domain: string;
  uri: string;
  nonce: string;
  address: string;
  chainId: number;
  now: number;
}): void {
  if (fields.domain !== expected.domain) throw new Error('siwe_domain_mismatch');
  if (fields.uri !== expected.uri) throw new Error('siwe_uri_mismatch');
  if (fields.nonce !== expected.nonce) throw new Error('siwe_nonce_mismatch');
  if (normalizeAddress(fields.address) !== normalizeAddress(expected.address)) throw new Error('siwe_address_mismatch');
  if (fields.chainId !== expected.chainId) throw new Error('siwe_chain_mismatch');
  const issued = Date.parse(fields.issuedAt);
  const expires = Date.parse(fields.expirationTime);
  if (!Number.isFinite(issued) || !Number.isFinite(expires)) throw new Error('siwe_time_invalid');
  if (expected.now < issued - 60_000) throw new Error('siwe_not_yet_valid');
  if (expected.now > expires) throw new Error('siwe_expired');
}
