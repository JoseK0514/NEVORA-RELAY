# Relay · Five minutes in Sample kitchen

Use the fictional restaurant on a development build. There is no payment, real POS, external mail or live customer data. This walkthrough works on one phone. A paired iPad shows what the cook sees. For the older private QA branch, see the [hosting record](relay-hosting.md). It does not provide this build.

## Show an ordinary order first

1. **Open the kitchen.** On the Mac, the prepared launcher starts a private server and the dedicated Relay simulators. Use the fictional kitchen sign-in shown in Terminal on the iPhone. For a separate local checkout use the [repository demo](../../README.md) and choose Setup → Try the demo restaurant as the fictional owner. In Sample kitchen look for 101 at table 4 and 102 for takeout. Inventory starts with 6 kg of ground beef and 40 burger buns.
2. **Add the cook if a second screen is available.** On the phone set a practice PIN under Setup → My PIN. In Devices → Pair a device choose Station screen and Grill. Choose Pair this device with a kitchen on the signed-out iPad. Enter the temporary code and unlock as the assigned cook. On one device, use the owner's Kitchen screen for all stations.
3. **Add 103.** On a fresh demo tap Today → Send a sample order once. Table 7 gets one cheeseburger without onions and a salad. The cook sees the Grill task. Prep has the remaining tasks. The no-onions note represents a preference. The allergy exercise is separate.
4. **Cook and check stock.** Start the burger once. Check on-hand stock on the phone. Expect 5.850 kg of beef and 39 buns if nothing else has started. Tap Ready. Finish both Prep tasks and check the same quantities. Use on-hand, since available stock also reflects reservations.
5. **Hand off.** Find 103 at Pass, hand it off and look at Today. Use Undo while it is available, then hand off once more. Check that there is only one standing handoff. Under Setup → Demo restaurant choose Start the demo over and confirm only when ready to discard this practice kitchen and its device pairings.

## En español de Puerto Rico

1. Entra en el iPhone con la cuenta de prueba que aparece en la Mac. Si estás en otro restaurante de ejemplo, ve a Ajustes → Probar el restaurante de prueba. Busca la orden 101 de la mesa 4 y la 102 para llevar.
2. Para practicar con dos pantallas, crea un PIN en Ajustes → Mi PIN. En Dispositivos → Vincular un dispositivo, escoge la pantalla de estación y Grill. Vincula el iPad con el código y entra con el PIN. También puedes hacerlo todo en el iPhone.
3. En Hoy, toca Mandar una orden de muestra una vez. Busca la 103 de la mesa 7. Lleva una hamburguesa con queso sin cebolla y una ensalada.
4. Toca Empezar en la hamburguesa. Si no comenzaste otra orden, deben quedar 5.850 kg de carne y 39 panes. Toca Listo y termina las dos tareas de Prep. Confirma que las cantidades sigan iguales.
5. En Pase, toca Entregar. Prueba Deshacer mientras esté disponible y vuelve a entregar la orden. Revisa el resumen en Hoy. En Ajustes, Empezar la prueba de nuevo… restablece el inventario y desvincula los equipos de esa cocina.

## Separate recovery exercise

The [reviewer exercise](../apple/review-notes.md#operator-preparation) already has a parked 103. Do not send another sample order in that account. Retry the failed intake and confirm a single ticket after reconnecting. A queued retry is still unconfirmed. Test a late allergy change and a remake only with the separate scripted provider exercise. The sample-order button creates new tickets and cannot edit a ticket already in progress.

## What still needs a real kitchen

Check speech, Face ID, cellular reconnect, Spanish labels and handoff timing on an actual iPhone and iPad with a cook and manager. Keep all data fictional. Hosting and distribution have separate approval steps.
