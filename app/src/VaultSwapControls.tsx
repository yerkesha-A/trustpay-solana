import { useState } from "react";
import { Connection, PublicKey, type Transaction } from "@solana/web3.js";
import type { Idl } from "@coral-xyz/anchor";
import { formatUnits, parseUnits } from "../../shared/defi";
import type { SigningWallet } from "../../shared/liquidity";
import { loadAmmMarket, MARKET_POOLS } from "../../shared/market";
import type { TestNetwork } from "../../shared/rpc";
import { quoteSwap, type SwapQuote } from "../../shared/swap";
import { buildVaultSwap, configureVaultSwap } from "../../shared/vault-swap";
import type { VaultV2Snapshot } from "../../shared/vault-v2";

type Props = {
  connection: Connection; network: TestNetwork; idl: Idl; wallet: SigningWallet;
  snapshot: VaultV2Snapshot; mint: string; busy: boolean;
  run: (work: () => Promise<void>) => Promise<void>;
  submit: (tx: Transaction) => Promise<void>;
};

export default function VaultSwapControls({ connection, network, idl, wallet, snapshot, mint, busy, run, submit }: Props) {
  const [pool, setPool] = useState<string>(MARKET_POOLS[0].address);
  const [reverse, setReverse] = useState(false);
  const [amount, setAmount] = useState("");
  const [bps, setBps] = useState("50");
  const [quote, setQuote] = useState<SwapQuote | null>(null);
  const { strategy } = snapshot;
  const mintA = new PublicKey(mint);
  if (!strategy) return (
    <form className="week13-form" onSubmit={e => {
      e.preventDefault();
      void run(async () => submit(await configureVaultSwap(connection, wallet, idl, network, mintA, new PublicKey(pool.trim()))));
    }}>
      <label>CPMM-пул для Vault<input value={pool} required disabled={busy} onChange={e => setPool(e.target.value)} /></label>
      <button className="secondary" disabled={busy}>Подключить CPMM и создать резерв B</button>
    </form>
  );
  const outDecimals = reverse ? snapshot.decimals : strategy.decimalsB;
  return <>
    <h3>Swap из резервов Vault</h3>
    <form className="week13-form" onSubmit={e => {
      e.preventDefault();
      setQuote(null);
      void run(async () => {
        const market = await loadAmmMarket(connection, strategy.cpmmPool, network);
        setQuote(quoteSwap(market, wallet.publicKey, reverse ? strategy.mintB : mintA,
          parseUnits(amount, reverse ? strategy.decimalsB : snapshot.decimals), Number(bps)));
      });
    }}>
      <label>Направление<select value={reverse ? "BA" : "AB"} disabled={busy} onChange={e => { setReverse(e.target.value === "BA"); setQuote(null); }}>
        <option value="AB">A → B</option><option value="BA">B → A</option>
      </select></label>
      <label>Сумма обмена<input required inputMode="decimal" value={amount} disabled={busy} onChange={e => { setAmount(e.target.value); setQuote(null); }} /></label>
      <label>Slippage (bps)<input required type="number" min="1" max="500" value={bps} disabled={busy} onChange={e => { setBps(e.target.value); setQuote(null); }} /></label>
      <button className="secondary" disabled={busy}>Получить котировку Vault</button>
    </form>
    {quote && <>
      <p>Ожидается {formatUnits(quote.output, outDecimals)} · минимум {formatUnits(quote.minimum, outDecimals)}. Контракт также ограничивает отклонение от текущей цены пула.</p>
      <button className="primary" disabled={busy} onClick={() => void run(async () => {
        setQuote(null);
        await submit(await buildVaultSwap(connection, wallet, idl, network, mintA, snapshot, quote));
      })}>Подписать Swap через Vault</button>
    </>}
  </>;
}
