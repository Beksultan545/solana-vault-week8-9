import { useEffect, useState } from "react";
import { EXPLORER, POOL_ID } from "../config";
import {
  closeVaultPosition,
  collectVaultFees,
  loadMarketView,
  openVaultPosition,
  swapVault,
  syncVault,
} from "../lib/admin";
import { formatAmount } from "../lib/amount";
import { describeError } from "../lib/errors";
import type { VaultView } from "../lib/vault";
import type { BrowserWallet } from "../lib/wallet";

type MarketView = Awaited<ReturnType<typeof loadMarketView>>;
type Props = {
  wallet: BrowserWallet | null;
  vault: VaultView;
  busy: boolean;
  run: (message: string, action: () => Promise<string>) => Promise<boolean>;
};

export default function AdminPanel({ wallet, vault, busy, run }: Props) {
  const [market, setMarket] = useState<MarketView>();
  const [error, setError] = useState("");
  const [input, setInput] = useState("");
  const [aToB, setAToB] = useState(true);
  const [lower, setLower] = useState("");
  const [upper, setUpper] = useState("");
  const [maxA, setMaxA] = useState("");
  const [maxB, setMaxB] = useState("");
  const [baseIsA, setBaseIsA] = useState(false);

  useEffect(() => {
    let stale = false;
    loadMarketView().then((value) => {
      if (stale) return;
      setError("");
      setMarket(value);
    }).catch((err) => {
      if (stale) return;
      setMarket(undefined);
      setError(describeError(err));
    });
    return () => { stale = true; };
  }, [vault]);

  const admin = wallet?.publicKey.equals(vault.admin) ? wallet : null;
  const disabled = !admin || !market || busy;
  const balance = market && (aToB
    ? formatAmount(market.balanceA, market.decimalsA)
    : formatAmount(market.balanceB, market.decimalsB));

  return (
    <section className="card" aria-labelledby="admin-heading">
      <h2 id="admin-heading">Администратор</h2>
      <p className="small muted">
        <a href={EXPLORER("address", POOL_ID.toBase58())} target="_blank" rel="noreferrer">Пул Raydium</a>
        {" · "}
        <a href={EXPLORER("address", vault.admin.toBase58())} target="_blank" rel="noreferrer">Кошелёк администратора</a>
      </p>
      {!admin && <p className="note">Подключите devnet-кошелёк, указанный как администратор этого vault.</p>}
      {error && <p className="status error" role="alert">{error}</p>}
      {!market && !error && <p className="muted" role="status">Загружаем состояние пула…</p>}
      {market && (
        <>
          <dl className="stats">
            <div><dt>TOKEN_A в кошельке vault</dt><dd>{formatAmount(market.balanceA, market.decimalsA)}</dd></div>
            <div><dt>TOKEN_B в кошельке vault</dt><dd>{formatAmount(market.balanceB, market.decimalsB)}</dd></div>
            <div><dt>Текущий тик / шаг</dt><dd>{market.tick} / {market.tickSpacing}</dd></div>
            <div><dt>Позиция</dt><dd>{market.nft
              ? <a href={EXPLORER("address", market.nft)} target="_blank" rel="noreferrer">NFT</a>
              : "Закрыта"}</dd></div>
          </dl>
          <div className="actions admin-actions">
            <form className="action" onSubmit={(event) => {
              event.preventDefault();
              if (admin) void run("Обмен подтверждён.", () => swapVault(admin, input, aToB));
            }}>
              <h3>Обменять токены</h3>
              <label>Направление
                <select value={aToB ? "a" : "b"} disabled={disabled} onChange={(e) => {
                  setAToB(e.target.value === "a");
                  setInput("");
                }}>
                  <option value="a">TOKEN_A → TOKEN_B</option>
                  <option value="b">TOKEN_B → TOKEN_A</option>
                </select>
              </label>
              <label>Сумма
                <input value={input} onChange={(e) => setInput(e.target.value)} inputMode="decimal" required disabled={disabled} />
              </label>
              <p className="hint">Доступно {balance} {aToB ? "TOKEN_A" : "TOKEN_B"}. Минимум на выходе — 99% от расчёта.</p>
              <div className="admin-buttons">
                <button type="button" className="ghost" disabled={disabled} onClick={() => setInput(balance ?? "")}>Весь баланс</button>
                <button disabled={disabled}>Обменять</button>
              </div>
            </form>
            <form className="action" onSubmit={(event) => {
              event.preventDefault();
              if (admin) void run("Позиция открыта.", () => openVaultPosition(
                admin, Number(lower), Number(upper), maxA, maxB, baseIsA,
              ));
            }}>
              <h3>Открыть позицию</h3>
              <p className="hint">Текущий тик должен быть между границами. Обе границы кратны шагу пула.</p>
              <fieldset className="admin-fields" disabled={disabled || vault.positionOpen}>
                <label>Нижний тик<input type="number" step={market.tickSpacing} value={lower} onChange={(e) => setLower(e.target.value)} required /></label>
                <label>Верхний тик<input type="number" step={market.tickSpacing} value={upper} onChange={(e) => setUpper(e.target.value)} required /></label>
                <label>Лимит TOKEN_A<input value={maxA} inputMode="decimal" onChange={(e) => setMaxA(e.target.value)} required /></label>
                <label>Лимит TOKEN_B<input value={maxB} inputMode="decimal" onChange={(e) => setMaxB(e.target.value)} required /></label>
                <label>Токен для расчёта количества
                  <select value={baseIsA ? "a" : "b"} onChange={(e) => setBaseIsA(e.target.value === "a")}>
                    <option value="a">TOKEN_A</option>
                    <option value="b">TOKEN_B</option>
                  </select>
                </label>
                <button>Открыть позицию</button>
              </fieldset>
            </form>
          </div>
          <div className="admin-buttons position-actions">
            <button disabled={disabled || !vault.positionOpen} onClick={() => {
              if (admin) void run("Комиссии переведены в vault.", () => collectVaultFees(admin));
            }}>Собрать комиссии</button>
            <button className="ghost" disabled={disabled || !vault.positionOpen} onClick={() => {
              if (admin) void run("Позиция закрыта.", () => closeVaultPosition(admin));
            }}>Закрыть позицию</button>
            <button className="ghost" disabled={disabled || !vault.inMarket || vault.positionOpen || market.balanceB !== 0n}
              onClick={() => { if (admin) void run("Внесение и вывод доступны.", () => syncVault(admin)); }}>
              Возобновить внесение и вывод
            </button>
          </div>
          {vault.inMarket && <p className="hint">Чтобы возобновить внесение и вывод, закройте позицию и обменяйте весь TOKEN_B на TOKEN_A.</p>}
        </>
      )}
    </section>
  );
}
