# Week 14 — TrustPay

Обновлены мобильный интерфейс, форма заказа, баланс и история с переходом в Explorer. Escrow, Liquidity Vault, Raydium Swap и CLMM используют прежнюю логику. Стек и запуск описаны в [README](../README.md#запуск).

## Проверки до ручного прогона

- TypeScript, Vite и Anchor прошли сборку. Vite предупредил о крупном JS-чанке, Anchor и SBF — о toolchain.
- Unit и Week 13: 44 и 11 тестов. Общий запуск Anchor: 82 прошли, 16 opt-in пропущены. Проверены роли и статусы escrow, CPI, изоляция Vault и rollback.
- Chrome и Localnet: подключение и отключение тестового кошелька, отказ подписи, депозит, сдача, выплата и возврат, SOL/SPL-балансы, история, депозит и вывод shares и ответ RPC 429. На 768/390/320 px без переполнения, без необработанных ошибок страницы.
- Devnet: 3 read-only проверки CPMM и CLMM, включая неверный тип пула. Swap проверен на desktop и 390 px. Формы Mock USD и CLMM загружены с данными Devnet, два запроса подписи отклонены тестовым провайдером, частичная подпись NFT сохранена. Необработанных ошибок страницы не было.
- Сверены подписи и метаданные 12 ранее финализированных транзакций Devnet. В автоматизированном прогоне новые транзакции отправлялись только на Localnet. [Доказательства](week13-chain-verification.json)
- Security Lab собран. На отдельном Localnet отклонены 12 некорректных операций, разрешённый вывод выполнен.

## Ручная проверка в Chrome и Phantom

29 ноября 2026, Solana Devnet.

| Сценарий | Результат в Devnet |
| --- | --- |
| Два аккаунта и выплата | Заказчик и исполнитель подключились. `Week14 Demo` создан на 1 Mock USD, сдан и оплачен. Исполнитель получил 1 Mock USD. [Создание](https://explorer.solana.com/tx/4aNpQ6aLp5SuGUkqY4QRHonTQ4pU9aHtFVHB7neUrq5GhDkyV5RYFdz7KVhvqoLpJb4pPtwHSK9c9HyXjLC16aP8?cluster=devnet) · [Сдача](https://explorer.solana.com/tx/3FSAUBJhgbXa8MJPJ6tUVLbQVYjkctXa91LE1PNqEYKZGcYrTYryrgwohAwtqd4aRDP561Y2U8n8wYChvFBQdR6z?cluster=devnet) · [Выплата](https://explorer.solana.com/tx/3mbsRR9rUo8xK1MNpM9Y6sh42q9msgRN81WWumVBusGrTGefk3sMNy7Q786ADyXA8NyWjNtXcyCEhxkSMyeLoVRk?cluster=devnet) |
| Отказ подписи | После отмены в Phantom появилось сообщение «Подпись отклонена». `Week14 Reject` и новая транзакция отсутствуют. Балансы заказчика остались 9 Mock USD и 0,0949632 SOL. |
| Согласованный возврат | Исполнитель согласовал отмену `Week14 Refund`, заказчик вернул 1 Mock USD. Статус «Возвращён», в escrow 0, у заказчика снова 9 Mock USD. [Депозит](https://explorer.solana.com/tx/2LcQngs4hoqpG8YYpW3X1CUZBgZa8UbKraEjKXtQWANxE1GcgCe7ZeFCkV3W7Cemz9vD3i1UnNW1wTP4Ffx99gNi?cluster=devnet) · [Согласие](https://explorer.solana.com/tx/5ctZBYhw1UMBQwkrSJeYmzgVkH6woEhAeeycJcgHKUWXDq5VroHEa8tfgKzL6temAaf3nChE3zUeKm1mn7daTuTn?cluster=devnet) · [Возврат](https://explorer.solana.com/tx/LMRQQCZrmd4TJuBdLV1gMvkeLTfg8sgAQbrEp6suxR8GbUwNP1PTHD1GD7dFEbvDFyF19yzqcnVCDaUBCQtEb9Q?cluster=devnet) |

При первой попытке сдачи окно Phantom закрылось, а TrustPay продолжил ждать подпись. Транзакция в Devnet не появилась. После обновления страницы повторная попытка прошла.

### Без ручного подтверждения в текущем прогоне

- Stablecoin Payments. Форма была заполнена, но заказ `Week14 Stablecoin` в Devnet не найден.
- Liquidity Vault. Подпись депозита и вывода в Phantom.
- Raydium Swap. Подпись новой сделки в Phantom.
- CLMM. Подпись открытия, изменения ликвидности, сбора и закрытия в Phantom.

## Повторные автоматические проверки

TypeScript и Vite собраны. Прошли 44 unit-теста и 11 тестов Week 13. CLI-прогон использовал программных тестовых подписантов. Все 20 транзакций финализированы в Devnet.

- **Liquidity Vault** · 6 Devnet-тестов прошли. Проверены выпуск и сжигание shares 1:1, изоляция escrow, ограничения вывода и история. [Депозит](https://explorer.solana.com/tx/4tB7y5Sbi3Q6Y4vPrYT7zDUQ9HrSxhEdHhtg2XR7kSzUGLVVcoVNDAg1FngKBNdRRBv85CsvyguSNQrgXP5tgTK8?cluster=devnet) · [Вывод](https://explorer.solana.com/tx/3eoN769RavVCpfzvPGifhxf9pSyY1i5RswRwWW2r5wxa7VVDhau7qQmwk5uXwjTtP51wHF4UXeRqeP7ESvBqgGHz?cluster=devnet)
- **Raydium Swap** · обе сделки прошли. В каждом направлении списался ровно 1 токен, выход был выше минимума котировки. [A → B](https://explorer.solana.com/tx/4Cim1i1V5UDA2RMZht2NU29MLY8JjQ6QaNjJ2DNoF2MgYypw2qZMdHaoiXEWgmv7D2hmqdzeTXrXWxVcHBqX2xyT?cluster=devnet) · [B → A](https://explorer.solana.com/tx/57JT1eR6sN37y4tDZYjtMZ19UmrhC1YesaYym5GiYMg1PvMcJQ9eTzsHQDAxxNqqV46AV5y4pcQ4GZmeUfT9sFVe?cluster=devnet)
- **Stablecoin Payments** · программно пройдены выплата и согласованный возврат. Сверены точные балансы, проверены ограничения ролей и повторной выплаты. [Выплата](https://explorer.solana.com/tx/2qA2BGnCXWb8PvJiaWuXjE89LuM6UMJQ5sQfKD4QkFLLzGHpMKjV3c9DYJ6CiNsjWeSTah8izuTaCKfSK7WNzRfv?cluster=devnet) · [Возврат](https://explorer.solana.com/tx/54qRMB6vXfg1Hx2CBwk23xajVqbgaqM3RiXXN5q36L3b2h7MeiAwjhPqBMdThAersnthwjKa689rbpkno4ceHWC4?cluster=devnet)
- **CLMM** · открыли позицию, увеличили и уменьшили ликвидность, вызвали сбор комиссий и закрыли позицию. После закрытия аккаунт позиции отсутствовал. [Открытие](https://explorer.solana.com/tx/2PqhP5V96ur7u1GzdB6FpZRDz4DGmGwJxBZxPkVGexa2jqWMfpypUdeSkdrZjGy5bbzJfnDw9SSmBHRTf5nJiYPN?cluster=devnet) · [Сбор](https://explorer.solana.com/tx/usPTNJxcbgqrAaZo5S4GiemeXrMFVaipKj3gux3XZzVQL3cGm8FdqrvHYRhheoBaUSEgYw4xbnqysQsTkpdwt9u?cluster=devnet) · [Закрытие](https://explorer.solana.com/tx/4SP44Nj4At5U4w2fmnJgk3BxULUQDJZqNV9px4JaQGxYd2PRub8uJhBU3jRaJZd97w4tkhMQXLAUCcD9VDnUFPT9?cluster=devnet)
- **Vault в Chrome** · автоматизированный депозит 2,5 и вывод 1 токена. Проверены обновление балансов, история, мобильный экран и обработка RPC 429. [Депозит](https://explorer.solana.com/tx/4AkRJa8MvFeGcoEHHd7zzGeaJqCHJVqK2C3Pzj1AW2jHfdsKDQaA8Et2pd3bTTgVGAcQQJPXe1r3tr7FP79KsRn2?cluster=devnet) · [Вывод](https://explorer.solana.com/tx/4DzPGtS16dmVnWUbYBCNvMMbxwNck8pS2L3TNQdD4k8YQHtScaQ5otHY37oNaEzxVEL5vYnhw3XEBwouxuu7PPcn?cluster=devnet)
- **Chrome** · экран Swap проверен на desktop и 390 px. Формы Mock USD и CLMM загрузились с данными Devnet, тестовый провайдер отклонил оба запроса подписи. Частичная подпись NFT сохранилась. Необработанных ошибок страницы не было.

## Ограничения

- Escrow поддерживает classic SPL без арбитража, таймаута или автоматического возврата. Mock USD — тестовый токен без резервов.
- Vault выпускает и погашает shares 1:1 и не инвестирует средства. Баланс берётся из share ATA. Отдельного PDA пользователя и второго резерва в одном Vault нет.
- Swap работает через Raydium CPMM со свободными средствами кошелька. Котировка действует 30 секунд.
- Смена диапазона CLMM требует закрытия и открытия позиции. Положительное начисление комиссий не подтверждено.
- Независимый аудит не проводился.
