import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { cardPdaFor, vaultPdaFor } from "./vault";

// Публичные адреса vault недели 13 и PDA для известного кошелька.
const MARKET_MINT = new PublicKey("GRfDuvwzySPT4oN3ZU6CK8keQNw5UhVDzHpXmzQFPcou");
const MARKET_VAULT = "FPG8Ai5G27v8NVKzZRiE8yVZGiSX6fuVzzHLrm3QTRFX";

describe("PDA совпадают с теми, что создал контракт", () => {
  it("vault: seeds [vault, token_mint]", () => {
    expect(vaultPdaFor(MARKET_MINT).toBase58()).toBe(MARKET_VAULT);
  });

  it("карточка: seeds [user_card, vault, user], а не [user_card, user, vault]", () => {
    const user = new PublicKey("8qsMMfKDkL8RCctcKzbACruny3X48eP8qtBX2uVgopWU");
    expect(cardPdaFor(new PublicKey(MARKET_VAULT), user).toBase58()).toBe("AAtub4mAq95QJ4XBuiRMK82bwYCr1DmaRbzjjdEv5usP");
  });
});
