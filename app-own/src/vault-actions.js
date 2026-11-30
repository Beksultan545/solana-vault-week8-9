import { BN } from "@coral-xyz/anchor";
import { PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { Buffer } from "buffer";

function parseAmount(input, decimals) {
  const value = input.trim().replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(value)) throw new Error("Мөлшерді санмен енгіз.");
  const [whole, fraction = ""] = value.split(".");
  if (fraction.length > decimals) throw new Error(`Үтірден кейін ең көбі ${decimals} цифр.`);
  const raw = BigInt(whole + fraction.padEnd(decimals, "0"));
  if (raw === 0n || raw > 18446744073709551615n) throw new Error("Мөлшер жарамсыз.");
  return raw;
}

export function mountVaultActions({ rpc, program, vault, pair, ata, tokenProgram, ataProgram, phantom, refresh }) {
  const form = document.getElementById("vault-actions");
  const status = document.getElementById("action-status");
  const link = document.getElementById("action-link");
  const buttons = [...form.querySelectorAll("button")];
  let busy = false;

  function createTokenAccount(user, account, mint) {
    return new TransactionInstruction({
      programId: ataProgram,
      data: Buffer.from([1]),
      keys: [
        { pubkey: user, isSigner: true, isWritable: true },
        { pubkey: account, isSigner: false, isWritable: true },
        { pubkey: user, isSigner: false, isWritable: false },
        { pubkey: mint, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        { pubkey: tokenProgram, isSigner: false, isWritable: false },
      ],
    });
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy || !event.submitter) return;
    const deposit = event.submitter.value === "deposit";
    const wallet = phantom();
    link.hidden = true;

    if (!wallet?.isConnected || !wallet.publicKey) {
      status.textContent = "Алдымен Phantom әмиянын қос.";
      return;
    }

    busy = true;
    buttons.forEach((button) => { button.disabled = true; });
    status.textContent = "Devnet деректері тексерілуде…";

    try {
      const user = new PublicKey(wallet.publicKey.toString());
      const [state, pairState] = await Promise.all([
        program.account.vaultState.fetch(vault),
        program.account.pairState.fetchNullable(pair),
      ]);
      if (pairState?.quoteExposure) throw new Error("Vault қаражаты нарықта. Салу мен шығару уақытша жабық.");

      const { assetMint, reserve, shareMint } = state;
      const userTokens = ata(user, assetMint);
      const userShares = ata(user, shareMint);
      const [reserveBalance, supply, userAccounts] = await Promise.all([
        rpc.getTokenAccountBalance(reserve),
        rpc.getTokenSupply(shareMint),
        rpc.getMultipleAccountsInfo([userTokens, userShares]),
      ]);
      const inputAccount = deposit ? userTokens : userShares;
      const inputExists = userAccounts[deposit ? 0 : 1];
      const decimals = deposit ? reserveBalance.value.decimals : supply.value.decimals;
      const quantity = parseAmount(document.getElementById("action-amount").value, decimals);
      const available = inputExists
        ? BigInt((await rpc.getTokenAccountBalance(inputAccount)).value.amount)
        : 0n;
      if (quantity > available) throw new Error(deposit ? "TOKEN_A жеткіліксіз." : "Үлес жеткіліксіз.");

      const reserveRaw = BigInt(reserveBalance.value.amount);
      const sharesRaw = BigInt(supply.value.amount);
      let minimum;
      if (deposit) {
        if (sharesRaw > 0n && reserveRaw === 0n) throw new Error("Vault резерві бос.");
        minimum = sharesRaw === 0n ? quantity : quantity * sharesRaw / reserveRaw;
      } else {
        if (quantity > sharesRaw) throw new Error("Vault-та жеткілікті үлес жоқ.");
        minimum = quantity * reserveRaw / sharesRaw;
      }
      if (minimum === 0n) throw new Error("Бұл мөлшер тым аз.");

      const accounts = { user, assetMint, vault, pair, reserve, shareMint, userTokens, userShares, tokenProgram };
      const tx = new Transaction();
      if (deposit) {
        const [card] = PublicKey.findProgramAddressSync(
          [Buffer.from("card"), vault.toBuffer(), user.toBuffer()], program.programId,
        );
        if (!(await rpc.getAccountInfo(card))) {
          tx.add(await program.methods.createUserCard().accountsStrict({
            vault, user, card, systemProgram: SystemProgram.programId,
          }).instruction());
        }
        if (!userAccounts[1]) tx.add(createTokenAccount(user, userShares, shareMint));
        tx.add(await program.methods.deposit(new BN(quantity.toString()), new BN(minimum.toString()))
          .accountsStrict({ ...accounts, card }).instruction());
      } else {
        if (!userAccounts[0]) tx.add(createTokenAccount(user, userTokens, assetMint));
        tx.add(await program.methods.withdraw(new BN(quantity.toString()), new BN(minimum.toString()))
          .accountsStrict(accounts).instruction());
      }

      if (wallet.publicKey?.toString() !== user.toBase58()) throw new Error("Қосылған әмиян ауысты.");
      const recent = await rpc.getLatestBlockhash("confirmed");
      tx.feePayer = user;
      tx.recentBlockhash = recent.blockhash;
      status.textContent = "Phantom ішінде Devnet транзакциясын раста.";
      const signed = await wallet.signTransaction(tx);
      const signature = await rpc.sendRawTransaction(signed.serialize(), {
        preflightCommitment: "confirmed", skipPreflight: false,
      });
      link.href = `https://explorer.solana.com/tx/${signature}?cluster=devnet`;
      link.hidden = false;
      status.textContent = "Транзакция жіберілді. Растау күтілуде…";
      const result = await rpc.confirmTransaction({ signature, ...recent }, "confirmed");
      if (result.value.err) throw new Error("Транзакция қабылданбады. Explorer-ден тексер.");
      status.textContent = deposit ? "Токен Vault-қа салынды." : "Токен әмиянға қайтарылды.";
      form.reset();
      await refresh();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      busy = false;
      buttons.forEach((button) => { button.disabled = false; });
    }
  });
}
