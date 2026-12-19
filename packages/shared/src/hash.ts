import { Buffer } from "buffer";
import { hash } from "@stellar/stellar-sdk";

/** sha256 of a UTF-8 string, as a 32-byte Buffer (for BytesN<32> args). */
export const sha256 = (s: string): Buffer => Buffer.from(hash(Buffer.from(s, "utf8")));
export const sha256Hex = (s: string): string => sha256(s).toString("hex");
