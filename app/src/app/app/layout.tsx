import { RatesGate } from "@/components/Rates";
import { WalletProvider } from "@/lib/useWallet";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <WalletProvider>
      <div className="phone-wrap"><RatesGate>{children}</RatesGate></div>
    </WalletProvider>
  );
}
