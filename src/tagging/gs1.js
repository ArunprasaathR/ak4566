'use strict';
/**
 * GS1 helpers: GTIN check digits and SGTIN-96 RFID EPC encoding/decoding
 * (per the GS1 EPC Tag Data Standard).
 */

// partition value -> [companyPrefixBits, companyPrefixDigits, itemRefBits, itemRefDigits]
const PARTITIONS = [
  [40, 12, 4, 1],
  [37, 11, 7, 2],
  [34, 10, 10, 3],
  [30, 9, 14, 4],
  [27, 8, 17, 5],
  [24, 7, 20, 6],
  [20, 6, 24, 7],
];
const SGTIN96_HEADER = 0x30n;
const MAX_SERIAL = (1n << 38n) - 1n;

function gs1CheckDigit(digits) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    const d = Number(digits[digits.length - 1 - i]);
    sum += i % 2 === 0 ? d * 3 : d;
  }
  return String((10 - (sum % 10)) % 10);
}

function isValidGtin14(gtin) {
  return /^\d{14}$/.test(gtin) && gs1CheckDigit(gtin.slice(0, 13)) === gtin[13];
}

/** Build a GTIN-14 from a company prefix and an item reference. */
function buildGtin14(companyPrefix, itemReference, indicator = '0') {
  if (!/^\d{6,12}$/.test(companyPrefix)) throw new Error('Company prefix must be 6-12 digits');
  const refLen = 12 - companyPrefix.length;
  if (!/^\d+$/.test(itemReference) || itemReference.length > refLen) {
    throw new Error(`Item reference must be up to ${refLen} digits for this company prefix`);
  }
  const body = indicator + companyPrefix + itemReference.padStart(refLen, '0');
  return body + gs1CheckDigit(body);
}

function encodeSgtin96({ gtin, companyPrefixLength, serial, filter = 2 }) {
  if (!isValidGtin14(gtin)) throw new Error('Invalid GTIN-14');
  const partition = PARTITIONS.findIndex((p) => p[1] === companyPrefixLength);
  if (partition < 0) throw new Error('Unsupported company prefix length');
  const [cpBits, cpDigits, irBits] = PARTITIONS[partition];
  const companyPrefix = BigInt(gtin.slice(1, 1 + cpDigits));
  const itemRef = BigInt(gtin[0] + gtin.slice(1 + cpDigits, 13));
  const s = BigInt(serial);
  if (s < 0n || s > MAX_SERIAL) throw new Error('Serial out of range for SGTIN-96');

  let v = SGTIN96_HEADER;
  v = (v << 3n) | BigInt(filter);
  v = (v << 3n) | BigInt(partition);
  v = (v << BigInt(cpBits)) | companyPrefix;
  v = (v << BigInt(irBits)) | itemRef;
  v = (v << 38n) | s;
  return v.toString(16).toUpperCase().padStart(24, '0');
}

function decodeSgtin96(epcHex) {
  const hex = String(epcHex || '').trim().toUpperCase();
  if (!/^[0-9A-F]{24}$/.test(hex)) throw new Error('EPC must be 24 hexadecimal characters (96 bits)');
  let v = BigInt('0x' + hex);
  const serial = v & MAX_SERIAL;
  v >>= 38n;
  const header = v >> 50n;
  if (header !== SGTIN96_HEADER) throw new Error('Not an SGTIN-96 tag (header must be 0x30)');
  const partition = Number((v >> 44n) & 0x7n);
  const filter = Number((v >> 47n) & 0x7n);
  if (partition > 6) throw new Error('Invalid SGTIN partition');
  const [cpBits, cpDigits, irBits, irDigits] = PARTITIONS[partition];
  const itemRef = (v & ((1n << BigInt(irBits)) - 1n)).toString().padStart(irDigits, '0');
  const companyPrefix = ((v >> BigInt(irBits)) & ((1n << BigInt(cpBits)) - 1n))
    .toString()
    .padStart(cpDigits, '0');
  const body = itemRef[0] + companyPrefix + itemRef.slice(1);
  const gtin = body + gs1CheckDigit(body);
  return {
    epc: hex,
    filter,
    partition,
    companyPrefix,
    itemReference: itemRef,
    gtin,
    serial: Number(serial),
    uri: `urn:epc:id:sgtin:${companyPrefix}.${itemRef}.${serial}`,
  };
}

module.exports = { gs1CheckDigit, isValidGtin14, buildGtin14, encodeSgtin96, decodeSgtin96 };
