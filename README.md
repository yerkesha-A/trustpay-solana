# TrustPay

TrustPay — escrow для фрилансеров. Заказчик резервирует оплату в SPL-токенах и выплачивает её после приёмки. Проект работает на Solana Devnet и Localnet.

- SPL-оплата и тестовый Mock USD. Создание заказа, сдача работы, выплата и согласованный возврат.
- Балансы, статусы заказов и история транзакций.
- Отдельный Liquidity Vault, Raydium Swap и управление CLMM-позициями.

**Стек** · React, TypeScript, Vite, Phantom, Rust, Anchor, Solana SPL Token и Raydium. Тесты на Mocha и Playwright.

## Запуск

Нужны Node.js 22.18+, npm и Phantom. Для Devnet создайте `app/.env.local`.

```dotenv
VITE_NETWORK=devnet
VITE_RPC_URL=https://api.devnet.solana.com
VITE_PROGRAM_ID=ojfaRp5p9b8ZyK5VH5VQQQYxTWy8hi3QTorcTHtN19A
VITE_TEST_MINT=5LEMrHKh1Z8a6qsj1BNYNzBpjq1PeVaDVxW1kMHGqnRY
VITE_LIQUIDITY_MINT=2CLKeMqA9MJxitEwYZi1bXmQx14QXS3gCm5xSHSs5SDf
VITE_DEFI_POOL_ID=8biZWzVLXx9AC5N2c3mJjbeGLGMRJzuDksCSibnvHsB3
```

```sh
npm ci
npm run dev -w app
```

Откройте `http://127.0.0.1:5173` и подключите Phantom. Для Localnet задайте `VITE_NETWORK=localnet`, `VITE_RPC_URL=http://127.0.0.1:8899` и ID локальной программы, совпадающий с IDL. Raydium и функции Week 13 используют Devnet. [.env.example](.env.example)

[Demo Day и результаты тестов](docs/week15.md) · [Ограничения](docs/week14.md#ограничения)
