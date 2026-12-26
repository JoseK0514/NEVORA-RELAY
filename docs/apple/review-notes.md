# Text for App Store Connect (draft)

Sign-in details go into the fields of App Store Connect and never into this file. The server address and the
account do not exist yet: see "Decisions" in `docs/apple/README.md`.

## Notes for the reviewer (English)

> Relay is a kitchen ticket screen with stock for restaurants. Orders arrive from the restaurant's point of sale. A cook taps Start,
> Ready and Hand off; each Start takes the recipe's ingredients out of stock.
>
> **One person on one device can see everything:**
>
> 1. Sign in with the account in the sign-in fields. It has a fictional restaurant.
> 2. Open **Setup → Demo restaurant → Open the demo restaurant**. It is a sample kitchen with two orders waiting. Nothing in it is real.
> 3. On **Kitchen**, tap **Start**, then **Ready** on an item. **Send a sample order** brings another order.
> 4. To replace one item: open it, choose **Report a mistake**, say what happened. Exactly one more is made, and its ingredients count once more.
> 5. Open **Pass** and tap **Hand off**. **Undo** is offered for a moment.
> 6. Open **Inventory**: the burgers you started are out of stock. **Today** shows the day.
> 7. **Start the demo over…** gives a fresh one at any time.
>
> **A shared kitchen screen** needs a second iPhone or iPad. In your own restaurant: Setup → Devices → Pair a device gives a
> code; on the second device choose "Pair this device with a kitchen". Staff then sign in with a PIN. Without a second
> device, the attached video shows it.
>
> **Accounts:** made in the app, free of charge. Deleting one is at Setup → My account → Delete account and happens
> at once. Please use an account you made yourself for that, so the review account keeps working.
>
> Face ID is optional and only opens the app. This version connects to no real point of sale; the sample orders come from Relay's own server.

## Recorrido en español

1. Entra con la cuenta de prueba.
2. Abre **Ajustes → Restaurante de prueba**. Es una cocina de muestra con dos pedidos en espera.
3. En **Cocina**, toca **Empezar** y luego **Listo**.
4. Si un platillo salió mal, ábrelo y toca **Avisar de un error**: se prepara uno más, y solo uno.
5. En **Pase**, toca **Entregar**.
6. En **Inventario** ves los ingredientes que se usaron.

## What to Test (TestFlight)

> Sign in and open Today. Send a sample order, report one item as made wrong, switch to another person and hand the order off.
> Turn Wi-Fi off for a minute and on again, and check that the order and the stock are right.
>
> Tell us: which screen, which device, which language, what you expected and what happened. Please use no real names of guests.
