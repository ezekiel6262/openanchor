"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { clients, type Clients, type Deployment } from "@openanchor/shared";
import { api } from "./api";
import { accountState, forget, resume, stored, type ActiveWallet } from "./wallet";

interface Ctx {
  deployment?: Deployment;
  wallet: ActiveWallet | null;
  /** A wallet exists on this device but needs a passkey unlock. */
  locked: boolean;
  ready: boolean;
  balance: { exists: boolean; trusts: boolean; usdc: string; xlm: string } | null;
  setWallet: (w: ActiveWallet | null) => void;
  refreshBalance: () => Promise<void>;
  chain: () => Promise<Clients>;
  signOut: () => void;
}

const WalletCtx = createContext<Ctx | null>(null);

export function WalletProvider({ children }: { children: React.ReactNode }) {
  const [deployment, setDeployment] = useState<Deployment>();
  const [wallet, setWallet] = useState<ActiveWallet | null>(null);
  const [locked, setLocked] = useState(false);
  const [ready, setReady] = useState(false);
  const [balance, setBalance] = useState<Ctx["balance"]>(null);

  useEffect(() => {
    api.config().then((c) => setDeployment(c.deployment)).catch(() => undefined);
    const w = resume();
    setWallet(w);
    setLocked(!w && !!stored());
    setReady(true);
  }, []);

  const refreshBalance = useCallback(async () => {
    if (wallet && deployment) setBalance(await accountState(wallet.publicKey, deployment));
  }, [wallet, deployment]);

  useEffect(() => {
    refreshBalance();
    const i = setInterval(refreshBalance, 10_000);
    return () => clearInterval(i);
  }, [refreshBalance]);

  const value = useMemo<Ctx>(
    () => ({
      deployment,
      wallet,
      locked,
      ready,
      balance,
      setWallet: (w) => {
        setWallet(w);
        setLocked(false);
      },
      refreshBalance,
      chain: async () => {
        if (!deployment) throw new Error("Still loading network config");
        if (!wallet) throw new Error("Connect a wallet first");
        return clients({ deployment, publicKey: wallet.publicKey, signer: wallet.signer });
      },
      signOut: () => {
        forget();
        setWallet(null);
        setBalance(null);
      },
    }),
    [deployment, wallet, locked, ready, balance, refreshBalance],
  );
  return <WalletCtx.Provider value={value}>{children}</WalletCtx.Provider>;
}

export function useWallet() {
  const c = useContext(WalletCtx);
  if (!c) throw new Error("useWallet outside WalletProvider");
  return c;
}
