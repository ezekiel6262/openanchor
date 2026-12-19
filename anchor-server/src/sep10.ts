/**
 * SEP-10 Stellar Web Authentication: a wallet proves it controls an account
 * by signing a challenge transaction, and gets a JWT for SEP-24/38 calls.
 */
import { Router, type NextFunction, type Request, type Response } from "express";
import { Horizon, Keypair, WebAuth } from "@stellar/stellar-sdk";
import { jwtVerify, SignJWT } from "jose";
import { TESTNET } from "@openanchor/shared";
import { config } from "./config.ts";

const horizon = new Horizon.Server(TESTNET.horizonUrl);
const CHALLENGE_SECS = 900;
const TOKEN_SECS = 24 * 3600;

export interface AuthedRequest extends Request {
  account?: string;
}

export async function issueToken(account: string, jti: string, extra: Record<string, unknown> = {}) {
  return new SignJWT({ ...extra })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(`${config.publicUrl}/auth`)
    .setSubject(account)
    .setJti(jti)
    .setIssuedAt()
    .setExpirationTime(`${TOKEN_SECS}s`)
    .sign(config.jwtSecret);
}

export async function verifyToken(token: string) {
  const { payload } = await jwtVerify(token, config.jwtSecret, { issuer: `${config.publicUrl}/auth` });
  return payload;
}

export async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const h = req.headers.authorization ?? "";
  const token = h.startsWith("Bearer ") ? h.slice(7) : undefined;
  if (!token) return res.status(403).json({ type: "authentication_required", error: "Missing SEP-10 token" });
  try {
    const p = await verifyToken(token);
    req.account = String(p.sub);
    next();
  } catch {
    res.status(403).json({ type: "authentication_required", error: "Invalid or expired token" });
  }
}

export async function optionalAuth(req: AuthedRequest, _res: Response, next: NextFunction) {
  const h = req.headers.authorization ?? "";
  if (h.startsWith("Bearer ")) {
    try {
      req.account = String((await verifyToken(h.slice(7))).sub);
    } catch {
      /* treat as anonymous */
    }
  }
  next();
}

export function sep10Router() {
  const r = Router();
  const serverKp = config.sep10;
  const webAuthDomain = new URL(config.publicUrl).host;

  r.get("/auth", (req, res) => {
    const account = String(req.query.account ?? "");
    if (!/^G[A-Z2-7]{55}$/.test(account)) return res.status(400).json({ error: "account must be a G... address" });
    const homeDomain = String(req.query.home_domain ?? config.homeDomain);
    if (homeDomain !== config.homeDomain) return res.status(400).json({ error: `home_domain must be ${config.homeDomain}` });
    const transaction = WebAuth.buildChallengeTx(
      serverKp,
      account,
      homeDomain,
      CHALLENGE_SECS,
      TESTNET.passphrase,
      webAuthDomain,
    );
    res.json({ transaction, network_passphrase: TESTNET.passphrase });
  });

  r.post("/auth", async (req, res) => {
    const transaction = String(req.body?.transaction ?? "");
    if (!transaction) return res.status(400).json({ error: "transaction is required" });
    try {
      const { tx, clientAccountID } = WebAuth.readChallengeTx(
        transaction,
        serverKp.publicKey(),
        TESTNET.passphrase,
        config.homeDomain,
        webAuthDomain,
      );
      // Existing accounts: check their signers against the medium threshold.
      // Accounts that don't exist yet: the master key must have signed.
      const acc = await horizon.loadAccount(clientAccountID).catch((e) => {
        if (e?.response?.status === 404) return null;
        throw e;
      });
      if (acc) {
        WebAuth.verifyChallengeTxThreshold(
          transaction,
          serverKp.publicKey(),
          TESTNET.passphrase,
          Math.max(1, acc.thresholds.med_threshold),
          acc.signers,
          config.homeDomain,
          webAuthDomain,
        );
      } else {
        WebAuth.verifyChallengeTxSigners(
          transaction,
          serverKp.publicKey(),
          TESTNET.passphrase,
          [clientAccountID],
          config.homeDomain,
          webAuthDomain,
        );
      }
      const token = await issueToken(clientAccountID, Buffer.from(tx.hash()).toString("hex"));
      res.json({ token });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  return r;
}

/** For tests and the local demo: do the whole SEP-10 dance with a keypair. */
export async function sep10Login(baseUrl: string, kp: Keypair): Promise<string> {
  const c = await fetch(`${baseUrl}/auth?account=${kp.publicKey()}`).then((r) => r.json());
  const { TransactionBuilder } = await import("@stellar/stellar-sdk");
  const tx = TransactionBuilder.fromXDR(c.transaction, c.network_passphrase);
  tx.sign(kp);
  const r = await fetch(`${baseUrl}/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ transaction: tx.toXDR() }),
  }).then((r) => r.json());
  if (!r.token) throw new Error(`SEP-10 failed: ${JSON.stringify(r)}`);
  return r.token;
}
