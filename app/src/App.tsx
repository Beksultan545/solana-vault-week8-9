import { lazy, Suspense, useState } from "react";
import { EXPLORER, IS_DEMO, TOKEN_SYMBOL } from "./config";
import { formatAmount } from "./lib/amount";
import { previewWithdraw } from "./lib/math";
import { displayWithUnit, estimateOrder } from "./lib/portfolio";
import { useVaultSession } from "./lib/useVaultSession";
import { deposit, vaultPda, withdraw, type UserView, type VaultView } from "./lib/vault";
import type { BrowserWallet } from "./lib/wallet";

const MarketDesk = lazy(() => import("./components/AdminPanel"));
const brief = (address: string) => `${address.slice(0, 5)}…${address.slice(-4)}`;

function Assets({ vault, user }: { vault: VaultView; user: UserView | null }) {
  const amount = (value: bigint) => displayWithUnit(value, vault.decimals, TOKEN_SYMBOL);
  return (
    <dl className="assets">
      <div><dt>Әмияндағы токен</dt><dd>{user ? amount(user.tokens) : "—"}</dd></div>
      <div><dt>Менің үлесім</dt><dd>{user ? displayWithUnit(user.shares, vault.shareDecimals, "share") : "—"}</dd></div>
      <div>
        <dt>{vault.inMarket ? "CLMM-ге дейінгі үлес құны" : "Үлестің токенмен құны"}</dt>
        <dd>{user ? amount(previewWithdraw(user.shares, vault.totalTokens, vault.totalShares)) : "—"}</dd>
      </div>
      <div><dt>Желі комиссиясына</dt><dd>{user ? `${user.sol.toFixed(4)} SOL` : "—"}</dd></div>
    </dl>
  );
}

type Session = ReturnType<typeof useVaultSession>;

function Order({ wallet, user, vault, pending, run }: {
  wallet: BrowserWallet;
  user: UserView;
  vault: VaultView;
  pending?: string;
  run: Session["run"];
}) {
  const [mode, setMode] = useState<"deposit" | "withdraw">("deposit");
  const [input, setInput] = useState("");
  const isDeposit = mode === "deposit";
  const inDecimals = isDeposit ? vault.decimals : vault.shareDecimals;
  const balance = isDeposit ? user.tokens : user.shares;
  const estimate = estimateOrder(mode, input, inDecimals, balance, vault.totalTokens, vault.totalShares);
  const estimateError = estimate?.error;
  const paused = vault.inMarket || !!pending;
  const label = isDeposit ? "Токен салу" : "Токен шығару";

  return (
    <form className="order" onSubmit={async (event) => {
      event.preventDefault();
      if (paused || !estimate || "error" in estimate) return;
      const { amount } = estimate;
      if (await run(label, () => isDeposit ? deposit(wallet, amount, !user.card) : withdraw(wallet, amount))) {
        setInput("");
      }
    }}>
      <div className="toggle" aria-label="Операция түрі">
        {(["deposit", "withdraw"] as const).map((option) => (
          <button key={option} type="button" aria-pressed={mode === option} disabled={!!pending}
            onClick={() => { setMode(option); setInput(""); }}>
            {option === "deposit" ? "Салу" : "Шығару"}
          </button>
        ))}
      </div>
      <label htmlFor="order-amount">{isDeposit ? `Салатын ${TOKEN_SYMBOL}` : "Қайтаратын үлес (share)"}</label>
      <div className="input-group">
        <input id="order-amount" value={input} placeholder="0" inputMode="decimal" maxLength={32} disabled={paused}
          onChange={(event) => setInput(event.target.value)} aria-invalid={!!estimateError} />
        <button type="button" className="text-button" disabled={paused || balance === 0n}
          onClick={() => setInput(formatAmount(balance, inDecimals))}>Барлығы</button>
      </div>
      <p className="hint">Қолжетімді {displayWithUnit(balance, inDecimals, isDeposit ? TOKEN_SYMBOL : "share")}</p>
      {estimateError && <p className="error" role="status">{estimateError}</p>}
      <div className="order-result">
        <span>Алдын ала есеп</span>
        <output aria-live="polite">
          {estimate && !("error" in estimate)
            ? displayWithUnit(estimate.result, isDeposit ? vault.shareDecimals : vault.decimals, isDeposit ? "share" : TOKEN_SYMBOL)
            : "—"}
        </output>
      </div>
      {isDeposit && !user.card && <p className="hint">Алғашқы салыммен бірге жеке карточка ашылады. Екеуі бір транзакцияда орындалады.</p>}
      {!isDeposit && !user.card && <p className="hint">Шығару үшін жеке карточка қажет. Алғашқы салым оны автоматты түрде ашады.</p>}
      {vault.inMarket && <p className="notice">Әкімші активтерді қайтадан TOKEN_A түріне ауыстырып, есепті жаңартқан соң салу мен шығару қолжетімді болады.</p>}
      <button className="wide" disabled={paused || !estimate || !!estimateError || (!isDeposit && !user.card)}>{label}</button>
    </form>
  );
}

export default function App() {
  const session = useVaultSession();
  const { wallet, vault, user, pending, notice, receipts } = session;
  const [panel, setPanel] = useState<"account" | "market">("account");
  const mainBalance = vault && displayWithUnit(vault.totalTokens, vault.decimals, TOKEN_SYMBOL);
  return (
    <div className="shell">
      <header className="site-header">
        <a className="brand" href={IS_DEMO ? "?vault=demo" : "?vault=raydium"}>
          <span className="brand-mark" aria-hidden="true">▥</span> Liquidity Vault
        </a>
        <nav aria-label="Қойма таңдауы">
          <a href="?vault=raydium" aria-current={!IS_DEMO ? "page" : undefined}>Raydium</a>
          <a href="?vault=demo" aria-current={IS_DEMO ? "page" : undefined}>Демо қойма</a>
        </nav>
        <div className="wallet-tools">
          {wallet ? (
            <>
              <a href={EXPLORER("address", wallet.publicKey.toBase58())} target="_blank" rel="noreferrer">
                {brief(wallet.publicKey.toBase58())}
              </a>
              <button className="secondary" disabled={!!pending} onClick={session.disconnect}>Ажырату</button>
            </>
          ) : (
            <>
              {import.meta.env.DEV && IS_DEMO && (
                <button className="secondary" disabled={session.connecting} onClick={() => session.connect(true)}>Сынақ әмияны</button>
              )}
              <button disabled={session.connecting} onClick={() => session.connect()}>Phantom қосу</button>
            </>
          )}
        </div>
      </header>

      <main className="page">
        <section className="overview" aria-labelledby="overview-title">
          <div>
            <p className="network"><span />Solana Devnet</p>
            <h1 id="overview-title">{IS_DEMO ? "Демо қойма" : "Raydium қоймасы"}</h1>
            {vault && <a href={EXPLORER("address", vaultPda.toBase58())} target="_blank" rel="noreferrer">Қойма аккаунты ↗</a>}
          </div>
          <dl className="vault-totals">
            <div><dt>{vault?.inMarket ? "CLMM-ге дейін есептелген сома" : "Қоймадағы жалпы сома"}</dt><dd>{mainBalance || "—"}</dd></div>
            <div><dt>Шығарылған үлес</dt><dd>{vault ? displayWithUnit(vault.totalShares, vault.shareDecimals, "share") : "—"}</dd></div>
            <div><dt>Қойма күйі</dt><dd>{vault ? (vault.inMarket ? "CLMM режимі" : "Салу мен шығару ашық") : "—"}</dd></div>
          </dl>
        </section>
        {vault === undefined && !session.loadError && <p role="status">Қойма деректері жүктелуде…</p>}
        {vault === null && <p className="notice">{IS_DEMO ? <>Демо қойманы бір рет <code>yarn setup-demo</code> пәрменімен аш.</> : "Devnet-те қойма аккаунты табылмады."}</p>}
        {session.loadError && (
          <div className="notice error" role="alert">
            {session.loadError} <button className="secondary" onClick={session.reload}>Қайта жүктеу</button>
          </div>
        )}
        {pending && <p className="notice" role="status">{pending}. Әмияндағы растауды және желінің жауабын күт.</p>}
        {notice && <p className={notice.failed ? "notice error" : "notice success"} role={notice.failed ? "alert" : "status"}>{notice.message}</p>}
        {!IS_DEMO && vault && (
          <nav className="views" aria-label="Қойма беттері">
            <button className="secondary" aria-pressed={panel === "account"} onClick={() => setPanel("account")}>Менің шотым</button>
            <button className="secondary" aria-pressed={panel === "market"} onClick={() => setPanel("market")}>Әкімші · CLMM</button>
          </nav>
        )}
        {vault && (panel === "market" ? (
          <Suspense fallback={<p role="status">Пул беті ашылуда…</p>}>
            <MarketDesk wallet={wallet} vault={vault} busy={!!pending} run={session.run} />
          </Suspense>
        ) : (
          <section className="portfolio" aria-labelledby="account-title">
            <div className="panel">
              <h2 id="account-title">Менің шотым</h2>
              <Assets vault={vault} user={user} />
              {IS_DEMO && user && (user.sol === 0 || user.tokens === 0n) && (
                <p className="notice">Осы әмиянға тесттік SOL мен TOKEN_A алу үшін демо қойма әкімшісіне ашық адресті бер.</p>
              )}
              {user?.card && <p className="hint">Карточкадағы есеп · {displayWithUnit(user.card.deposited, vault.decimals, TOKEN_SYMBOL)} / {displayWithUnit(user.card.shares, vault.shareDecimals, "share")}</p>}
            </div>
            <div className="panel">
              {wallet && user ? <Order key={wallet.publicKey.toBase58()} wallet={wallet} user={user} vault={vault} pending={pending} run={session.run} />
                : <><h2>Салу және шығару</h2><p>{wallet ? "Әмиян деректері жүктелуде…" : "Баланс пен операцияларды ашу үшін әмияныңды қос."}</p></>}
            </div>
          </section>
        ))}

        {wallet && (
          <section className="panel receipts" aria-labelledby="receipt-title">
            <h2 id="receipt-title">Осы сессиядағы транзакциялар</h2>
            {receipts.length === 0 ? <p className="hint">Расталған транзакция осында шығады.</p> : (
              <ul>{receipts.map((item) => (
                <li key={item.signature}><strong>{item.label}</strong>
                  <a href={EXPLORER("tx", item.signature)} target="_blank" rel="noreferrer">{brief(item.signature)} · Explorer ↗</a>
                </li>
              ))}</ul>
            )}
          </section>
        )}
      </main>
    </div>
  );
}
