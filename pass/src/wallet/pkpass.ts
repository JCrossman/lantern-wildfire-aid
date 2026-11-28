// The .pkpass bundle: a zip of pass.json and its images, a manifest.json of each file's SHA-1, and `signature`, a PKCS #7
// (CMS) detached signature of manifest.json made with the Pass Type ID certificate and carrying Apple's WWDR intermediate.
// PKI.js builds the CMS SignedData; the zip is stored (not compressed), which Wallet accepts. Adapted from the owner's
// City Pass module (read-only reference); no key material lives here, the signer is passed in.
import { createHash, webcrypto } from "node:crypto";
import * as asn1js from "asn1js";
import * as pkijs from "pkijs";
import { crc32 } from "./crc32.js";

pkijs.setEngine("node", new pkijs.CryptoEngine({ name: "node", crypto: webcrypto as unknown as Crypto }));

const oids = {
  data: "1.2.840.113549.1.7.1",
  signedData: "1.2.840.113549.1.7.2",
  contentType: "1.2.840.113549.1.9.3",
  messageDigest: "1.2.840.113549.1.9.4",
  signingTime: "1.2.840.113549.1.9.5",
};

export interface Signer {
  certPem: string;
  keyPem: string;
  wwdrPem: string;
}

export function pemDer(pem: string): ArrayBuffer {
  const body = pem.replace(/-----(BEGIN|END) [A-Z0-9 ]+-----/g, "").replace(/\s+/g, "");
  const bytes = Buffer.from(body, "base64");
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

const arrayBuffer = (data: Buffer): ArrayBuffer =>
  data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;

/** The detached CMS signature over `content`: SHA-256, signed attributes, and both certificates. */
export async function signDetached(content: Buffer, signer: Signer, signingTime: Date): Promise<Buffer> {
  const certificate = pkijs.Certificate.fromBER(pemDer(signer.certPem));
  const wwdr = pkijs.Certificate.fromBER(pemDer(signer.wwdrPem));
  const key = await webcrypto.subtle.importKey("pkcs8", pemDer(signer.keyPem), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const digest = createHash("sha256").update(content).digest();
  const signed = new pkijs.SignedData({
    version: 1,
    encapContentInfo: new pkijs.EncapsulatedContentInfo({ eContentType: oids.data }),
    signerInfos: [
      new pkijs.SignerInfo({
        version: 1,
        sid: new pkijs.IssuerAndSerialNumber({ issuer: certificate.issuer, serialNumber: certificate.serialNumber }),
        signedAttrs: new pkijs.SignedAndUnsignedAttributes({
          type: 0,
          attributes: [
            new pkijs.Attribute({ type: oids.contentType, values: [new asn1js.ObjectIdentifier({ value: oids.data })] }),
            new pkijs.Attribute({ type: oids.signingTime, values: [new asn1js.UTCTime({ valueDate: signingTime })] }),
            new pkijs.Attribute({ type: oids.messageDigest, values: [new asn1js.OctetString({ valueHex: arrayBuffer(digest) })] }),
          ],
        }),
      }),
    ],
    certificates: [certificate, wwdr],
  });
  await signed.sign(key as CryptoKey, 0, "SHA-256");
  const contentInfo = new pkijs.ContentInfo({ contentType: oids.signedData, content: signed.toSchema(true) });
  return Buffer.from(contentInfo.toSchema().toBER(false));
}

/** A stored zip (no compression). Names are ASCII. */
export function zipStored(files: [name: string, data: Buffer][]): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, data] of files) {
    const nameBytes = Buffer.from(name, "ascii");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0, 6); local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10); local.writeUInt16LE(0x21, 12); // fixed 1980-01-01 time: reproducible bundle
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26); local.writeUInt16LE(0, 28);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(20, 6); header.writeUInt16LE(0, 8);
    header.writeUInt16LE(0, 10); header.writeUInt16LE(0, 12); header.writeUInt16LE(0x21, 14);
    header.writeUInt32LE(crc, 16); header.writeUInt32LE(data.length, 20); header.writeUInt32LE(data.length, 24);
    header.writeUInt16LE(nameBytes.length, 28); header.writeUInt16LE(0, 30); header.writeUInt16LE(0, 32); header.writeUInt16LE(0, 34);
    header.writeUInt16LE(0, 36); header.writeUInt32LE(0, 38); header.writeUInt32LE(offset, 42);
    parts.push(local, nameBytes, data);
    central.push(header, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(0, 4); end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16); end.writeUInt16LE(0, 20);
  return Buffer.concat([...parts, directory, end]);
}

/** pass.json and its images → the signed bundle. The manifest lists every file but itself and the signature. */
export async function buildPkpass(files: Record<string, Buffer>, signer: Signer, signingTime: Date): Promise<Buffer> {
  const names = Object.keys(files).sort();
  // Apple's pass format defines manifest.json as SHA-1 hashes of each file; the signature over it is SHA-256.
  const manifest = Buffer.from(JSON.stringify(Object.fromEntries(names.map((name) => [name, createHash("sha1").update(files[name]!).digest("hex")]))));
  const signature = await signDetached(manifest, signer, signingTime);
  return zipStored([...names.map((name) => [name, files[name]!] as [string, Buffer]), ["manifest.json", manifest], ["signature", signature]]);
}
