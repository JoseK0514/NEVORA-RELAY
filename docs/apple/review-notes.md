# Relay · private synthetic trial

**Relay by Velani · 0.1.0 (1) · internal test only.** The [signed trial](../review/relay-release-handoff.md) uses the isolated service until 30 December at 11:25 a.m. Puerto Rico time, with suspension scheduled five minutes earlier. Use the designated trial entry in the approved password store. Keep credentials out of documents, screenshots and chat. Use different fictional accounts for José, App Review and any destructive exercise. Only the operator prepares accounts. There is no open registration or real email in this trial.

## What to Test · English

Sign in with the test account. Open Setup → Exceptions and retry order 103. Check the kitchen on the other device. You should see just one copy. Start one burger and check that stock changes once. Try a brief disconnect, reconnect, then finish the order. Tell us the screen, language, device and what went wrong. Use fictional information only.

## Qué probar · Español de Puerto Rico

Entra con la cuenta de prueba. En Ajustes → Avisos, busca la orden 103 y toca Intentar de nuevo. Comprueba en la otra pantalla que llegó una sola vez. Empieza una hamburguesa y verifica que el inventario se descuente una sola vez. Desconecta el equipo por un momento, vuelve a conectarlo y termina la orden. Cuéntanos en qué pantalla pasó, el idioma y el modelo del equipo. Usa solo datos ficticios.

## App Review notes · English

Relay coordinates kitchen tickets and recipe stock on iPhone and iPad. This build connects to a separate test server with simulated orders. It takes no payments. Use the private sign-in fields provided in App Store Connect. The account opens the practice kitchen. The two waiting orders are fictional.

1. Open Kitchen. Start and finish a portion. Other required stations must finish before Hand off is available. Inventory shows the recipe quantities used. Today opens the day’s totals.
2. At the top of Setup, “Send an order to the kitchen” sends another practice order. An item reported as made incorrectly can be replaced once for each recorded mistake. Starting the replacement consumes its ingredients.
3. For the optional missing-ticket exercise, use the separately prepared account. Open Setup → Exceptions → order 103 → Try again. The queue receipt is provisional. Verify one ticket on Kitchen and the worker outcome in Resolved.
4. A second device is optional. Follow the pairing steps below to restrict that device to a station. Face ID is optional on a supported personal device.
5. Setup → My account → Delete account ends the account. For this irreversible check use a separate disposable identity provided privately. Transfer or close any non-demo restaurant first. The change history keeps actions under Deleted account. Free text can still contain names.

## Notas para revisión · Español

Relay organiza las órdenes de cocina y el inventario por receta. En esta versión todas las órdenes son de prueba y no se cobran pagos. Usa el acceso privado de App Store Connect. Abre Cocina, toca Empezar y luego Listo. Cuando todas las estaciones terminen, toca Entregar en el pase. Revisa el consumo en Inventario y el resumen en Hoy. En Ajustes, toca “Mandar una orden a la cocina” para enviar otra orden de práctica. Para el ejercicio de la orden 103 usa la cuenta preparada para esa prueba. Reintento en cola significa que aún falta confirmación. Busca la orden en Cocina y revisa el aviso en Resuelto. Para eliminar una cuenta usa una cuenta desechable en Ajustes → Mi cuenta → Eliminar cuenta. El historial conserva las acciones sin el nombre de la persona.

## Operator preparation

After authorization use the isolated acceptance server and the [hosting procedure](../review/relay-hosting.md). Create one fresh restaurant per reviewer. The dedicated exercise uses RELAY_REVIEW_RECOVERY=yes on the one-off reviewer job. Orders 101 and 102 will be on the board and 103 will be parked. The third ticket is a prepared scenario, not an outage. Running preparation twice must not send another order. A demo reset retires the old demo and its pairings. Do not reset during this walkthrough. No gate key, raw fixture, password, PIN, pairing code or recovery code belongs in Git, logs, screenshots or the beta description.

The reviewer receives credentials privately in the review sign-in fields. Keep José’s credentials in his approved secret store. Validate both from outside the Mac network before an upload request. Revoke trial sessions and expire access at the end. The local conductor fixture is 0407, which tests deliberate repeat failure and a stopped worker. Hosted ticket 103 tests retry through the normal running worker. A fast worker may finish before a queued screen is visible.

## José’s ten minutes · iPhone manager and iPad grill

| Time | Action | Expected |
| --- | --- | --- |
| 0–2 | On the phone sign in to Sample kitchen. Set a private kitchen PIN in Setup → My PIN. In Setup → Devices → Pair a device, select Station screen and Grill. On the signed-out iPad choose Pair this device with a kitchen, enter the code there and unlock with the assigned PIN. | iPad shows Grill and the acting person. No owner account or administrative screens. Do not select Manager device. |
| 2–3 | Note on-hand ground beef and buns. Find 103 in Setup → Exceptions. Look for it on the iPad before retry. | Failed · needs review. Order 103 is absent. A fixed outcome is unavailable. Avoid sending another sample order. |
| 3–5 | Tap Try again once. Background and reopen the phone. Check Open, Resolved and the grill. | Queued or retrying is still unconfirmed. On another failure it remains actionable. On success exactly one 103 appears for table 7, with a burger, cheese and no onions. The salad belongs to Prep. |
| 5–7 | Start the burger on the iPad. Compare on-hand stock with the phone. Finish it with Ready. | One start consumes 0.150 kg of beef and one bun. The initial demo starts with 6 kg and 40 buns on hand. With no other starts expect 5.850 kg and 39 buns. Reserved and available are separate. Ready does not deduct again. |
| 7–9 | Take only the tablet offline briefly. Continue Prep for 103 on the manager’s kitchen screen. Restore the network, then finish the salad and any remaining steps. Hand off once on Pass. | The board catches up. The same order is never handed off twice. Check history and stock after reopening. |
| 9–10 | Lock the iPad, switch to another assigned cook if present and sign out of the phone. Repeat key labels with Spanish (Puerto Rico). | The station stays restricted. No previous owner data shows. Record device, OS, language, build, time, expected and observed result. |

## Uncoached session and evidence

Reserve one cook and one manager who speak Puerto Rico Spanish for 20 minutes on a physical iPad and iPhone. No invitations have been sent. Give them the task “A customer is waiting for order 103. Find out what happened, finish it and check the stock.” Do not show them the checklist. Record time to first correct action, wrong starts, duplicate work, handoff attempts, help requests and their exact wording with consent. Ask them to explain what “Reintento en cola” promises. Stop if a participant tries to use real data.

Separately verify Face ID success, cancellation and fallback, spoken legal link and PIN labels, invitation correction and focus, Split View, portrait/landscape, maximum text, increased contrast, Reduce Motion, cellular and network loss. Use a fresh account for deletion, transfer and closure. Capture sanitized screenshots of Today, Grill, Exceptions, Pass and Inventory in both languages from the actual signed build. Current simulator evidence is for engineering review only.
