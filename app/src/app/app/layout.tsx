import { WalletProvider } from "@/lib/useWallet";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <WalletProvider>
      <div className="phone-wrap">{children}</div>
    </WalletProvider>
  );
}
