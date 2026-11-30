import { useCallback, useEffect, useRef, useState } from "react";
import { IS_DEMO, VAULT_CONFIGURED } from "../config";
import { describeError } from "./errors";
import { loadUser, loadVault, type UserView, type VaultView } from "./vault";
import { connectInjected, devWallet, hasInjectedWallet, onInjectedEvent, type BrowserWallet } from "./wallet";

type Receipt = { label: string; signature: string; owner: string };
type Notice = { message: string; failed: boolean };

export function useVaultSession() {
  const [wallet, setWallet] = useState<BrowserWallet | null>(null);
  const [vault, setVault] = useState<VaultView | null>();
  const [user, setUser] = useState<UserView | null>(null);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState<Notice>();
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [connecting, setConnecting] = useState(false);
  const [pending, setPending] = useState<string>();
  const request = useRef(0);
  const walletRef = useRef<BrowserWallet | null>(null);
  const walletAttempt = useRef(0);
  const sending = useRef(false);

  const applyWallet = useCallback((next: BrowserWallet | null) => {
    request.current++;
    walletRef.current = next;
    setWallet(next);
    setUser(null);
    setNotice(undefined);
  }, []);

  const reload = useCallback(async () => {
    const id = ++request.current;
    const active = walletRef.current;
    const [vaultResult, userResult] = await Promise.allSettled([
      loadVault(),
      active && VAULT_CONFIGURED ? loadUser(active.publicKey) : null,
    ]);
    if (request.current !== id) return;
    if (vaultResult.status === "fulfilled") setVault(vaultResult.value);
    if (userResult.status === "fulfilled") setUser(userResult.value);
    const failed = vaultResult.status === "rejected" ? vaultResult : userResult;
    setLoadError(failed.status === "rejected" ? describeError(failed.reason) : "");
  }, []);

  useEffect(() => {
    void reload();
    const timer = window.setInterval(reload, 20_000);
    return () => { window.clearInterval(timer); request.current++; };
  }, [wallet, reload]);

  useEffect(() => {
    if (!hasInjectedWallet()) return;
    const initial = ++walletAttempt.current;
    connectInjected(true).then((next) => {
      if (initial === walletAttempt.current) applyWallet(next);
    }).catch(() => {});
    const offAccount = onInjectedEvent("accountChanged", () => {
      if (walletRef.current?.kind !== "injected") return;
      const current = ++walletAttempt.current;
      connectInjected(true).then((next) => {
        if (current === walletAttempt.current) applyWallet(next);
      }).catch(() => {
        if (current === walletAttempt.current) applyWallet(null);
      });
    });
    const offDisconnect = onInjectedEvent("disconnect", () => {
      if (walletRef.current?.kind === "injected") {
        walletAttempt.current++;
        applyWallet(null);
      }
    });
    return () => {
      walletAttempt.current++;
      offAccount();
      offDisconnect();
    };
  }, [applyWallet]);

  async function connect(test = false) {
    const id = ++walletAttempt.current;
    setConnecting(true);
    setNotice(undefined);
    try {
      const next = import.meta.env.DEV && IS_DEMO && test ? devWallet() : await connectInjected();
      if (id === walletAttempt.current) applyWallet(next);
    } catch (error) {
      if (id === walletAttempt.current) setNotice({ failed: true, message: describeError(error) });
    } finally {
      setConnecting(false);
    }
  }

  function disconnect() {
    walletAttempt.current++;
    const previous = walletRef.current;
    applyWallet(null);
    void previous?.disconnect().catch(() => {});
  }

  async function run(label: string, send: () => Promise<string>) {
    const active = walletRef.current;
    if (sending.current || !active) return false;
    sending.current = true;
    setPending(label);
    setNotice(undefined);
    try {
      const signature = await send();
      setReceipts((items) => [{ label, signature, owner: active.publicKey.toBase58() }, ...items].slice(0, 20));
      if (walletRef.current === active) setNotice({ failed: false, message: `${label} расталды.` });
      await reload();
      return true;
    } catch (error) {
      if (walletRef.current === active) setNotice({ failed: true, message: describeError(error) });
      return false;
    } finally {
      setPending(undefined);
      sending.current = false;
    }
  }

  return {
    wallet, vault, user, loadError, notice, pending, connecting, reload, connect, disconnect, run,
    receipts: receipts.filter((item) => item.owner === wallet?.publicKey.toBase58()),
  };
}
