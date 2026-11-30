# Liquidity Vault (Solana, Devnet)

Оқу жобасы: Solana бағдарламасы токендерді ортақ Vault-та жинайды, әкімші оларды Raydium CLMM пулында жұмыс істетеді. Пайдаланушы салған токеніне share-токен алады және кез келген уақытта өз үлесін шығара алады.

> Тек Devnet. Нақты қаражат қолданылмайды.

## Не істейді

**Пайдаланушы:**
- Phantom әмиянын қосады, өз TOKEN_A балансы мен Vault үлесін көреді.
- Токенді Vault-қа салады, share-токен алады.
- Share-токенін қайтарып, өз үлесін алады.

**Әкімші (тек Vault әкімшісінің әмияны):**
- Raydium пулында айырбас (swap) жасайды.
- Позиция ашады (диапазон ағымдағы тикке қарай есептеледі).
- Позициядан жиналған комиссияны алады.
- Позицияны жабады.

Әр әкімші әрекеті алдымен Devnet-те симуляцияланады, сәтті болса Phantom растауды сұрайды. Swap пен жабу үшін минимум (slippage қорғанысы) симуляциядан есептеліп, 1% қормен қойылады. Транзакциядан кейін Explorer сілтемесі шығады.

## Адрестер (Devnet)

| Не | Адрес |
|---|---|
| Vault бағдарламасы | `9wLovZn9u7zSX7cfXKwQNae5VcHz1vs3hUr3kvwMgeRa` |
| Негізгі Vault (Raydium) | `3JFxgMBnD95HxZif9xR1DQM6EZ2Ve7BcWs2y2paD9kit` |
| Демо Vault | `seVvaVaxCu5P3T89SbHdT2Yv9CKGMmd6qnK2HgiKF74` |
| Әкімші | `8qsMMfKDkL8RCctcKzbACruny3X48eP8qtBX2uVgopWU` |
| Демо пайдаланушы | `7tyxoGKDMTrArKEtUVvUe3fpfv6o3oKKSoWUaC6E9kS2` |
| Raydium CLMM бағдарламасы | `DRayAUgENGQBKVaX8owNhgzkEDyoHTGVEGHVJT1E9pfH` |

Демо Vault жеке сынақ токенімен жасалған (mint адресі `app-own/src/demo-config.json` ішінде). Негізгі Vault-тағы Raydium позициясы ашық болғанда салу/шығару жабық, сондықтан салу мен шығаруды бөлек демо Vault-та көрсетеміз.

## Аккаунттар схемасы

Барлығы PDA, бағдарлама ғана иелік етеді:

| Аккаунт | Seeds | Не сақтайды |
|---|---|---|
| `vault` | `"vault"`, admin, assetMint | Баптаулар: әкімші, токен, share-токен, жалпы сома |
| `reserve` | `"reserve"`, vault | TOKEN_A сақтайтын токен аккаунты |
| `shareMint` | `"shares"`, vault | Share-токен mint (бағдарлама ғана шығарады) |
| `card` | `"card"`, vault, user | Пайдаланушының карточкасы (қанша салғаны) |
| `pair` | — | Raydium жұбы: пул, TOKEN_B, quoteReserve |
| `positionRecord` | — | Ашық позиция: диапазон, NFT, personalPosition |

Share есептеу: бірінші салушыға салған мөлшеріне тең; кейінгіге `салым × барлық share ÷ резерв`. Шығару: `share × резерв ÷ барлық share`.

Ашық позиция кезінде салу/шығару жабық (қаражат нарықта). Swap тек позиция жабық кезде жұмыс істейді. Әкімші сценарийі: **комиссия жинау → жабу → айырбас → позиция ашу**.

## Транзакциялар (Explorer, Devnet)

| Әрекет | Сілтеме |
|---|---|
| Демо Vault дайындау | [3tH563…LBX7C](https://explorer.solana.com/tx/3tH563nEEosL4xmyBFfqPVhLsFmjf58cGuhy8PTtvbkVeRkubZMasnZ5a9MCQnLxMiMHqfYfH2duEf27dC7LBFHx?cluster=devnet) |
| Салу | [4jUQv2…dsY6W](https://explorer.solana.com/tx/4jUQv2yQcp6w9eAgp4EuezTooue2XfL8CXXcziSxiA7aHR5xEdV7rN3SyiEuUQvP5xooh4tVAkk1dN13jSEdsY6W?cluster=devnet) |
| Шығару | [5akr21…Jvwtvt](https://explorer.solana.com/tx/5akr21FNqhH5UfVBqafev2GZmYMKcypepdSuWW324JkigDmTSqGQ92ZsgxsKJv1UFKaQTZSDeLCTdATcQLJvwtvt?cluster=devnet) |
| Айырбас (swap) | [4Dmhk6…EUFtTs](https://explorer.solana.com/tx/4Dmhk679cUZtTXGBnZnfaj7zhgrEjHjHezK166eRu9FkgbJyZutjyvrnQGw1UBWjUUS3YxWg5b9nruqpnvEUFtTs?cluster=devnet) |
| Комиссия жинау | TODO: сілтеме (`2S8WvCaL…` немесе `5uK6U4oL…`) |
| Позицияны жабу | TODO: сілтеме |
| Позиция ашу | TODO: сілтеме |

Ағымдағы белсенді позиция диапазоны (тик): 120 → 300.

## Іске қосу

Керек: Node.js 18+, Phantom (Devnet режимінде).

```bash
cd app-own
npm install
npm run dev
```

Сайт: http://localhost:5173/
- `http://localhost:5173/` — негізгі Raydium Vault және әкімші бөлімі.
- `http://localhost:5173/?vault=demo` — демо Vault: салу және шығару.

Әкімші батырмалары тек Vault әкімшісінің әмияны қосылғанда белсенді болады.

Өндіріс build: `npm run build`.

## Қауіпсіздік

- Репода кілттер, seed-фразалар, `.env` жоқ (`.anchor/` ignore-да).
- Тек тест әмияндары қолданылады.

## Команда және үлес

| Қатысушы | Не істеді |
|---|---|
| TODO | TODO |

## Ескертпе

Оқу жобасы. Аудиттен өтпеген, mainnet-те қолдануға болмайды.
