"use client";
/**
 * Loads live FX rates from the anchor (/api/rates) before rendering screens
 * that quote prices, and refreshes them every 10 minutes.
 */
import { useEffect, useState } from "react";
import { ratesLoaded, setRates } from "@openanchor/shared";
import { api } from "@/lib/api";
import { Spinner } from "@/components/ui";

export function RatesGate({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(ratesLoaded());
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      api
        .rates()
        .then((r) => {
          setRates(r.rates, r.asOf);
          if (alive && ratesLoaded()) setReady(true);
        })
        .catch((e) => alive && setError((e as Error).message));
    load();
    const id = setInterval(load, 10 * 60 * 1000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);
  if (ready) return <>{children}</>;
  return (
    <div className="center col" style={{ padding: 48, gap: 10 }}>
      {error ? <span className="small muted">Couldn&apos;t load live exchange rates: {error}</span> : <Spinner />}
    </div>
  );
}
