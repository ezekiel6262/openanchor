import { Router } from "express";
import { config } from "./config.ts";
import { TESTNET } from "@openanchor/shared";

/** SEP-1: tells any wallet where our SEP-10/24/38 endpoints are. */
export function stellarToml(): string {
  const d = config.deployment;
  const u = config.publicUrl;
  return `# OpenAnchor: a bonded peer-to-peer ramp network on Stellar testnet.
VERSION = "2.7.0"
NETWORK_PASSPHRASE = "${TESTNET.passphrase}"
SIGNING_KEY = "${config.sep10.publicKey()}"
URI_REQUEST_SIGNING_KEY = "${config.sep10.publicKey()}"
WEB_AUTH_ENDPOINT = "${u}/auth"
TRANSFER_SERVER_SEP0024 = "${u}/sep24"
ANCHOR_QUOTE_SERVER = "${u}/sep38"
ACCOUNTS = ["${d.accounts.anchor}"]

[DOCUMENTATION]
ORG_NAME = "OpenAnchor"
ORG_URL = "${u}"
ORG_DESCRIPTION = "Anyone can be an anchor. Cash in and out with bonded agents; every trade is held in Soroban escrow and guaranteed by the agent's bond."

[[CURRENCIES]]
code = "${d.asset.code}"
issuer = "${d.asset.issuer}"
contract = "${d.asset.contractId}"
display_decimals = 2
status = "test"
is_asset_anchored = true
anchor_asset_type = "fiat"
anchor_asset = "USD"
desc = "USDC by Circle (testnet). Cash in and out via bonded agents."

[[PRINCIPALS]]
name = "OpenAnchor operator"

# Soroban contracts holding every bond and every trade
# registry = "${d.contracts.registry}"
# escrow   = "${d.contracts.escrow}"
# disputes = "${d.contracts.disputes}"
`;
}

export function sep1Router() {
  const r = Router();
  r.get("/.well-known/stellar.toml", (_req, res) => {
    res.set("Content-Type", "text/plain; charset=utf-8");
    res.set("Access-Control-Allow-Origin", "*");
    res.send(stellarToml());
  });
  return r;
}
