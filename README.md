# Liquidity Vault — 8-апта

Anchor жобасы оқытушының бастапқы репозиторийі негізінде ашылды. Қойма мен пайдаланушы карточкасының логикасын қайта жазуға Codex көмегі қолданылды.

`initialize_vault` қабылданатын токенге қойма ашады. Қойма адресі әкімші мен токен mint-інен есептеледі. Екі әкімші бір токен үшін екі бөлек қойма аша алады. `create_user_card` әр қоймада әр пайдаланушыға бір карточка ашады.

| Аккаунт | PDA есептеу үшін қолданылатын мәндер | Қызметі |
| --- | --- | --- |
| [VaultState](https://explorer.solana.com/address/3JFxgMBnD95HxZif9xR1DQM6EZ2Ve7BcWs2y2paD9kit?cluster=devnet) | `vault`, әкімші, қабылданатын mint | Қойманың баптаулары мен жалпы есепті сақтайды |
| [Reserve](https://explorer.solana.com/address/6bF2XJy6XgUuo3eYCDKp9ubJk5m4jb42i5aWeWaEMEbf?cluster=devnet) | `reserve`, қойма | Қойма PDA-сы басқаратын токен аккаунты |
| [Share Mint](https://explorer.solana.com/address/9tBEX46qBA1PYJdwsFfVPPxL8kC9sq5CxsikoxixKDQy?cluster=devnet) | `shares`, қойма | Үлес шығару құқығы қойма PDA-сына берілген. Дәлдігі қабылданатын токеннен алынады |
| [UserCard](https://explorer.solana.com/address/BQrYekWWyfv5fXpetoBrc32cFkd4oLTgwK4VVQAN5aoB?cluster=devnet) | `card`, қойма, пайдаланушы | Пайдаланушының осы қоймадағы жеке есебі |

## Тексеру

- Жергілікті сынақта екі әкімші бір токенге әртүрлі қойма ашты. Бір пайдаланушыға бір қоймада екінші карточка ашу қабылданбады. Нәтиже — `WEEK 8 LOCALNET PASS`.
- Devnet-те тест mint-і, қойма және карточка бір транзакцияда құрылды. Нәтиже — `WEEK 8 DEVNET PASS`.

[Devnet бағдарламасы](https://explorer.solana.com/address/9wLovZn9u7zSX7cfXKwQNae5VcHz1vs3hUr3kvwMgeRa?cluster=devnet) · [Тест токенінің mint-і](https://explorer.solana.com/address/EuTL9X7yy9Vk8a3r65iQMoxoayccV9issVu22onjBrqA?cluster=devnet) · [Аккаунттар ашылған транзакция](https://explorer.solana.com/tx/TdHXZUiTZmYLxDZxcNW8a9uPpjoQimM84oLcKr246rvBBkMLGDodBUShg64panyu4VwYETjnFA5Exh7PmwxFkML?cluster=devnet)

## 9-апта — Депозит және үлес

`deposit(amount, min_shares)` токенді қоймаға өткізеді және пайдаланушыға үлес шығарады.
Алғашқы салым 1:1 есептеледі. Кейінгі салымда үлес мөлшері қоймадағы нақты токен балансы мен айналымдағы үлес санына байланысты.
Нөлдік салым және `min_shares` шегінен төмен нәтиже қабылданбайды.

- Devnet-те 10 тест токені салынды. Қойма балансы 10 токенге жетті, ал әмиянға 10 share түсті.
- Explorer-дегі `transferChecked` токеннің қоймаға өткенін, `mintTo` үлестің шығарылғанын көрсетеді.
- Жергілікті сынақта қойма балансы 120 токен және үлес саны 100 болғанда, 12 токенге 10 share берілді.

[Депозит транзакциясы](https://explorer.solana.com/tx/57MSWFTjwfkUXsF16fzcFveMX1wZjoMnMmBeTA7Hv3quyhJkmpom26tYgE5iDJtVSeMgxtrSbqhneXQ1FzCgM7oQ?cluster=devnet) · [Бағдарламаны жаңарту транзакциясы](https://explorer.solana.com/tx/4gWCQyBVk4qhtEUzxGwNQReJTyfJPj3M2ZmowsFqyqjf3r88xzDj6xDoeZbqwjkxVwSZF5hQd3m1Ciigonv54MAN?cluster=devnet)

## 10-апта — Токен шығару

`withdraw(shares, min_tokens)` берілген үлесті күйдіріп, оған тиесілі токенді қоймадан қайтарады. Шығатын сома қойма балансын қайтарылатын үлеске көбейтіп, айналымдағы үлес санына бөлу арқылы есептеледі. Сома `min_tokens` шегінен төмен болса, операция тоқтайды.

Devnet сынағында 4 үлес қайтарылды. Әмиянға 4 токен түсті. Қоймада 6 токен, әмиянда 6 үлес қалды.

Explorer-дегі ішкі нұсқаулар:

- `burn` — пайдаланушы өз әмиянындағы 4 үлесті күйдіруге қол қояды.
- `transferChecked` — бағдарлама қойма PDA-сының атынан 4 токенді пайдаланушыға аударады.

[Шығару транзакциясы](https://explorer.solana.com/tx/wiAckKryxWTh6wFPSWmjYYFkmrV3ebYM3QmT5oh6bnub81JSbaHr8Q9utgx16tNXbebGPi2BDDVTAq7J5priSrH?cluster=devnet) · [Бағдарламаны жаңарту](https://explorer.solana.com/tx/2cVUH5fMeZW15Eh2cnNzCmkrZc5Te95M8Wihnj8GmfSP56qqZHbDeYwsFhDFH7zHBjN7ERHp5WVB5v8kPvdCpuNi?cluster=devnet)

## 11-апта — Raydium CLMM пулы

9-аптадағы тест токенін `TOKEN_A` ретінде қолдандым және екінші тест токенін (`TOKEN_B`) жасадым. `scripts/create-own-pool.cjs` Raydium SDK арқылы Devnet пулын ашады. Пулдың комиссиясы — 0,25%, тик қадамы — 60.

| Дерек | Мәні |
| --- | --- |
| TOKEN_A | [EuTL9X…BrqA](https://explorer.solana.com/address/EuTL9X7yy9Vk8a3r65iQMoxoayccV9issVu22onjBrqA?cluster=devnet) |
| TOKEN_B | [2XrRVC…xHm](https://explorer.solana.com/address/2XrRVCcJn9D4LusecfYu1ogrCJT1vhxkCZBytFVF3xHm?cluster=devnet) |
| Бастапқы баға | 1 TOKEN_B = 1 TOKEN_A |
| Позиция диапазоны | 0.94743466–1.05548175 TOKEN_A / TOKEN_B |
| Тиктер | −540…540 |
| Нақты салынған мөлшер | 20 TOKEN_A және 20 TOKEN_B |

Позицияны өзімнің тест әмиянымнан аштым. Бағаға екі жаққа да қозғалу үшін шамамен 5% орын қалдырдым. Шектерді пулдың тик қадамына сәйкестендірдім.

- [Raydium пулы](https://explorer.solana.com/address/2H18bE642Bonw1hbPX1HNfWotRzygVZwcPgtUgVzBGrv?cluster=devnet)
- [Пулды ашу транзакциясы](https://explorer.solana.com/tx/4V4JsrVhULSqyn9dkEJpS5uMood7wCxfuNJGBz5dykCKLeYLsZEdPc44Rh3YtUgbtQJ2Mgc17BsgfKbjYPY8FKLk?cluster=devnet)
- [Позиция аккаунты](https://explorer.solana.com/address/24CeZFaw3aZ3tdtp4JpEPEP9ehQqyt9vSjiVuhpFa1jw?cluster=devnet)
- [Позицияны ашу транзакциясы](https://explorer.solana.com/tx/pCzgsmHNdH9VMyd5aGQdJidwkM9vDj6kfj7fTcCvR5ivqohdt6zYprEbDJ1GkK5B7QexFM1N9P9s1BN33wQn8L8?cluster=devnet)

## 12-апта — Vault арқылы Raydium CLMM swap

Vault әкімшісі Raydium CLMM бағдарламасын CPI арқылы шақырып, Vault-тегі
TOKEN_A мен TOKEN_B арасында айырбас жасай алады. Екінші токен бөлек
`quote_reserve` PDA аккаунтында сақталады. Swap-қа Vault PDA қол қояды.
Vault қаражаты TOKEN_B-ге ауысқанда депозит пен шығару уақытша тоқтайды.

| Devnet тексерісі | Нәтиже |
| --- | --- |
| Айырбас | 1 TOKEN_A → 0.98 TOKEN_B |
| Минималды нәтиже | 0.98 TOKEN_B |
| Баға, 1 TOKEN_A үшін | 1.000000000000 → 0.997368089882 TOKEN_B |
| Айырбастан кейін Vault-та | 5 TOKEN_A және 0.98 TOKEN_B |
| Әдейі тым жоғары минимум | Симуляцияда `TooLittleOutputReceived` |

- [Devnet бағдарламасы](https://explorer.solana.com/address/9wLovZn9u7zSX7cfXKwQNae5VcHz1vs3hUr3kvwMgeRa?cluster=devnet)
- [Raydium CLMM пулы](https://explorer.solana.com/address/2H18bE642Bonw1hbPX1HNfWotRzygVZwcPgtUgVzBGrv?cluster=devnet)
- [Сәтті swap транзакциясы](https://explorer.solana.com/tx/5ZRsVELLLWjNm1ZYzVreiwwkX7MJ3BjvUMrxykDrA83U1qTTZ4n5N4kX5iaY6bPaA4637yTkVCW3LXv8EaqhfeWB?cluster=devnet)

Баға есебінің скрипті — \`scripts/quote-own-swap.cjs\`.
Алғашқы Vault swap-ын тексеру скрипті — \`scripts/test-own-vault-swap.cjs\`.

## 13-апта — Raydium позициясы және диапазонды ауыстыру

Vault әкімшісі `open_position`, `collect_fees` және `close_position`
нұсқаулары арқылы Raydium CLMM позициясын басқарады. Позицияның
Token-2022 NFT-сі Vault PDA-ға тиесілі. Жабу кезінде токендер Vault
резервтеріне қайтады. Скрипт жабу алдында симуляция жасап, алынатын
токендердің минималды мөлшерін есептейді.

| Devnet сынағы | Нәтиже | Explorer |
| --- | --- | --- |
| Алғашқы позицияны ашу | Диапазон −240 → 240, өтімділік 4240 | [Транзакция](https://explorer.solana.com/tx/4fQHfauRoqDNWyWoGNUbErKyujxeQq9cc9UJ6F2A1pZoscpkkp2uzZbTKTmvov4a3jksoixBujmfjT5iCJzhfBDM?cluster=devnet) |
| Комиссия жинау | Vault-қа 0.01 TOKEN_A және 0.01 TOKEN_B түсті, өтімділік 4240 | [Транзакция](https://explorer.solana.com/tx/48f37ghxrZ5wzxh8gEdDroiCS2EAK8AMnDgmX3rt6zvTR5gJmYpkp1ENv9vHTmHk1kJr7cVK91pUC8nQX61xsn1o?cluster=devnet) |
| Алғашқы позицияны жабу | 0.65 TOKEN_A және 0.35 TOKEN_B қайтты | [Транзакция](https://explorer.solana.com/tx/3VGoHxuMj28PYSBrQdXjSZPC1FPKbcn5YFa79Ekn3XmdnmSLk7unYScJQhtwqiBcj5DJ1SWbRXqkh4zZHQKH8LwA?cluster=devnet) |
| Тар позицияны ашу | Диапазон 0 → 180, бастапқы тик 72 | [Транзакция](https://explorer.solana.com/tx/493pAXr2WkeH8JCgSLAukJXEeTd4WCQkxjacyKGzhz5h6ye3bBc5MCTY6z4hUVn7n2xTyNQpD3D57eCJNkq85dMe?cluster=devnet) |
| Диапазоннан шығу | Сынақ айырбасынан кейін тик 195 болды | [Транзакция](https://explorer.solana.com/tx/CK8iTTtXgHqpymvhFXWS3KqKRrYm3iMUwRhyKGKXBxgpNkrG61MMFRR84HE7AdV4x3hFBLRPUZME8AHVRWbWaoi?cluster=devnet) |
| Ескі позицияны жабу | 0.50 TOKEN_A және 0 TOKEN_B қайтты | [Транзакция](https://explorer.solana.com/tx/5xzfLvBsg3ETRDCmQuQeQyjM5DbVmepLwzjvES2CUqna1yT6DRsNzhinzw1c9ucTbXs9tewZNNW3hKQdBXK6c55E?cluster=devnet) |
| Жаңа позицияны ашу | Диапазон 120 → 300, ағымдағы тик 195, өтімділік 5802 | [Транзакция](https://explorer.solana.com/tx/23Jk6T5s3pRFWnP7WYwqshgpc92TRhCMEgEeeaLjBUkYdrGVqSjeazK4RPToQXhnfUrec8xNKq4QcU6nMgDrDDvZ?cluster=devnet) |

Devnet тексерулерінің скрипттері `scripts/` папкасында.
