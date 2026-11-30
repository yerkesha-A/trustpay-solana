import { useState } from "react";
import { useAnchorWallet } from "@solana/wallet-adapter-react";
import { Connection, PublicKey, VersionedTransaction, type Transaction } from "@solana/web3.js";
import type { Idl } from "@coral-xyz/anchor";
import { formatUnits, parseUnits } from "../../shared/defi";
import { sendVaultTransaction, sendVersionedVaultTransaction } from "../../shared/liquidity";
import { readProgram, safeRpcError, type TestNetwork } from "../../shared/rpc";
import { buildVaultV2Transaction, loadVaultV2, quoteVaultV2, type VaultV2Snapshot } from "../../shared/vault-v2";
import VaultClmmControls from "./VaultClmmControls";
import VaultSwapControls from "./VaultSwapControls";
import ChainLink from "./ChainLink";
import rawIdl from "./idl.json";

const idl = rawIdl as Idl;
type Props = {
  connection: Connection;
  network: TestNetwork;
  mint: string;
  explorer: (id: string, kind?: string) => string;
};

export default function VaultV2Panel({ connection, network, mint, explorer }: Props) {
  const wallet = useAnchorWallet();
  const owner = wallet?.publicKey.toBase58();
  const [operator, setOperator] = useState(owner ?? "");
  const [activeOperator, setActiveOperator] = useState("");
  const [snapshot, setSnapshot] = useState<VaultV2Snapshot | null>();
  const [direction, setDirection] = useState<"deposit" | "withdraw">("deposit");
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [signature, setSignature] = useState("");
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setNotice("");
    setError("");
    try { await work(); } catch (e) { setError(safeRpcError(e)); } finally { setBusy(false); }
  }
  async function refresh(operatorKey: string) {
    if (!wallet) return;
    const data = await loadVaultV2(
      connection, readProgram(connection, idl), new PublicKey(operatorKey), new PublicKey(mint), wallet.publicKey,
    );
    setSnapshot(data);
    setActiveOperator(operatorKey);
  }
  let preview: bigint | null = null;
  let previewB = 0n;
  let parsed = 0n;
  if (snapshot && !snapshot.positionOpen && amount) {
    try {
      parsed = parseUnits(amount, snapshot.decimals);
      if (snapshot.strategy && snapshot.assetsB > 0n && direction === "withdraw" && snapshot.supply > 0n) {
        preview = parsed * snapshot.assets / snapshot.supply;
        previewB = parsed * snapshot.assetsB / snapshot.supply;
        if (preview + previewB === 0n) preview = null;
      } else preview = quoteVaultV2(snapshot, direction, parsed);
    } catch { /* The form stays disabled until the estimate is valid. */ }
  }
  async function transact(kind: "initialize" | "deposit" | "withdraw") {
    if (!wallet || (kind !== "initialize" && preview === null)) return;
    setSignature("");
    const tx = await buildVaultV2Transaction(
      connection, wallet, idl, network, new PublicKey(activeOperator), new PublicKey(mint),
      kind, parsed, preview ?? 0n,
      kind === "withdraw" && snapshot?.strategy && snapshot.assetsB > 0n
        ? { mintB: snapshot.strategy.mintB, minB: previewB } : undefined,
    );
    await submit(tx);
  }
  async function submit(tx: Transaction | VersionedTransaction) {
    if (!wallet) return;
    setSignature("");
    if (tx instanceof VersionedTransaction)
      await sendVersionedVaultTransaction(connection, wallet, tx, setSignature, network);
    else await sendVaultTransaction(connection, wallet, tx, setSignature, true);
    setNotice("Транзакция подтверждена.");
    setAmount("");
    await refresh(activeOperator);
  }
  return (
    <section className="projects week13-card rpc-vault">
      <h2>Liquidity Vault V2</h2>
      <p>Пропорциональные shares и отдельная карточка операций каждого владельца. Для выбора mint используйте поле Underlying mint выше.</p>
      <form className="week13-form" onSubmit={e => {
        e.preventDefault();
        setSnapshot(undefined);
        setActiveOperator("");
        void run(() => refresh(operator.trim()));
      }}>
        <label>Оператор Vault V2<input required value={operator} disabled={busy} onChange={e => setOperator(e.target.value)} /></label>
        <button className="secondary" disabled={busy || !wallet || !mint}>Загрузить Vault V2</button>
      </form>
      {snapshot === null && <p>Vault V2 для этой пары оператора и mint ещё не создан.</p>}
      {snapshot === null && owner === activeOperator && (
        <button className="secondary" disabled={busy} onClick={() => void run(() => transact("initialize"))}>Создать Vault V2</button>
      )}
      {snapshot && <>
        <p>Vault PDA <ChainLink value={snapshot.addresses.vault.toBase58()} href={explorer(snapshot.addresses.vault.toBase58(), "address")} /></p>
        <p>Учтённый резерв {formatUnits(snapshot.assets, snapshot.decimals)} · Всего shares {formatUnits(snapshot.supply, snapshot.decimals)} · Мои shares {formatUnits(snapshot.shares, snapshot.decimals)}</p>
        {snapshot.strategy && <p>Учтённый резерв B {formatUnits(snapshot.assetsB, snapshot.strategy.decimalsB)}</p>}
        {snapshot.positionOpen ? <p>Депозиты, погашение и Swap доступны после закрытия CLMM-позиции.</p> : snapshot.assetsB > 0n && <p>Пока Vault держит B, доступны погашение в A/B и обратный Swap.</p>}
        {snapshot.card && <p>UserCard <ChainLink value={snapshot.userCard.toBase58()} href={explorer(snapshot.userCard.toBase58(), "address")} /> · Внесено {formatUnits(BigInt(snapshot.card.depositedA.toString()), snapshot.decimals)} · Выведено {formatUnits(BigInt(snapshot.card.withdrawnA.toString()), snapshot.decimals)}</p>}
        <form className="week13-form" onSubmit={e => { e.preventDefault(); void run(() => transact(direction)); }}>
          <label>Операция Vault V2<select disabled={busy} value={direction} onChange={e => { setDirection(e.target.value === "deposit" ? "deposit" : "withdraw"); setAmount(""); }}>
            <option value="deposit">Депозит</option><option value="withdraw">Вывод shares</option>
          </select></label>
          <label>{direction === "deposit" ? "Сумма токенов" : "Количество shares"}<input required inputMode="decimal" value={amount} disabled={busy} onChange={e => setAmount(e.target.value)} /></label>
          <button className="primary" disabled={busy || preview === null || parsed > (direction === "deposit" ? snapshot.tokens : snapshot.shares)}>Подписать операцию Vault V2</button>
        </form>
        {preview !== null && <p>Минимум получения {formatUnits(preview, snapshot.decimals)} {direction === "deposit" ? "shares" : "A"}
          {snapshot.strategy && direction === "withdraw" && snapshot.assetsB > 0n && <> · {formatUnits(previewB, snapshot.strategy.decimalsB)} B</>}
        </p>}
        {wallet && owner === activeOperator && !snapshot.positionOpen && <VaultSwapControls key={activeOperator} connection={connection} network={network} idl={idl}
          wallet={wallet} snapshot={snapshot} mint={mint} busy={busy} run={run} submit={submit} />}
        {wallet && owner === activeOperator && snapshot.strategy && <VaultClmmControls key={activeOperator}
          connection={connection} network={network} idl={idl} wallet={wallet} snapshot={snapshot} mint={mint}
          busy={busy} explorer={explorer} run={run} submit={submit} />}
      </>}
      {error && <div className="error" role="alert">{error}</div>}
      {notice && <div className="notice" role="status">{notice}</div>}
      {signature && <a className="tx" href={explorer(signature, "tx")} rel="noreferrer" target="_blank">Транзакция Vault V2 в Explorer</a>}
    </section>
  );
}
