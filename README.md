# TrustPay

TrustPay — escrow для оплаты фрилансеров тестовыми SPL-токенами на Solana. Заказчик резервирует оплату до приёмки работы. Возврат требует согласия исполнителя.

- Escrow для SPL-токенов и отдельные инструкции для Mock USD.
- Балансы, статусы заказов и история транзакций.
- Отдельные Vault V1 и V2. В V2 доли рассчитываются пропорционально активам, операции владельца записываются в UserCard PDA.
- Vault V2 хранит пару токенов A/B, выполняет Raydium CPMM swap и управляет CLMM-позициями через CPI. Оператор может сменить диапазон одной транзакцией. Погашение долей в A/B доступно после закрытия позиции.

**Стек** · Rust, Anchor, Solana SPL Token, Raydium, React, TypeScript, Vite и Phantom.

Программа и PDA находятся в `programs/trustpay/`. Интерфейс в `app/`, расчёты и сборка транзакций в `shared/`, тесты в `tests/`. Резервы Vault отделены от escrow.

## Запуск

Нужны Node.js 22.18+, npm и Phantom с включённым Devnet.

```sh
npm ci
cp .env.example app/.env.local
npm run dev -w app
```

Откройте `http://127.0.0.1:5173` и подключите Phantom. Для подписи нужны тестовые SOL. Mock USD используется только в Devnet. При первой ребалансировке подготовьте таблицу адресов в интерфейсе Vault, затем выберите диапазон и подпишите операцию.

```sh
npm run build
```

Для локальной сборки программы и тестов нужны Solana CLI 2.1 и Anchor 0.31.1. Создайте локальный ключ один раз и запустите тесты.

```sh
mkdir -p .anchor
solana-keygen new --outfile .anchor/local-wallet.json
anchor test
```

Для локального escrow в интерфейсе задайте `VITE_NETWORK=localnet`, `VITE_RPC_URL=http://127.0.0.1:8899` и Program ID из `app/src/idl.json`.
