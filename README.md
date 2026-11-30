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
