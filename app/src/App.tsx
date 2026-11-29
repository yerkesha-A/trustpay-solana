import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useAnchorWallet } from "@solana/wallet-adapter-react";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import {
  ShieldCheck,
  LayoutDashboard,
  ArrowUpRight,
  Plus,
  RefreshCw,
  LockKeyhole,
  CircleCheck,
  Wallet,
  Moon,
  Sun,
  ExternalLink,
  X,
} from "lucide-react";
import {
  act,
  configured,
  confirm,
  connection,
  create,
  explorer,
  network,
  Order,
  program,
  short,
} from "./chain";
import { getMint } from "@solana/spl-token";
import type { ConfirmedSignatureInfo } from "@solana/web3.js";
import ChainLink from "./ChainLink";
import RpcSectionBoundary from "./RpcSectionBoundary";
const RpcDashboard = lazy(() => import("./RpcDashboard"));
const LiquidityPanel = lazy(() => import("./LiquidityPanel"));
const DeFiPanel = lazy(() => import("./DeFiPanel"));
const PaymentsPanel = lazy(() => import("./PaymentsPanel"));
const PositionsPanel = lazy(() => import("./PositionsPanel"));
const labels: Record<string, string> = {
  funded: "В работе",
  submitted: "На проверке",
  cancelApproved: "Отмена согласована",
  paid: "Оплачен",
  refunded: "Возвращён",
};
const sections = [
  { id: "projects", label: "Обзор проектов", icon: LayoutDashboard },
  { id: "payments", label: "Stablecoin Payments", icon: Wallet },
  { id: "dashboard", label: "RPC Dashboard", icon: LayoutDashboard },
  { id: "defi", label: "DeFi · Raydium", icon: ArrowUpRight },
  { id: "liquidity", label: "DeFi / Liquidity", icon: LockKeyhole },
  { id: "positions", label: "CLMM Positions", icon: ArrowUpRight },
] as const;

export default function App() {
  const wallet = useAnchorWallet();
  const [view, setView] = useState<(typeof sections)[number]["id"]>("projects");
  const address = wallet?.publicKey.toBase58();
  const [balance, setBalance] = useState<{ address: string; value: number | null }>();
  const request = useRef(0);
  const currentWallet = useRef(wallet);
  const transaction = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const [role, setRole] = useState<"client" | "freelancer">("client"),
    [orders, setOrders] = useState<Order[]>([]),
    [decimals, setDecimals] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [signature, setSignature] = useState(""),
    [modal, setModal] = useState(false),
    [detail, setDetail] = useState<Order | null>(null),
    [dark, setDark] = useState(false),
    [tab, setTab] = useState("Все заказы");
  const [history, setHistory] = useState<ConfirmedSignatureInfo[]>([]),
    [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [ordersError, setOrdersError] = useState("");
  const dialogOpen = Boolean(modal || detail);
  useEffect(() => {
    if (dialogOpen) dialog.current?.showModal();
  }, [dialogOpen]);
  useEffect(() => {
    if (!address || !wallet) return;
    let current = true;
    const owner = wallet.publicKey;
    const update = () => {
      connection.getBalance(owner)
        .then(value => { if (current) setBalance({ address, value }); })
        .catch(() => { if (current) setBalance({ address, value: null }); });
    };
    update();
    window.addEventListener("trustpay:transaction-confirmed", update);
    return () => {
      current = false;
      window.removeEventListener("trustpay:transaction-confirmed", update);
    };
  }, [address, wallet]);
  useEffect(() => {
    setHistory([]);
    setHistoryError("");
    if (!detail) return;
    let current = true;
    setHistoryLoading(true);
    connection
      .getSignaturesForAddress(detail.publicKey, { limit: 20 })
      .then((rows) => {
        if (current) setHistory(rows);
      })
      .catch((e) => {
        if (current) setHistoryError(String(e));
      })
      .finally(() => {
        if (current) setHistoryLoading(false);
      });
    return () => {
      current = false;
    };
  }, [detail]);
  const refresh = useCallback(async () => {
    const id = ++request.current;
    if (!wallet || !configured) {
      setLoading(false);
      setOrders([]);
      return;
    }
    setLoading(true);
    setOrdersError("");
    try {
      const p = program(wallet);
      if (!(await connection.getAccountInfo(p.programId)))
        throw new Error("Программа ещё не развёрнута в выбранной сети.");
      const all = (await (p.account as any).order.all()) as Order[];
      const mine = all.filter(
        (o) =>
          o.account.client.equals(wallet.publicKey) ||
          o.account.freelancer.equals(wallet.publicKey),
      );
      const mints = [...new Set(mine.map((o) => o.account.mint.toBase58()))];
      const entries = await Promise.all(
        mints.map(
          async (mint) =>
            [
              mint,
              (
                await getMint(
                  connection,
                  mine.find((o) => o.account.mint.toBase58() === mint)!.account
                    .mint,
                )
              ).decimals,
            ] as const,
        ),
      );
      if (id !== request.current) return;
      setDecimals(Object.fromEntries(entries));
      setOrders(mine);
    } catch (e) {
      if (id === request.current) setOrdersError(String(e));
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, [wallet]);
  useEffect(() => {
    currentWallet.current = wallet;
    setOrders([]);
    setModal(false);
    setDetail(null);
    setError("");
    setOrdersError("");
    setBalance(undefined);
    setSignature("");
    setNotice("");
    void refresh();
  }, [refresh, wallet]);
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  }, [dark]);
  const run = async (fn: () => Promise<string>) => {
    if (transaction.current) return;
    transaction.current = true;
    setBusy(true);
    setError("");
    setSignature("");
    setNotice("Подтвердите транзакцию в Phantom…");
    try {
      const sig = await fn();
      if (currentWallet.current === wallet) {
        setSignature(sig);
        setNotice("Транзакция отправлена. Ожидаем подтверждения…");
      }
      await confirm(sig);
      window.dispatchEvent(
        new CustomEvent("trustpay:transaction-confirmed", {
          detail: { network, signature: sig },
        }),
      );
      if (currentWallet.current !== wallet) return;
      setNotice("Транзакция подтверждена");
      setModal(false);
      setDetail(null);
      await refresh();
    } catch (e) {
      if (currentWallet.current === wallet) {
        setError(e instanceof Error && /reject|declin|cancel|4001/i.test(e.message)
          ? "Подпись отклонена. Проверьте заказ и повторите попытку."
          : String(e));
        setNotice("");
      }
    } finally {
      transaction.current = false;
      setBusy(false);
    }
  };
  const visible = orders.filter(
    (o) => wallet && o.account[role].equals(wallet.publicKey),
  );
  const active = visible.filter(
    (o) => !["paid", "refunded"].includes(Object.keys(o.account.status)[0]),
  );
  const filtered = visible.filter(
    (o) =>
      tab === "Все заказы" ||
      (tab === "Активные" ? active.includes(o) : !active.includes(o)),
  );
  const amount = (o: Order) => {
    const d = decimals[o.account.mint.toBase58()];
    if (d === undefined) return o.account.amount.toString() + " units";
    const value = BigInt(o.account.amount.toString()),
      base = 10n ** BigInt(d);
    return `${value / base}${d ? "." + (value % base).toString().padStart(d, "0").replace(/0+$/, "") : ""}`.replace(
      /\.$/,
      "",
    );
  };
  return (
    <div className="shell">
      <aside>
        <a className="brand" href="/">
          <span className="brand-icon">
            <ShieldCheck size={25} />
          </span>
          TrustPay<span className="dot">.</span>
        </a>
        <nav className="desktop-sections" aria-label="Разделы TrustPay">
          {sections.map(({ id, label, icon: Icon }) => (
            <button key={id} className={view === id ? "nav active" : "nav"}
              aria-current={view === id ? "page" : undefined} onClick={() => setView(id)}>
              <Icon size={18} aria-hidden="true" /> {label}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="security">
            <LockKeyhole size={21} />
            <strong>Escrow</strong>
            <p>Тестовые токены хранятся в escrow до подтверждения работы.</p>
            <small>Независимый аудит не проводился</small>
          </div>
          <div className="network">
            <i />
            {network === "devnet" ? "Solana Devnet" : "Local validator"}
            <span>TEST ONLY</span>
          </div>
        </div>
      </aside>
      <main>
        <header>
          <div className="breadcrumb">
            <span className="network-chip">{network === "devnet" ? "Devnet" : "Localnet"}</span>
            <span className="section-location">{sections.find(section => section.id === view)?.label}</span>
          </div>
          <div className="header-actions">
            <button
              className="icon"
              aria-label="Переключить тему"
              onClick={() => setDark(!dark)}
            >
              {dark ? <Sun size={19} /> : <Moon size={19} />}
            </button>
            <WalletMultiButton />
          </div>
        </header>
        <div className="content">
          <nav className="mobile-sections" aria-label="Разделы TrustPay">
            {sections.map(({ id, label }) => (
              <button key={id} aria-current={view === id ? "page" : undefined}
                onClick={() => setView(id)}>{label}</button>
            ))}
          </nav>
          {view === "payments" || view === "positions" ? (
            <RpcSectionBoundary key={view}><Suspense fallback={<p>Загрузка…</p>}>
              {view === "payments" ? <PaymentsPanel key={wallet?.publicKey.toBase58() || "disconnected"}/> : <PositionsPanel key={wallet?.publicKey.toBase58() || "disconnected"}/>}
            </Suspense></RpcSectionBoundary>
          ) : view === "liquidity" ? (
            <RpcSectionBoundary key="liquidity">
              <Suspense fallback={<p>Загрузка Liquidity…</p>}>
                <LiquidityPanel
                  key={wallet?.publicKey.toBase58() || "disconnected"}
                  onLp={() => setView("defi")}
                />
              </Suspense>
            </RpcSectionBoundary>
          ) : view === "dashboard" ? (
            <RpcSectionBoundary key="dashboard">
              <Suspense fallback={<p>Загрузка RPC Dashboard…</p>}>
                <RpcDashboard
                  key={wallet?.publicKey.toBase58() || "disconnected"}
                />
              </Suspense>
            </RpcSectionBoundary>
          ) : view === "defi" ? (
            <RpcSectionBoundary key="defi">
              <Suspense fallback={<p>Загрузка DeFi…</p>}>
                <DeFiPanel
                  key={wallet?.publicKey.toBase58() || "disconnected"}
                />
              </Suspense>
            </RpcSectionBoundary>
          ) : (
            <>
              <div className="intro">
                <div>
                  <h1>Escrow для фриланса</h1>
                  <p>Зарезервируйте тестовые SPL-токены и выплатите их после приёмки работы.</p>
                </div>
                <button
                  className="primary"
                  disabled={!wallet || !configured || busy}
                  onClick={() => { setError(""); setModal(true); }}
                >
                  <Plus size={18} />
                  Создать заказ
                </button>
              </div>
              <section className="wallet-overview" aria-label="Баланс кошелька">
                <div className="wallet-overview-main">
                  <span className="stat-icon"><Wallet size={20} /></span>
                  <div>
                    <span className="wallet-label">Кошелёк для тестовых платежей</span>
                    {address ? <ChainLink key={address} value={address} href={explorer(address, "address")} />
                      : <strong>Подключите Phantom</strong>}
                  </div>
                </div>
                <div>
                  <span className="wallet-label">Доступно</span>
                  <strong aria-live="polite">{!address ? "—" : balance?.address !== address
                    ? "Загрузка…" : balance.value === null ? "RPC недоступен"
                    : `${(balance.value / 1_000_000_000).toLocaleString("ru-RU", { maximumFractionDigits: 9 })} SOL`}</strong>
                </div>
                <button className="secondary" onClick={() => setView("dashboard")}>Балансы и история</button>
              </section>
              <div className="role-switch">
                <button
                  aria-pressed={role === "client"}
                  className={role === "client" ? "selected" : ""}
                  onClick={() => setRole("client")}
                >
                  Я заказчик
                </button>
                <button
                  aria-pressed={role === "freelancer"}
                  className={role === "freelancer" ? "selected" : ""}
                  onClick={() => setRole("freelancer")}
                >
                  Я исполнитель
                </button>
              </div>
              <section className="stats">
                <div>
                  <span className="stat-icon">
                    <LayoutDashboard size={20} />
                  </span>
                  <p>Всего проектов</p>
                  <strong>{wallet && !loading && !ordersError ? visible.length : "—"}</strong>
                  <small>В выбранной роли</small>
                </div>
                <div>
                  <span className="stat-icon amber">
                    <LockKeyhole size={20} />
                  </span>
                  <p>Активные escrow</p>
                  <strong>{wallet && !loading && !ordersError ? active.length : "—"}</strong>
                  <small>Средства под защитой контракта</small>
                </div>
                <div>
                  <span className="stat-icon blue">
                    <CircleCheck size={20} />
                  </span>
                  <p>Завершённые проекты</p>
                  <strong>
                    {wallet && !loading && !ordersError ? visible
                      .filter((o) => "paid" in o.account.status)
                      .length : "—"}
                  </strong>
                  <small>Результат принят и оплачен</small>
                </div>
              </section>
              <section className="projects">
                <div className="section-heading">
                  <div>
                    <h2>
                      Мои проекты <span>{wallet && !loading && !ordersError ? visible.length : "—"}</span>
                    </h2>

                  </div>
                  <button
                    className="secondary"
                    disabled={loading || busy || !wallet || !configured}
                    onClick={() => { void refresh(); }}
                  >
                    <RefreshCw size={15} className={loading ? "spin" : ""} />{" "}
                    Обновить
                  </button>
                </div>
                <div className="tabs">
                  {["Все заказы", "Активные", "Завершённые"].map((t) => (
                    <button
                      key={t}
                      aria-pressed={tab === t}
                      className={tab === t ? "selected" : ""}
                      onClick={() => setTab(t)}
                    >
                      {t}
                    </button>
                  ))}
                </div>
                {!configured && (
                  <div className="setup">
                    Программа ещё не настроена. Выполните anchor build, anchor
                    keys sync, npm run sync:idl и укажите program ID в
                    app/.env.local.
                  </div>
                )}
                {(ordersError || (!dialogOpen && error)) && (
                  <div className="error" role="alert">
                    {ordersError || error}
                  </div>
                )}
                {notice && (
                  <div className="notice" role="status">
                    {notice}
                  </div>
                )}
                {signature && (
                  <a
                    className="tx"
                    target="_blank"
                    rel="noreferrer"
                    href={explorer(signature)}
                  >
                    Транзакция: {short(signature)} <ExternalLink size={14} />
                  </a>
                )}
                {loading ? (
                  <div className="empty" role="status">Загрузка данных из Solana…</div>
                ) : ordersError && orders.length === 0 ? (
                  <div className="empty">Заказы недоступны. Попробуйте обновить список.</div>
                ) : filtered.length === 0 ? (
                  <div className="empty">
                    <div className="empty-icon">
                      <Wallet size={29} />
                      <span>
                        <ShieldCheck size={16} />
                      </span>
                    </div>
                    <h3>
                      {wallet
                        ? "Нет заказов"
                        : "Кошелёк не подключён"}
                    </h3>
                    <p>
                      {wallet
                        ? "В выбранной категории нет заказов."
                        : "Подключите Phantom, чтобы увидеть заказы."}
                    </p>
                    {!wallet ? (
                      <WalletMultiButton />
                    ) : (
                      <button
                        className="primary"
                        disabled={!configured || busy}
                        onClick={() => { setError(""); setModal(true); }}
                      >
                        <Plus size={17} />
                        Создать первый заказ
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="order-list">
                    {filtered.map((o) => (
                      <button
                        className="order-row"
                        key={o.publicKey.toBase58()}
                        onClick={() => { setError(""); setDetail(o); }}
                      >
                        <span className="project-icon">
                          {o.account.title.slice(0, 1).toUpperCase()}
                        </span>
                        <span>
                          <strong>{o.account.title}</strong>
                          <small>
                            #{o.account.id.toString()} ·{" "}
                            {short(
                              o.account[
                                role === "client" ? "freelancer" : "client"
                              ].toBase58(),
                            )}
                          </small>
                        </span>
                        <span className="badge" data-status={Object.keys(o.account.status)[0]}>
                          {labels[Object.keys(o.account.status)[0]]}
                        </span>
                        <span className="money">
                          {amount(o)}
                          <small>{short(o.account.mint.toBase58())}</small>
                        </span>
                        <ArrowUpRight size={18} />
                      </button>
                    ))}
                  </div>
                )}
              </section>
            </>
          )}
          <footer>
            <span>© TrustPay</span>
            <span>
              Solana <i /> Только Localnet / Devnet
            </span>
          </footer>
        </div>
      </main>
      {(modal || detail) && (
          <dialog
            ref={dialog}
            className="dialog"
            onCancel={(event) => {
              event.preventDefault();
              if (!busy) {
                setModal(false);
                setDetail(null);
              }
            }}
            aria-label={modal ? "Создать заказ" : "Детали заказа"}
          >
            <button
              className="close icon"
              disabled={busy}
              aria-label="Закрыть"
              onClick={() => {
                setModal(false);
                setDetail(null);
              }}
            >
              <X />
            </button>
            {modal ? (
              <>
                <h2>Новый escrow-заказ</h2>
                <p>Создание и оплата выполняются одной транзакцией.</p>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const data = new FormData(e.currentTarget);
                    const title = String(data.get("title")).trim();
                    if (!wallet || !title || new TextEncoder().encode(title).length > 120) {
                      setError("Введите название длиной до 120 байт UTF-8.");
                      return;
                    }
                    void run(() =>
                      create(
                        wallet,
                        title,
                        String(data.get("freelancer")).trim(),
                        String(data.get("mint")).trim(),
                        String(data.get("amount")).trim().replace(",", "."),
                      ),
                    );
                  }}
                >
                  <label>
                    Название
                    <input name="title" required maxLength={120} />
                  </label>
                  <label>
                    Кошелёк исполнителя
                    <input
                      name="freelancer"
                      required
                      placeholder="Solana public key"
                    />
                  </label>
                  <label>
                    Mint тестового SPL-токена
                    <input
                      name="mint"
                      required
                      defaultValue={import.meta.env.VITE_TEST_MINT || ""}
                    />
                  </label>
                  <label>
                    Сумма
                    <input
                      name="amount"
                      required
                      inputMode="decimal"
                      placeholder="100.00"
                    />
                  </label>
                  <p className="warning">
                    Отмена требует согласия исполнителя до сдачи работы. После
                    сдачи доступна только выплата. Арбитража и автоматического
                    возврата нет. Потребуются тестовые SOL для комиссии.
                  </p>
                  <button className="primary" disabled={busy}>
                    Создать и внести токены
                  </button>
                </form>
              </>
            ) : (
              detail && (
                <>
                  <h2>{detail.account.title}</h2>
                  <span className="badge">
                    {labels[Object.keys(detail.account.status)[0]]}
                  </span>
                  <dl>
                    {[
                      ["Заказчик", detail.account.client.toBase58()],
                      ["Исполнитель", detail.account.freelancer.toBase58()],
                      ["Mint", detail.account.mint.toBase58()],
                      ["Сумма", amount(detail)],
                    ].map(([k, v]) => (
                      <div key={k}>
                        <dt>{k}</dt>
                        <dd>{k === "Сумма" ? v : <ChainLink key={v} value={v} href={explorer(v, "address")} />}</dd>
                      </div>
                    ))}
                  </dl>
                  <div className="order-address">Заказ <ChainLink key={detail.publicKey.toBase58()}
                    value={detail.publicKey.toBase58()} href={explorer(detail.publicKey.toBase58(), "address")} /></div>
                  <h3 className="history-title">Транзакции заказа</h3>
                  {historyLoading ? (
                    <p>Загрузка истории…</p>
                  ) : historyError ? (
                    <p role="alert">История недоступна. Откройте заказ повторно.</p>
                  ) : history.length === 0 ? (
                    <p>RPC не вернул историю транзакций.</p>
                  ) : (
                    <ul className="history">
                      {history.map((tx) => (
                        <li key={tx.signature}>
                          <ChainLink value={tx.signature} href={explorer(tx.signature)} />
                          {tx.blockTime != null && <time dateTime={new Date(tx.blockTime * 1000).toISOString()}>
                            {new Date(tx.blockTime * 1000).toLocaleString("ru-RU")}
                          </time>}
                          <span>
                            {tx.err
                              ? "Ошибка"
                              : tx.confirmationStatus === "finalized"
                                ? "Финализирована"
                                : tx.confirmationStatus === "confirmed"
                                  ? "Подтверждена"
                                  : "Подтверждается"}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className="actions">
                    {wallet &&
                      detail.account.freelancer.equals(wallet.publicKey) &&
                      "funded" in detail.account.status && (
                        <>
                          <button
                            className="primary"
                            disabled={busy}
                            onClick={() =>
                              void run(() => act(wallet, detail, "submitWork"))
                            }
                          >
                            Работа выполнена
                          </button>
                          <button
                            className="secondary"
                            disabled={busy}
                            onClick={() =>
                              void run(() => act(wallet, detail, "allowCancel"))
                            }
                          >
                            Согласовать отмену
                          </button>
                        </>
                      )}
                    {wallet &&
                      detail.account.client.equals(wallet.publicKey) &&
                      "submitted" in detail.account.status && (
                        <button
                          className="primary"
                          disabled={busy}
                          onClick={() =>
                            void run(() => act(wallet, detail, "release"))
                          }
                        >
                          Принять работу и выплатить
                        </button>
                      )}
                    {wallet &&
                      detail.account.client.equals(wallet.publicKey) &&
                      "cancelApproved" in detail.account.status && (
                        <button
                          className="primary"
                          disabled={busy}
                          onClick={() =>
                            void run(() => act(wallet, detail, "refund"))
                          }
                        >
                          Вернуть средства
                        </button>
                      )}
                  </div>
                  <p className="warning">
                    Арбитража нет. Отмена возможна с согласия исполнителя
                    до сдачи работы.
                  </p>
                </>
              )
            )}
            {error && (
              <div className="error" role="alert">
                {error}
              </div>
            )}
            {busy && <p role="status">{notice}</p>}
          </dialog>
      )}
    </div>
  );
}
