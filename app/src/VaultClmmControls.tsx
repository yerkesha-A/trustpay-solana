import { useState } from "react";
import { Connection, PublicKey, type Transaction } from "@solana/web3.js";
import type { Idl } from "@coral-xyz/anchor";
import { formatUnits, parseUnits } from "../../shared/defi";
import type { SigningWallet } from "../../shared/liquidity";
import { loadPosition, positionMarket, quotePositionAdd, quotePositionIncrease,
  quotePositionRemove, type PositionQuote } from "../../shared/positions";
import type { TestNetwork } from "../../shared/rpc";
import { buildCloseVaultClmm, buildVaultClmmPosition, configureVaultClmm } from "../../shared/vault-clmm";
import type { VaultV2Snapshot } from "../../shared/vault-v2";
import ChainLink from "./ChainLink";

type Props = {
  connection: Connection; network: TestNetwork; idl: Idl; wallet: SigningWallet;
  snapshot: VaultV2Snapshot; mint: string; busy: boolean;
  explorer: (id: string, kind?: string) => string;
  run: (work: () => Promise<void>) => Promise<void>;
  submit: (tx: Transaction) => Promise<void>;
};

type Operation = "increase" | "decrease" | "collect";
export default function VaultClmmControls({ connection, network, idl, wallet, snapshot, mint, busy, explorer, run, submit }: Props) {
  const [poolInput, setPoolInput] = useState("");
  const [mode, setMode] = useState<Operation>("increase");
  const [lower, setLower] = useState("0.9");
  const [upper, setUpper] = useState("1.1");
  const [a, setA] = useState("1");
  const [b, setB] = useState("1");
  const [percent, setPercent] = useState("100");
  const [rent, setRent] = useState("");
  const [preview, setPreview] = useState<{ quote: PositionQuote; decimals: [number, number]; rent: bigint } | null>(null);
  const { clmm } = snapshot;

  const invalidate = (update: (value: string) => void, value: string) => {
    update(value);
    setPreview(null);
  };
  if (!clmm) return (
    <form className="week13-form" onSubmit={e => {
      e.preventDefault();
      void run(async () => submit(await configureVaultClmm(connection, wallet, idl, network, snapshot, new PublicKey(poolInput.trim()))));
    }}>
      <label>CLMM-пул пары Vault<input value={poolInput} required disabled={busy} onChange={e => setPoolInput(e.target.value)} /></label>
      <button className="secondary" disabled={busy}>Подключить CLMM к Vault</button>
    </form>
  );

  const adding = !snapshot.positionOpen || mode === "increase";
  const budget = (value: string, decimals: number) => /^0(?:\.0+)?$/.test(value.trim()) ? 0n : parseUnits(value, decimals);
  async function calculate() {
    if (!clmm) return;
    const market = await positionMarket(connection, clmm.pool, network);
    const authority = snapshot.addresses.authority;
    const decimals: [number, number] = [market.decimalsA, market.decimalsB];
    let quote: PositionQuote;
    if (!snapshot.positionOpen) {
      quote = quotePositionAdd(market, authority, lower, upper, budget(a, decimals[0]), budget(b, decimals[1]), 50);
    } else {
      const position = await loadPosition(connection, authority, clmm.nftMint, network);
      if (adding) {
        quote = quotePositionIncrease(market, position, budget(a, decimals[0]), budget(b, decimals[1]), 50);
      } else {
        const n = Number(percent);
        if (mode === "decrease" && (!Number.isInteger(n) || n < 1 || n > 100)) throw Error("Введите долю от 1 до 100%.");
        const liquidity = mode === "collect" ? 0n : BigInt(position.state.liquidity.toString()) * BigInt(n) / 100n;
        if (mode === "decrease" && liquidity === 0n) throw Error("Слишком маленькая доля.");
        quote = quotePositionRemove(market, position, liquidity, 50);
      }
    }
    setPreview({ quote, decimals, rent: snapshot.positionOpen || !rent ? 0n : budget(rent, 9) });
  }
  return <>
    <h3>CLMM из резервов Vault</h3>
    <p>Пул <ChainLink value={clmm.pool.toBase58()} href={explorer(clmm.pool.toBase58(), "address")} /></p>
    {snapshot.positionOpen && <p>NFT позиции <ChainLink value={clmm.nftMint.toBase58()} href={explorer(clmm.nftMint.toBase58(), "address")} /> · Владелец PDA <ChainLink value={snapshot.addresses.authority.toBase58()} href={explorer(snapshot.addresses.authority.toBase58(), "address")} /></p>}
    <form className="week13-form" onSubmit={e => { e.preventDefault(); setPreview(null); void run(calculate); }}>
      {snapshot.positionOpen ? <label>Операция CLMM<select value={mode} disabled={busy} onChange={e => invalidate(x => setMode(x as Operation), e.target.value)}>
        <option value="increase">Добавить ликвидность</option>
        <option value="decrease">Вывести ликвидность</option>
        <option value="collect">Собрать комиссии</option>
      </select></label> : <>
        <label>Нижняя цена<input required value={lower} disabled={busy} onChange={e => invalidate(setLower, e.target.value)} /></label>
        <label>Верхняя цена<input required value={upper} disabled={busy} onChange={e => invalidate(setUpper, e.target.value)} /></label>
        <label>Пополнение PDA для rent, SOL<input inputMode="decimal" value={rent} disabled={busy} onChange={e => invalidate(setRent, e.target.value)} placeholder="0" /></label>
      </>}
      {adding && <>
        <label>Бюджет token 0 пула<input required value={a} inputMode="decimal" disabled={busy} onChange={e => invalidate(setA, e.target.value)} /></label>
        <label>Бюджет token 1 пула<input required value={b} inputMode="decimal" disabled={busy} onChange={e => invalidate(setB, e.target.value)} /></label>
      </>}
      {snapshot.positionOpen && mode === "decrease" && <label>Доля вывода (%)<input required type="number" min="1" max="100" value={percent} disabled={busy} onChange={e => invalidate(setPercent, e.target.value)} /></label>}
      <button className="secondary" disabled={busy}>Рассчитать CLMM Vault</button>
    </form>
    {preview && <>
      <p>Ticks {preview.quote.tickLower} … {preview.quote.tickUpper} · L {preview.quote.liquidity.toString()}</p>
      <p>{preview.quote.kind === "add" ? "Максимум списания" : "Минимум получения"} {formatUnits(preview.quote.limitA, preview.decimals[0])} / {formatUnits(preview.quote.limitB, preview.decimals[1])} · slippage 50 bps</p>
      <button className="primary" disabled={busy} onClick={() => void run(async () => {
        setPreview(null);
        const built = await buildVaultClmmPosition(connection, wallet, idl, network, new PublicKey(mint), snapshot, preview.quote, preview.rent);
        await submit(built.tx);
      })}>Подписать CLMM через Vault</button>
    </>}
    {snapshot.positionOpen && <>
      <button className="secondary" disabled={busy} onClick={() => void run(async () => {
        setPreview(null);
        await submit(await buildCloseVaultClmm(connection, wallet, idl, network, snapshot));
      })}>Закрыть позицию после полного вывода</button>
      <p>Для смены диапазона выведите ликвидность, закройте позицию и откройте новую.</p>
    </>}
  </>;
}
