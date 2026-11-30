// Ошибки контракта и кошелька → понятный текст для пользователя.

const CONTRACT_ERRORS: Record<string, string> = {
  ZeroAmount: "Сома нөлден үлкен болуы керек.",
  SharesTooSmall: "Бұл сома бір share алуға жетпейді.",
  VaultEmpty: "Қоймаға әлі токен салынбаған.",
  WithdrawTooSmall: "Көрсетілген үлес бір токен бірлігіне жетпейді.",
  MathOverflow: "Сома рұқсат етілген шектен асып кетті.",
  InMarket: "Қойма CLMM режимінде. Салу мен шығару әкімші есепті жаңартқан соң ашылады.",
  Unauthorized: "Бұл әрекет қойма әкімшісіне қолжетімді.",
  InvalidTickRange: "Диапазон шекаралары мен тик қадамын тексер.",
  TooLittleOutputReceived: "Баға өзгерді. Алынатын сома қойылған минимумнан аз.",
  PriceSlippageCheck: "Баға өзгерді. Позиция лимиттерін қайта есепте.",
  PositionAlreadyOpen: "Алдымен қоймадағы ашық позицияны жап.",
  NoOpenPosition: "Қоймада ашық позиция жоқ.",
  TokenBNotZero: "Қалған TOKEN_B-ны TOKEN_A-ға айырбаста.",
  AccountNotInitialized: "Қажетті карточка немесе токен аккаунты әлі ашылмады. Бетті жаңартып тексер.",
};

/** Достаёт имя ошибки Anchor (например "InMarket") из того, что бросил `.rpc()`. */
export function anchorErrorName(err: any): string | undefined {
  const direct = err?.error?.errorCode?.code ?? err?.errorCode?.code;
  if (typeof direct === "string") return direct;
  const text = [err?.message, ...(err?.logs ?? []), ...(err?.transactionLogs ?? [])].join("\n");
  return text.match(/Error Code: (\w+)/)?.[1];
}

export function describeError(err: any): string {
  const name = anchorErrorName(err);
  if (name) return CONTRACT_ERRORS[name] ?? `Бағдарлама қатесі ${name}.`;

  const text = [err?.message, ...(err?.logs ?? []), ...(err?.transactionLogs ?? [])].join("\n");
  // Первым: транзакция могла пройти, и любой другой текст («попробуйте ещё раз») ведёт к двойному депозиту
  if (/was not confirmed in|unknown if it succeeded|failed to confirm/i.test(text)) {
    return "Растау жауабы келмеді. Транзакция орындалған болуы мүмкін. Қайталамас бұрын балансты тексер.";
  }
  if (err?.code === 4001 || /user rejected|rejected the request/i.test(text)) {
    return "Әмиянда қол қоюдан бас тарттың.";
  }
  if (/no record of a prior credit|insufficient lamports|insufficient funds for (fee|rent)/i.test(text)) {
    return "Желі комиссиясын төлеуге тесттік SOL жетпейді.";
  }
  // SPL Token: custom program error 0x1 = InsufficientFunds (токенов меньше, чем списываем)
  if (/custom program error: 0x1\b/.test(text)) return "Баланста токен жетпейді.";
  // только фраза: «429» как подстрока встречается в подписях и логах («consumed 14293 … units»)
  if (/too many requests/i.test(text)) return "Devnet RPC сұрау шегіне жетті. Бір минуттан соң қайтала.";
  if (/blockhash not found|block height exceeded/i.test(text)) return "Транзакцияның мерзімі өтті. Қайта орындауға болады.";
  if (err?.name === "TokenAccountNotFoundError") {
    return "Токен аккаунты Devnet-те табылмады. app/src/vault-config.json баптауларын тексер.";
  }
  // у ошибок spl-token message бывает пустым — тогда хотя бы имя ошибки
  return err?.message || err?.name || String(err);
}
