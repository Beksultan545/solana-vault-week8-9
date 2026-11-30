import { BN } from "@coral-xyz/anchor";
import { Buffer } from "buffer";
import {
  ComputeBudgetProgram, Keypair, PublicKey, SYSVAR_RENT_PUBKEY,
  SystemProgram, TransactionMessage, VersionedTransaction,
} from "@solana/web3.js";

const clmmProgram = new PublicKey("DRayAUgENGQBKVaX8owNhgzkEDyoHTGVEGHVJT1E9pfH");
const token2022Program = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const memoProgram = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const poolDiscriminator = Buffer.from([247, 237, 227, 245, 215, 195, 222, 70]);

function requireCondition(ok, message) {
  if (!ok) throw new Error(message);
}

function rawAmount(input, decimals) {
  const value = input.trim().replace(",", ".");
  requireCondition(/^\d+(\.\d+)?$/.test(value), "Токен мөлшерін санмен енгіз.");
  const [whole, fraction = ""] = value.split(".");
  requireCondition(fraction.length <= decimals, `Үтірден кейін ең көбі ${decimals} цифр.`);
  const amount = BigInt(whole + fraction.padEnd(decimals, "0"));
  requireCondition(amount <= 18446744073709551615n, "Токен мөлшері тым үлкен.");
  return amount;
}

function decodePool(account, assetMint, quoteMint) {
  requireCondition(account?.owner.equals(clmmProgram), "Raydium пулы табылмады.");
  const data = Buffer.from(account.data);
  // Raydium CLMM PoolState layout.
  requireCondition(data.length >= 273 && data.subarray(0, 8).equals(poolDiscriminator),
    "Raydium пулының құрылымы сәйкес келмеді.");
  const pubkeyAt = (offset) => new PublicKey(data.subarray(offset, offset + 32));
  const first = pubkeyAt(73);
  const second = pubkeyAt(105);
  const assetFirst = first.equals(assetMint);
  requireCondition(assetFirst
    ? second.equals(quoteMint)
    : first.equals(quoteMint) && second.equals(assetMint), "Пул токендері Vault-қа сәйкес келмеді.");
  return {
    ammConfig: pubkeyAt(9),
    observation: pubkeyAt(201),
    assetFirst,
    poolFirst: pubkeyAt(137),
    poolSecond: pubkeyAt(169),
    assetDecimals: data[assetFirst ? 233 : 234],
    quoteDecimals: data[assetFirst ? 234 : 233],
    spacing: data.readUInt16LE(235),
    tick: data.readInt32LE(269),
  };
}

export function mountAdminActions({ rpc, program, vault, pair, positionRecord, tokenProgram, ataProgram, phantom, refresh }) {
  const get = (id) => document.getElementById(id);
  const panel = get("admin-panel");
  const form = get("admin-form");
  const status = get("admin-status");
  const link = get("admin-link");
  const buttons = [...form.querySelectorAll("button")];
  let busy = false;
  let adminAddress;

  function updateButtons() {
    const allowed = phantom()?.publicKey?.toString() === adminAddress?.toBase58() && !!adminAddress;
    buttons.forEach((button) => { button.disabled = busy || !allowed; });
    get("admin-access").textContent = adminAddress
      ? `Әкімші: ${adminAddress}${allowed ? " · қосылды" : " · осы Devnet әмиянын қос"}`
      : "Әкімші адресі жүктелуде…";
  }

  const clmmPda = (seed, ...keys) => PublicKey.findProgramAddressSync(
    [Buffer.from(seed), ...keys], clmmProgram,
  )[0];
  function tickBytes(tick) {
    const bytes = Buffer.alloc(4);
    bytes.writeInt32BE(tick);
    return bytes;
  }

  panel.hidden = false;
  updateButtons();
  program.account.vaultState.fetch(vault).then((state) => {
    adminAddress = state.admin;
    updateButtons();
  }).catch((error) => { status.textContent = error.message; });
  for (const event of ["connect", "disconnect", "accountChanged"]) {
    phantom()?.on(event, updateButtons);
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy || !event.submitter) return;
    const action = event.submitter.value;
    const wallet = phantom();
    busy = true;
    updateButtons();
    link.hidden = true;
    status.textContent = "Devnet деректері тексерілуде…";

    try {
      requireCondition(await rpc.getGenesisHash() === "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
        "Бұл әрекетке Devnet қажет.");
      const [state, pairState, active] = await Promise.all([
        program.account.vaultState.fetch(vault),
        program.account.pairState.fetch(pair),
        program.account.positionRecord.fetchNullable(positionRecord),
      ]);
      const admin = state.admin;
      requireCondition(wallet?.publicKey?.toString() === admin.toBase58(), "Devnet әкімші әмиянын қос.");
      const needsEmptyPosition = action === "open" || action === "swap";
      requireCondition(needsEmptyPosition ? !active : !!active,
        needsEmptyPosition ? "Алдымен ашық позицияны жап." : "Ашық позиция жоқ.");

      const { assetMint, reserve } = state;
      const { pool, quoteMint, quoteReserve } = pairState;
      const info = decodePool(await rpc.getAccountInfo(pool), assetMint, quoteMint);
      const { poolFirst, poolSecond, spacing, tick } = info;
      requireCondition(spacing > 0, "Пулдың тик қадамы жарамсыз.");
      const center = Math.floor(tick / spacing) * spacing;
      const lower = active?.lowerTick ?? center - 2 * spacing;
      const upper = active?.upperTick ?? center + 2 * spacing;
      const arrayStart = (boundary) => Math.floor(boundary / (60 * spacing)) * 60 * spacing;
      const tickArray = (boundary) => clmmPda("tick_array", pool.toBuffer(), tickBytes(arrayStart(boundary)));

      const nft = action === "open" ? Keypair.generate() : null;
      const bitmap = clmmPda("pool_tick_array_bitmap_extension", pool.toBuffer());
      function positionAccounts() {
        const nftMint = nft?.publicKey ?? active.nftMint;
        const personalPosition = active?.personalPosition ?? clmmPda("position", nftMint.toBuffer());
        const nftAccount = active?.nftAccount ?? PublicKey.findProgramAddressSync(
          [vault.toBuffer(), token2022Program.toBuffer(), nftMint.toBuffer()], ataProgram,
        )[0];
        return {
          admin, vault, pair, positionRecord, assetMint, quoteMint, reserve, quoteReserve,
          pool, poolFirst, poolSecond, nftMint, nftAccount, personalPosition,
          protocolPosition: clmmPda("position", pool.toBuffer(), tickBytes(lower), tickBytes(upper)),
          lowerTickArray: tickArray(lower), upperTickArray: tickArray(upper), bitmap,
          systemProgram: SystemProgram.programId, tokenProgram, token2022Program, clmmProgram,
        };
      }
      const accounts = action === "swap" ? null : positionAccounts();

      const makeTransaction = (instruction, blockhash) => new VersionedTransaction(new TransactionMessage({
        payerKey: admin, recentBlockhash: blockhash,
        instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 600000 }), instruction],
      }).compileToV0Message());

      async function simulate(tx, addresses) {
        const options = { commitment: "confirmed", sigVerify: false, replaceRecentBlockhash: true };
        if (addresses) options.accounts = { encoding: "base64", addresses };
        const { value } = await rpc.simulateTransaction(tx, options);
        requireCondition(!value.err, value.logs?.find((line) => line.includes("Error Message"))
          ?? `Симуляция қатесі: ${JSON.stringify(value.err)}`);
        return value;
      }

      const recent = await rpc.getLatestBlockhash("confirmed");
      let instruction;
      let swapPreview;
      if (action === "swap") {
        const assetToQuote = get("swap-direction").value === "asset-to-quote";
        const inputFirst = assetToQuote === info.assetFirst;
        const inputReserve = assetToQuote ? reserve : quoteReserve;
        const outputReserve = assetToQuote ? quoteReserve : reserve;
        const [inputBalance, before] = await Promise.all([
          rpc.getTokenAccountBalance(inputReserve),
          rpc.getTokenAccountBalance(outputReserve),
        ]);
        const amount = rawAmount(get("swap-amount").value, inputBalance.value.decimals);
        requireCondition(amount > 0n && amount <= BigInt(inputBalance.value.amount),
          "Swap мөлшері резервтегі баланстан аспауы керек.");

        const step = 60 * spacing * (inputFirst ? -1 : 1);
        const start = arrayStart(tick);
        const candidates = [start, start + step, start + 2 * step].map(tickArray);
        const arrayAccounts = await rpc.getMultipleAccountsInfo(candidates);
        const initialized = candidates.filter((_, i) => arrayAccounts[i]?.owner.equals(clmmProgram));
        requireCondition(initialized.length > 0, "Айырбасқа қажет tick array табылмады.");

        const swap = (min) => program.methods.swap(
          new BN(amount.toString()), new BN(min.toString()), assetToQuote,
        ).accountsStrict({
          admin, vault, pair, positionRecord, assetMint, quoteMint, reserve, quoteReserve, pool,
          ammConfig: info.ammConfig, observation: info.observation,
          poolInput: inputFirst ? poolFirst : poolSecond,
          poolOutput: inputFirst ? poolSecond : poolFirst,
          tokenProgram, token2022Program, memoProgram, clmmProgram,
        }).remainingAccounts([bitmap, ...initialized].map((pubkey) => ({
          pubkey, isSigner: false, isWritable: true,
        }))).instruction();

        const preview = await simulate(
          makeTransaction(await swap(1n), recent.blockhash), [outputReserve.toBase58()],
        );
        const output = preview.accounts?.[0];
        requireCondition(output?.owner === tokenProgram.toBase58(), "Шығыс резерві оқылмады.");
        const after = Buffer.from(output.data[0], "base64").readBigUInt64LE(64);
        const expected = after - BigInt(before.value.amount);
        requireCondition(expected > 0n, "Осы мөлшермен нәтиже шықпады.");
        const minimum = (expected * 99n + 99n) / 100n;
        const unit = assetToQuote ? "TOKEN_B" : "TOKEN_A";
        const display = (raw) => {
          const decimals = before.value.decimals;
          if (decimals === 0) return raw.toString();
          const digits = raw.toString().padStart(decimals + 1, "0");
          return digits.slice(0, -decimals) + "." + digits.slice(-decimals);
        };
        swapPreview = `Күтілетіні ${display(expected)} ${unit}. Минимум ${display(minimum)} ${unit}.`;
        instruction = await swap(minimum);
      } else if (action === "open") {
        const maxAsset = rawAmount(get("max-asset").value, info.assetDecimals);
        const maxQuote = rawAmount(get("max-quote").value, info.quoteDecimals);
        requireCondition(maxAsset > 0n && maxQuote > 0n, "Екі токеннің лимитін де енгіз.");
        instruction = await program.methods.openPosition(
          lower, upper, arrayStart(lower), arrayStart(upper),
          new BN(maxAsset.toString()), new BN(maxQuote.toString()), false,
        ).accountsStrict({
          ...accounts, rent: SYSVAR_RENT_PUBKEY, associatedTokenProgram: ataProgram,
        }).instruction();
      } else if (action === "collect") {
        instruction = await program.methods.collectFees()
          .accountsStrict({ ...accounts, memoProgram }).instruction();
      } else {
        const close = (mins) => program.methods.closePosition(
          ...mins.map((min) => new BN(min.toString())),
        ).accountsStrict({ ...accounts, memoProgram }).instruction();
        const reserves = [reserve, quoteReserve];
        const before = await Promise.all(reserves.map((key) => rpc.getTokenAccountBalance(key)));
        const preview = await simulate(
          makeTransaction(await close([0n, 0n]), recent.blockhash),
          reserves.map((key) => key.toBase58()),
        );
        requireCondition(preview.accounts?.length === 2, "Жабу нәтижесін есептеу мүмкін болмады.");
        const expected = preview.accounts.map((account, index) => {
          requireCondition(account?.owner === tokenProgram.toBase58(), "Резервті оқу мүмкін болмады.");
          const after = Buffer.from(account.data[0], "base64").readBigUInt64LE(64);
          return after - BigInt(before[index].value.amount);
        });
        requireCondition(expected.every((value) => value >= 0n) && expected.some((value) => value > 0n),
          "Vault-қа қайтатын токен расталмады.");
        instruction = await close(expected.map((value) => (99n * value + 99n) / 100n));
      }

      const tx = makeTransaction(instruction, recent.blockhash);
      if (nft) tx.sign([nft]);
      await simulate(tx);
      requireCondition(wallet.publicKey?.toString() === admin.toBase58(), "Қосылған әмиян ауысты.");
      status.textContent = action === "open"
        ? `Жаңа диапазон ${lower} → ${upper}. Phantom-да раста.`
        : swapPreview ? `${swapPreview} Phantom-да раста.` : "Симуляция өтті. Phantom-да раста.";
      const signed = await wallet.signTransaction(tx);
      const signature = await rpc.sendRawTransaction(signed.serialize(), { preflightCommitment: "confirmed" });
      link.href = `https://explorer.solana.com/tx/${signature}?cluster=devnet`;
      link.hidden = false;
      status.textContent = "Транзакция жіберілді. Растау күтілуде…";
      const result = await rpc.confirmTransaction({ signature, ...recent }, "confirmed");
      requireCondition(!result.value.err, "Транзакция өтпеді. Explorer-ден күйін тексер.");
      status.textContent = {
        open: "Позиция ашылды.",
        close: "Позиция жабылды.",
        collect: "Комиссия жинау транзакциясы расталды.",
        swap: "Айырбас расталды.",
      }[action];
      await refresh();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      busy = false;
      updateButtons();
    }
  });
}
