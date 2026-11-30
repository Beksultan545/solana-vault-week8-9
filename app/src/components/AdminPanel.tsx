import { useEffect, useState } from "react";
import { MAX_TICK, MIN_TICK } from "@raydium-io/raydium-sdk-v2";
import { EXPLORER, POOL_ID } from "../config";
import {
  closeVaultPosition, collectVaultFees, loadMarketView, openVaultPosition,
  quoteVaultSwap, swapVault, syncVault, type SwapQuote, type SwapRequest,
} from "../lib/admin";
import { formatAmount } from "../lib/amount";
import { describeError } from "../lib/errors";
import { displayWithUnit, recommendTicks } from "../lib/portfolio";
import type { VaultView } from "../lib/vault";
import type { BrowserWallet } from "../lib/wallet";

type Market = Awaited<ReturnType<typeof loadMarketView>>;
type Run = (label: string, submit: () => Promise<string>) => Promise<boolean>;

function SwapForm({ market, admin, busy, run }: {
  market: Market;
  admin: BrowserWallet | null;
  busy: boolean;
  run: Run;
}) {
  const [request, setRequest] = useState<SwapRequest>({ text: "", aToB: true, toleranceBps: 100 });
  const [quote, setQuote] = useState<SwapQuote>();
  const [problem, setProblem] = useState("");
  const [quoting, setQuoting] = useState(false);
  const inputToken = request.aToB ? "TOKEN_A" : "TOKEN_B";
  const outputToken = request.aToB ? "TOKEN_B" : "TOKEN_A";
  const available = formatAmount(
    request.aToB ? market.balanceA : market.balanceB,
    request.aToB ? market.decimalsA : market.decimalsB,
  );

  function change(next: Partial<SwapRequest>) {
    setRequest({ ...request, ...next });
    setQuote(undefined);
    setProblem("");
  }

  async function estimate() {
    setQuoting(true);
    setQuote(undefined);
    setProblem("");
    try {
      setQuote(await quoteVaultSwap(request));
    } catch (error) {
      setProblem(describeError(error));
    } finally {
      setQuoting(false);
    }
  }

  return (
    <form className="panel market-form" onSubmit={(event) => { event.preventDefault(); void estimate(); }}>
      <h3>Токен айырбастау</h3>
      <fieldset disabled={busy || quoting}>
        <label>Бағыт
          <select value={request.aToB ? "a" : "b"} onChange={(e) => change({ aToB: e.target.value === "a", text: "" })}>
            <option value="a">TOKEN_A → TOKEN_B</option>
            <option value="b">TOKEN_B → TOKEN_A</option>
          </select>
        </label>
        <label htmlFor="swap-amount">Сома ({inputToken})</label>
        <div className="input-group">
          <input id="swap-amount" value={request.text} inputMode="decimal" required maxLength={32}
            onChange={(event) => change({ text: event.target.value })} />
          <button className="text-button" type="button" onClick={() => change({ text: available })}>Барлығы</button>
        </div>
        <label>Баға ауытқуының шегі
          <select value={request.toleranceBps} onChange={(e) => change({ toleranceBps: Number(e.target.value) })}>
            <option value="50">0,5%</option><option value="100">1%</option><option value="200">2%</option>
          </select>
        </label>
        <button className="secondary">{quoting ? "Есептелуде…" : "Бағаны есептеу"}</button>
      </fieldset>
      {problem && <p className="notice error" role="alert">{problem}</p>}
      {quote && (
        <>
          <dl className="quote" aria-live="polite">
            <div><dt>Күтілетін нәтиже</dt><dd>{displayWithUnit(quote.expected, quote.decimals, outputToken)}</dd></div>
            <div><dt>Ең аз қабылданатын сома</dt><dd>{displayWithUnit(quote.minimum, quote.decimals, outputToken)}</dd></div>
          </dl>
          <p className="hint">Есеп 30 секунд жарамды.</p>
          <button type="button" disabled={!admin || busy} onClick={async () => {
            if (admin && await run("Айырбас", () => swapVault(admin, quote))) setQuote(undefined);
          }}>Айырбастау</button>
        </>
      )}
    </form>
  );
}

function PositionDesk({ market, vault, admin, busy, run }: {
  market: Market;
  vault: VaultView;
  admin: BrowserWallet | null;
  busy: boolean;
  run: Run;
}) {
  const [lower, setLower] = useState("");
  const [upper, setUpper] = useState("");
  const [maxA, setMaxA] = useState("");
  const [maxB, setMaxB] = useState("");
  const [baseIsA, setBaseIsA] = useState(false);
  const canSign = !!admin && !busy;
  const suggested = recommendTicks(market.tick, market.tickSpacing, 8, MIN_TICK, MAX_TICK);
  const range = market.range;
  const inRange = range && range.lower <= market.tick && market.tick < range.upper;
  const mark = range && Math.min(100, Math.max(0, (market.tick - range.lower) * 100 / (range.upper - range.lower)));

  return (
    <section className="panel market-form" aria-labelledby="position-title">
      <h3 id="position-title">Өтімділік позициясы</h3>
      {range ? (
        <>
          <p className={inRange ? "notice success" : "notice"}>
            {inRange ? "Баға позиция диапазонында." : "Баға позиция диапазонынан шыққан."}
          </p>
          <div className="range-track" aria-hidden="true"><i style={{ left: `${mark}%` }} /></div>
          <div className="range-label"><span>{range.lower}</span><span>Қазір {market.tick}</span><span>{range.upper}</span></div>
          {market.nft && <p><a href={EXPLORER("address", market.nft)} target="_blank" rel="noreferrer">Позиция NFT-і ↗</a></p>}
          <div className="button-row">
            <button disabled={!canSign} onClick={() => admin && run("Комиссия жинау", () => collectVaultFees(admin))}>Комиссия жинау</button>
            <button className="secondary" disabled={!canSign}
              onClick={() => admin && run("Позицияны жабу", () => closeVaultPosition(admin))}>Позицияны жабу</button>
          </div>
        </>
      ) : (
        <form onSubmit={(event) => {
          event.preventDefault();
          if (canSign && admin && !vault.positionOpen) void run("Позицияны ашу",
            () => openVaultPosition(admin, Number(lower), Number(upper), maxA, maxB, baseIsA));
        }}>
          <p className="hint">Диапазон ағымдағы тикті қамтуы керек. Пулдың тик қадамы {market.tickSpacing}.</p>
          <button type="button" className="secondary" disabled={busy || !suggested} onClick={() => {
            if (suggested) { setLower(String(suggested.lower)); setUpper(String(suggested.upper)); }
          }}>Тиктерді ұсыну</button>
          <fieldset disabled={busy}>
            <div className="field-pair">
              <label>Төменгі тик<input type="number" step={market.tickSpacing} value={lower} required onChange={(e) => setLower(e.target.value)} /></label>
              <label>Жоғарғы тик<input type="number" step={market.tickSpacing} value={upper} required onChange={(e) => setUpper(e.target.value)} /></label>
              <label>TOKEN_A лимиті<input inputMode="decimal" value={maxA} maxLength={32} required onChange={(e) => setMaxA(e.target.value)} /></label>
              <label>TOKEN_B лимиті<input inputMode="decimal" value={maxB} maxLength={32} required onChange={(e) => setMaxB(e.target.value)} /></label>
            </div>
            <label>Есептелетін негізгі токен
              <select value={baseIsA ? "a" : "b"} onChange={(e) => setBaseIsA(e.target.value === "a")}>
                <option value="a">TOKEN_A</option><option value="b">TOKEN_B</option>
              </select>
            </label>
            <button disabled={!canSign || vault.positionOpen}>Позицияны ашу</button>
          </fieldset>
        </form>
      )}
    </section>
  );
}

export default function AdminPanel({ wallet, vault, busy, run }: {
  wallet: BrowserWallet | null;
  vault: VaultView;
  busy: boolean;
  run: Run;
}) {
  const [market, setMarket] = useState<Market>();
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const admin = wallet?.publicKey.equals(vault.admin) ? wallet : null;

  useEffect(() => {
    let ignored = false;
    loadMarketView().then((data) => {
      if (!ignored) { setMarket(data); setError(""); }
    }).catch((failure) => {
      if (!ignored) { setMarket(undefined); setError(describeError(failure)); }
    });
    return () => { ignored = true; };
  }, [vault, reload]);

  return (
    <section className="market" aria-labelledby="market-title">
      <div className="panel">
        <div className="panel-heading">
          <div><h2 id="market-title">Raydium басқаруы</h2>
            <a href={EXPLORER("address", POOL_ID.toBase58())} target="_blank" rel="noreferrer">Пул аккаунты ↗</a></div>
          <button className="secondary" disabled={busy} onClick={() => setReload((value) => value + 1)}>Жаңарту</button>
        </div>
        {!admin && <p className="notice">Қарау режимі. Транзакцияға осы қойманың әкімшісі қол қояды.{" "}
          <a href={EXPLORER("address", vault.admin.toBase58())} target="_blank" rel="noreferrer">Әкімші адресі ↗</a></p>}
        {error ? <p className="notice error" role="alert">{error}</p> : !market && <p role="status">Пул деректері жүктелуде…</p>}
        {market && <dl className="assets market-balances">
          <div><dt>Қоймадағы TOKEN_A</dt><dd>{formatAmount(market.balanceA, market.decimalsA)}</dd></div>
          <div><dt>Қоймадағы TOKEN_B</dt><dd>{formatAmount(market.balanceB, market.decimalsB)}</dd></div>
          <div><dt>Ағымдағы тик</dt><dd>{market.tick}</dd></div>
        </dl>}
      </div>
      {market && <>
        <div className="portfolio">
          <SwapForm market={market} admin={admin} busy={busy} run={run} />
          <PositionDesk market={market} vault={vault} admin={admin} busy={busy} run={run} />
        </div>
        {vault.inMarket && <div className="panel settlement">
          <div><h3>Салу мен шығаруды қалпына келтіру</h3>
            <p className="hint">Позицияны жауып, қалған TOKEN_B-ны TOKEN_A-ға айырбаста. Содан кейін қойма есебін жаңарт.</p></div>
          <button className="secondary" disabled={!admin || busy || vault.positionOpen || market.balanceB !== 0n}
            onClick={() => admin && run("Қойма есебін жаңарту", () => syncVault(admin))}>Есепті жаңарту</button>
        </div>}
      </>}
    </section>
  );
}
