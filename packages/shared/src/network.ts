import { Networks } from "@stellar/stellar-sdk";

export const TESTNET = {
  name: "testnet" as const,
  passphrase: Networks.TESTNET,
  rpcUrl: "https://soroban-testnet.stellar.org",
  horizonUrl: "https://horizon-testnet.stellar.org",
  friendbotUrl: "https://friendbot.stellar.org",
  explorer: "https://stellar.expert/explorer/testnet",
};

export type Network = typeof TESTNET;

export const explorerTx = (hash: string) => `${TESTNET.explorer}/tx/${hash}`;
export const explorerContract = (id: string) => `${TESTNET.explorer}/contract/${id}`;
export const explorerAccount = (id: string) => `${TESTNET.explorer}/account/${id}`;

/** What `scripts/deploy.ts` writes to deployments/testnet.json. */
export interface Deployment {
  network: "testnet";
  deployedAt: string;
  asset: { code: string; issuer: string; contractId: string; decimals: number };
  contracts: { registry: string; escrow: string; disputes: string };
  accounts: { admin: string; arbiter: string; anchor: string };
  limits: { basic: string; verified: string; unbondingSecs: number; evidenceSecs: number };
  txs: Record<string, string>;
}
