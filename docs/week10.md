# Неделя 10 — Vault и RPC Dashboard

## Функции

Отдельный Liquidity Vault: депозит underlying-токена выпускает shares 1:1, вывод сжигает shares и переводит токены через CPI с подписью PDA.

Dashboard показывает SOL/SPL-балансы, reserve, shares, заказы и историю. Доступны Devnet и localnet, обновление после подтверждения и обработка RPC-ошибок.

Проверяются PDA, mint, владельцы token accounts, обеспечение shares и сумма вывода. Escrow, Vault shares и Raydium LP изолированы.

[Программа Devnet](https://explorer.solana.com/address/ojfaRp5p9b8ZyK5VH5VQQQYxTWy8hi3QTorcTHtN19A?cluster=devnet) · [Транзакции](week10-devnet-evidence.json).

## Проверки

Проверки: 36 локальных тестов, отдельно 6 Devnet-тестов; браузерные депозит/вывод, история, сборка и TypeScript. 13 opt-in тестов общего локального запуска пропущены; они не входят в 36 успешных. Helius и ручная подпись Phantom на этом этапе не проверялись.

## Запуск проверок

```sh
npm run test:rpc
anchor test --skip-build
npm run test:vault:devnet
npm run test:dashboard:devnet
```

## Ограничения

 Vault не инвестирует средства; shares имеют соотношение 1:1. Вывод rent и излишков reserve не реализован. Dashboard показывает ограниченную историю RPC.

## Пропорциональный Vault V2

Vault V2 и его UserCard создаются на отдельных PDA. Действующие PDA и инструкции Vault 1:1 продолжают работать.

- Депозит выпускает `floor(assets × supply / reserve)` shares. Вывод возвращает `floor(shares × reserve / supply)` underlying. Начальный депозит задаёт курс 1:1.
- UserCard хранит накопленные операции. Доступные для погашения shares берутся из SPL-счёта владельца.
- Инструкция `fund_vault_v2` пополняет учтённый резерв без выпуска shares. Прямые SPL-переводы остаются за пределами учёта. При полном внешнем сжигании shares и ненулевом учтённом резерве повторный выпуск заблокирован.
- Код использует подпись PDA для выпуска и перевода из резерва. Проверка Localnet охватывает двух вкладчиков, подписи SPL CPI и откат учёта при ошибке перевода.
