// Spanish for the sentences the server writes itself: refusals, the steps of Setup, what needs attention and
// the history of an order. They are stored and tested in English; a person who reads Spanish gets them
// through `inSpanish` when the answer leaves the server.
//
// Keys are the English sentences with %@ where something is filled in. `test/domain/spanish.test.ts` reads
// the sources and fails for a sentence without Spanish.

/** Small words that are filled into a sentence and are not names. */
const WORDS: Record<string, string> = {
  mass: 'peso',
  volume: 'volumen',
  count: 'unidades',
  owner: 'dueño',
  manager: 'gerente',
  kitchen: 'cocina',
  expediter: 'pase',
  posted: 'registrado',
  canceled: 'cancelado',
  closed: 'cerrado',
  'marked for recount': 'marcado para contar de nuevo',
  queued: 'por hacer',
  preparing: 'en preparación',
  started: 'empezado',
  ready: 'listo',
  recalled: 'devuelto',
  'no modifiers': 'sin cambios',
  POS: 'Punto de venta',
  Portion: 'Porción',
};

const SENTENCES: Record<string, string> = {
  // Signing in, codes and accounts
  'This account was deleted.': 'Esta cuenta se eliminó.',
  'This account is still in use, so it needs its current password. If you forgot it, ask the owner for a password code.':
    'Esta cuenta sigue en uso, así que necesita su contraseña actual. Si la olvidaste, pide al dueño un código de contraseña.',
  'This email already has a RELAY account, so it needs its current password.': 'Este correo ya tiene una cuenta de Relay, así que necesita su contraseña actual.',
  'This account is not used only here, so this code cannot change its password.':
    'Esta cuenta también se usa en otro restaurante, así que este código no puede cambiar su contraseña.',
  'This person’s account is not used only here, so its password cannot be changed from here.':
    'La cuenta de esta persona también se usa en otro restaurante, así que su contraseña no se puede cambiar desde aquí.',
  'This account already owns this restaurant.': 'Esta cuenta ya es la del dueño de este restaurante.',
  'This person already has access to this location. Edit their access instead.': 'Esta persona ya tiene acceso a este local. Cambia su acceso.',
  'Sign in to continue.': 'Inicia sesión para continuar.',
  'Sign in again.': 'Inicia sesión de nuevo.',
  'Your session ended. Sign in again.': 'Tu sesión terminó. Inicia sesión de nuevo.',
  'Your access changed. Sign in again.': 'Tu acceso cambió. Inicia sesión de nuevo.',
  'This code no longer works. Ask for a new one.': 'Este código ya no sirve. Pide uno nuevo.',
  'This code no longer works. Ask the owner for a new one.': 'Este código ya no sirve. Pide uno nuevo al dueño.',
  'This code was already used. Ask the owner for a new one.': 'Este código ya se usó. Pide uno nuevo al dueño.',
  'That code is not right. Check it and try again.': 'Ese código no es correcto. Revísalo e intenta de nuevo.',
  'Your email is already confirmed.': 'Tu correo ya está confirmado.',
  'An account with this email already exists. Sign in instead.': 'Ya existe una cuenta con este correo. Inicia sesión.',
  'Another account uses this email.': 'Otra cuenta usa este correo.',
  'Relay cannot send email here. Use your password or a recovery code.': 'Relay no puede enviar correos aquí. Usa tu contraseña o un código de recuperación.',
  'Confirm your email first, or use your password.': 'Primero confirma tu correo, o usa tu contraseña.',
  'This account already has a password. Change it instead.': 'Esta cuenta ya tiene contraseña. Cámbiala.',
  'This account has no password yet. Create one first.': 'Esta cuenta todavía no tiene contraseña. Primero crea una.',
  'This account has no password. Use a code sent to your email.': 'Esta cuenta no tiene contraseña. Usa un código enviado a tu correo.',
  'That email and password do not match an account.': 'Ese correo y esa contraseña no corresponden a ninguna cuenta.',
  'This email already has an account. Enter its current password to accept.': 'Este correo ya tiene una cuenta. Escribe su contraseña actual para aceptar.',
  'This email has a RELAY account without a password. Sign in with a code sent to it, create a password under My account, then accept the invitation.':
    'Este correo tiene una cuenta de Relay sin contraseña. Inicia sesión con un código enviado a él, crea una contraseña en Mi cuenta y luego acepta la invitación.',
  'Enter a valid email address.': 'Escribe un correo válido.',
  'That is already your email.': 'Ese ya es tu correo.',
  'That email and recovery code do not match.': 'Ese correo y ese código de recuperación no coinciden.',
  'Recovery codes are for owners. If you forget your password, ask the owner for a password code.':
    'Los códigos de recuperación son para dueños. Si olvidas tu contraseña, pide al dueño un código de contraseña.',
  'Your password was changed a moment ago. Try again with the new one.': 'Tu contraseña cambió hace un momento. Intenta de nuevo con la nueva.',
  'Choose a password different from the current one.': 'Elige una contraseña distinta de la actual.',
  'That password is too long.': 'Esa contraseña es demasiado larga.',
  'Use a password of at least 10 characters.': 'Usa una contraseña de al menos 10 caracteres.',
  'That password is not right.': 'Esa contraseña no es correcta.',
  'Your current password is not right.': 'Tu contraseña actual no es correcta.',
  'Your restaurants changed in the meantime. Check what happens to each one and try again.':
    'Tus restaurantes cambiaron mientras tanto. Revisa qué pasa con cada uno e intenta de nuevo.',
  'Too many attempts. Try again in %@ seconds.': 'Demasiados intentos. Intenta de nuevo en %@ segundos.',

  // PINs, people and devices
  'A PIN is 4 to 8 digits.': 'Un PIN tiene de 4 a 8 números.',
  'Choose a PIN that is harder to guess.': 'Elige un PIN más difícil de adivinar.',
  'That PIN is not right.': 'Ese PIN no es correcto.',
  'Choose a PIN to unlock kitchen devices.': 'Elige un PIN para desbloquear los dispositivos de cocina.',
  'Enter your PIN to continue.': 'Escribe tu PIN para seguir.',
  'This device is locked. Unlock to continue.': 'Este dispositivo está bloqueado. Desbloquéalo para seguir.',
  'The owner sets their own PIN.': 'El dueño pone su propio PIN.',
  'The owner’s access cannot be changed here.': 'El acceso del dueño no se puede cambiar aquí.',
  'Kitchen and pass staff use a PIN. Set a new PIN instead.': 'El personal de cocina y del pase usa un PIN. Pon un PIN nuevo.',
  'This person also works at a location you don’t manage, and their PIN opens the screens there too. Ask the owner to set it.':
    'Esta persona también trabaja en un local que no administras, y su PIN abre las pantallas de allí. Pide al dueño que lo cambie.',
  'This device is not paired with a restaurant.': 'Este dispositivo no está vinculado con ningún restaurante.',
  'Kitchen staff sign in on a device paired with the restaurant.': 'El personal de cocina entra en un dispositivo vinculado con el restaurante.',
  'This device is no longer paired with the restaurant.': 'Este dispositivo ya no está vinculado con el restaurante.',
  'Only a paired kitchen device can be locked. Sign out instead.': 'Solo se puede bloquear un dispositivo de cocina vinculado. Aquí, cierra sesión.',
  'You are not assigned to this device. Ask a manager to update your stations.': 'No tienes asignado este dispositivo. Pide a un gerente que cambie tus estaciones.',
  'Choose the station this tablet works for.': 'Elige la estación de esta tableta.',
  'This invitation expired. Ask for a new one.': 'Esta invitación caducó. Pide una nueva.',
  'This invitation was withdrawn. Ask for a new one.': 'Esta invitación se retiró. Pide una nueva.',
  'This invitation was already used. Remove the person’s access instead.': 'Esta invitación ya se usó. Quita el acceso de la persona.',
  'This invitation was already used.': 'Esta invitación ya se usó.',
  'This pairing code expired. Create a new one.': 'Este código de vinculación caducó. Crea uno nuevo.',
  'This pairing code was already used. Create a new one.': 'Este código de vinculación ya se usó. Crea uno nuevo.',
  'This person no longer has access. Invite them again.': 'Esta persona ya no tiene acceso. Invítala de nuevo.',
  'Choose at least one permission, or remove the person’s access.': 'Elige al menos un permiso, o quita el acceso de la persona.',
  'Choose at least one thing this person may do.': 'Elige al menos una cosa que esta persona pueda hacer.',
  'This person has a different role at another location. Ask for an invitation with the same role.':
    'Esta persona tiene otro puesto en otro local. Pide una invitación con el mismo puesto.',
  'This person has a different role at another location. Invite them with the same role.': 'Esta persona tiene otro puesto en otro local. Invítala con el mismo puesto.',
  'You cannot change your own access.': 'No puedes cambiar tu propio acceso.',
  'You cannot grant access you do not have: %@.': 'No puedes dar un acceso que tú no tienes: %@.',
  'A %@ cannot hold: %@.': 'Un puesto de %@ no puede tener: %@.',
  'Support access needs a reason and an end time of at most 72 hours.': 'El acceso de soporte necesita un motivo y una hora de fin, como máximo en 72 horas.',

  // Not allowed
  'A PIN can’t be changed on a shared kitchen screen. Ask a manager to set a new one.':
    'El PIN no se puede cambiar en una pantalla de cocina compartida. Pide a un gerente que ponga uno nuevo.',
  'Change your password from your own sign-in, not a shared device.': 'Cambia tu contraseña desde tu propia sesión, no en un dispositivo compartido.',
  'Create a restaurant from your own sign-in, not a shared device.': 'Crea un restaurante desde tu propia sesión, no en un dispositivo compartido.',
  'Do this from your own sign-in, not a shared device.': 'Haz esto desde tu propia sesión, no en un dispositivo compartido.',
  'Open the demo restaurant from your own sign-in, not a shared device.': 'Abre el restaurante de prueba desde tu propia sesión, no en un dispositivo compartido.',
  'Only a demo restaurant can be started over.': 'Solo un restaurante de prueba se puede empezar de nuevo.',
  'Only a manager can reset someone else’s PIN.': 'Solo un gerente puede cambiar el PIN de otra persona.',
  'Only someone who manages devices can remove this pairing. Ask an owner or manager.':
    'Solo quien administra los dispositivos puede quitar esta vinculación. Pide ayuda al dueño o a un gerente.',
  'Only the owner can add a location, from their own sign-in.': 'Solo el dueño puede agregar un local, desde su propia sesión.',
  'You can do this for kitchen and pass staff only. Ask the owner.': 'Solo puedes hacer esto con el personal de cocina y del pase. Pide ayuda al dueño.',
  'Start this task before marking it ready.': 'Empieza este trabajo antes de marcarlo como listo.',
  'A newer POS change replaced this one. Review the current change.': 'Un cambio más nuevo del punto de venta reemplazó a este. Revisa el cambio actual.',
  'This change was already resolved.': 'Este cambio ya se resolvió.',
  'Your access does not allow this action at this location.': 'Tu acceso no permite hacer esto en este local.',
  'Your access does not allow this at this location.': 'Tu acceso no permite esto en este local.',

  // Names and times
  'Enter a name for the device.': 'Escribe un nombre para el dispositivo.',
  'Enter a name for the ingredient.': 'Escribe un nombre para el ingrediente.',
  'Enter a name for the location.': 'Escribe un nombre para el local.',
  'Enter a name for the recipe.': 'Escribe un nombre para la receta.',
  'Enter a name for the station.': 'Escribe un nombre para la estación.',
  'Enter a restaurant name and a location name.': 'Escribe un nombre para el restaurante y otro para el local.',
  'Enter the person’s name.': 'Escribe el nombre de la persona.',
  'Enter your name.': 'Escribe tu nombre.',
  'Service day cutoff is a time such as 04:00.': 'El cierre del día es una hora, como 04:00.',
  'Service day is a date such as 2026-12-24.': 'El día de servicio es una fecha, como 2026-12-24.',
  '“%@” is not a recognized time zone.': '“%@” no es una zona horaria conocida.',
  'A location named “%@” already exists.': 'Ya existe un local llamado “%@”.',
  'A station named “%@” already exists.': 'Ya existe una estación llamada “%@”.',

  // Tickets
  'This order was already handed off.': 'Esta orden ya se entregó.',
  'This order was already handed off or canceled.': 'Esta orden ya se entregó o se canceló.',
  'This order is not ready for handoff.': 'Esta orden no está lista para entregar.',
  'This order is not handed off.': 'Esta orden no está entregada.',
  'This order is on hold until a manager reviews it.': 'Esta orden está detenida hasta que un gerente la revise.',
  'This order changed. Review the current ticket before acting.': 'Esta orden cambió. Revisa cómo está ahora antes de seguir.',
  'This order still has kitchen work in progress. Use a remake on the ticket instead.': 'La cocina todavía trabaja en esta orden. Usa Rehacer en la orden.',
  'This order’s kitchen work changed. Review the current ticket before acting.': 'El trabajo de cocina de esta orden cambió. Revisa cómo está ahora antes de seguir.',
  'This portion is already closed.': 'Esta porción ya está cerrada.',
  'This portion was canceled or replaced. Review the current ticket.': 'Esta porción se canceló o se cambió por otra. Revisa la orden.',
  'This portion is no longer being prepared.': 'Esta porción ya no se está preparando.',
  'This portion already started.': 'Esta porción ya se empezó.',
  'This portion changed on another device. Review its current state before acting.': 'Esta porción cambió en otro dispositivo. Revisa cómo está ahora antes de seguir.',
  'This portion has not started cooking, so there is nothing to remake.': 'Esta porción no se ha empezado, así que no hay nada que rehacer.',
  'Your station has not started this portion, so there is nothing to remake.': 'Tu estación no ha empezado esta porción, así que no hay nada que rehacer.',
  'This portion belongs to a station you are not assigned to.': 'Esta porción es de una estación que no tienes asignada.',
  'This task belongs to a station you are not assigned to.': 'Este trabajo es de una estación que no tienes asignada.',
  'This task is already %@.': 'Este trabajo ya está %@.',
  'This task has not been started.': 'Este trabajo no se ha empezado.',
  'This task is already ready. Recall it, or report a mistake.': 'Este trabajo ya está listo. Devuélvelo, o avisa de un error.',
  'Only a ready task can be recalled.': 'Solo se puede devolver un trabajo que está listo.',
  'This device is out of date with the location authority. Reload before acting.': 'Este dispositivo no está al día. Vuelve a cargar antes de seguir.',
  'This ticket is less than %@ minutes old. Finish it in the kitchen.': 'Esta orden tiene menos de %@ minutos. Termínala en la cocina.',
  'A replacement is only for an order that was already handed off.': 'Una reposición es solo para una orden que ya se entregó.',
  'Say how many pieces of %@ to send, from 1 to %@.': 'Indica cuántas porciones de %@ hay que mandar, de 1 a %@.',
  'Say what happened to the food that was already prepared.': 'Indica qué pasó con la comida que ya estaba preparada.',
  'Only the person who tapped Hand off can undo it.': 'Solo quien tocó Entregar puede deshacerlo.',
  'Only the person who tapped Start can undo it.': 'Solo quien tocó Empezar puede deshacerlo.',
  'The order changed after it was handed off, so Hand off can no longer be undone. Review the change on the order.':
    'La orden cambió después de entregarse, así que la entrega ya no se puede deshacer. Revisa el cambio en la orden.',
  'Another station has already started this portion, so Start can no longer be undone.': 'Otra estación ya empezó esta porción, así que ya no se puede deshacer.',
  'Hand off can be undone for %@ seconds. If something is missing, send a replacement.': 'La entrega se puede deshacer durante %@ segundos. Si falta algo, manda una reposición.',
  'Start can be undone for %@ seconds. If the food will not be served, report a mistake.':
    'Empezar se puede deshacer durante %@ segundos. Si la comida no se va a servir, avisa de un error.',
  'Waiting for %@ · %@ %@': 'Falta %1$@ · %2$@ %3$@',
  'Quarantined after recovery: a manager must reconcile this order': 'Detenida tras la recuperación: un gerente debe revisar esta orden',

  // Stations and the menu
  'No menu items are in that category.': 'No hay platos en esa categoría.',
  'This item is new in the POS. Refresh the menu first, then choose its station.': 'Este plato es nuevo en el punto de venta. Primero actualiza el menú y luego elige su estación.',
  '%@ has no station now. Choose its station first, then try again.': '%@ no tiene estación. Primero elige su estación y luego intenta de nuevo.',
  '%@ is not mapped to a station.': '%@ no va a ninguna estación.',
  'Only an item without a station can be sent to one.': 'Solo un plato sin estación se puede mandar a una.',
  '%@ is not routed to a station': '%@ no va a ninguna estación',
  'Choose a different station to move the work to.': 'Elige otra estación para pasarle el trabajo.',
  '%@ still has open tickets. Finish them, or move them to another station first.': '%@ todavía tiene órdenes abiertas. Termínalas, o pásalas primero a otra estación.',
  '%@ still goes to %@. Move its work to another station first.': '%1$@ todavía va a %2$@. Primero pasa su trabajo a otra estación.',
  'One of those stations does not exist at this location.': 'Una de esas estaciones no existe en este local.',

  // Stock and recipes
  'This entry was already reversed.': 'Este registro ya se corrigió.',
  'A conversion between weight, volume and count needs a manager’s approval.': 'Una conversión entre peso, volumen y unidades necesita la aprobación de un gerente.',
  'This ingredient was counted after this entry, so the count already put the amount right. If it is still wrong, count it again.':
    'Este ingrediente se contó después de este registro, así que el conteo ya corrigió la cantidad. Si sigue mal, cuéntalo de nuevo.',
  'This count is already %@.': 'Este conteo ya está %@.',
  'A count for %@ is already open. Finish or cancel it first.': 'Ya hay un conteo abierto de %@. Primero termínalo o cancélalo.',
  'A count for %@ is already open.': 'Ya hay un conteo abierto de %@.',
  'This count is already closed.': 'Este conteo ya está cerrado.',
  'Enter the counted quantity before finalizing.': 'Escribe la cantidad contada antes de terminar.',
  'Enter the counted quantity.': 'Escribe la cantidad contada.',
  'This stock effect was already recorded.': 'Este movimiento de inventario ya se registró.',
  'An ingredient is in the list twice. Count each ingredient once.': 'Un ingrediente está dos veces en la lista. Cuenta cada ingrediente una sola vez.',
  'Each ingredient can appear once in a recipe.': 'Cada ingrediente puede aparecer una sola vez en una receta.',
  'An ingredient named “%@” already exists at this location.': 'Ya existe un ingrediente llamado “%@” en este local.',
  '%@ is reserved for open tickets and cannot be archived yet.': '%@ está apartado para órdenes abiertas y todavía no se puede archivar.',
  'An ingredient referenced by this action no longer exists.': 'Uno de los ingredientes ya no existe.',
  'An adjusting modifier needs an ingredient, amount, unit and direction.': 'Un modificador que ajusta el inventario necesita ingrediente, cantidad, unidad y si suma o resta.',
  'That quantity is too small to record in this ingredient’s base unit.': 'Esa cantidad es demasiado pequeña para la unidad de este ingrediente.',
  '%@: that amount is too small to track in %@.': '%1$@: esa cantidad es demasiado pequeña para llevarla en %2$@.',
  'A conversion from the base unit to itself is not needed.': 'No hace falta convertir una unidad en sí misma.',
  'Enter a name for the pack, like “case” or “bag”.': 'Escribe un nombre para el empaque, como “caja” o “bolsa”.',
  '"%@" is not a supported base unit. Use one of: %@.': '“%1$@” no es una unidad que Relay use. Usa una de estas: %2$@.',
  '%@ already converts to %@ exactly. Pack conversions are for names like “case” or “bag”.':
    '%1$@ ya se convierte exactamente en %2$@. Los empaques son para nombres como “caja” o “bolsa”.',
  'Only receipts, spoilage and opening counts can be reversed. Use a count to correct anything else.':
    'Solo se pueden corregir entregas de proveedor, desperdicio y conteos iniciales. Para lo demás, usa un conteo.',
  'Publish this recipe before mapping it to a menu item.': 'Publica esta receta antes de asignarla a un plato.',
  'Quantity must be a decimal string.': 'La cantidad debe ser un número.',
  '"%@" is not a valid quantity (up to 12 digits and 6 decimals).': '“%@” no es una cantidad válida (hasta 12 cifras y 6 decimales).',
  'Quantity is out of range.': 'La cantidad es demasiado grande.',
  'Quantity cannot be negative.': 'La cantidad no puede ser negativa.',
  'Quantity must be greater than zero.': 'La cantidad debe ser mayor que cero.',
  'Base unit "%@" is not a supported unit.': '“%@” no es una unidad que Relay use.',
  '"%@" measures %@ but this ingredient is tracked by %@. Add an approved ingredient-specific conversion first.':
    '“%1$@” mide %2$@, pero este ingrediente se lleva por %3$@. Primero agrega una conversión para este ingrediente.',
  'No conversion from "%@" to %@ exists for this ingredient.': 'Este ingrediente no tiene conversión de “%1$@” a %2$@.',

  // The POS and the demo
  'This POS connection was disconnected.': 'Esta conexión con el punto de venta se desconectó.',
  'This location already has a POS connection. Disconnect it first.': 'Este local ya tiene un punto de venta conectado. Primero desconéctalo.',
  'Choose the POS location for this connection first.': 'Primero elige el local del punto de venta para esta conexión.',
  'Enter the merchant ID, API key and signing secret together.': 'Escribe juntos el ID del comercio, la clave API y el secreto de firma.',
  'Orders were already received for the current mapping. Disconnect and reconnect to map a different POS location.':
    'Ya llegaron órdenes con la conexión actual. Para elegir otro local del punto de venta, desconéctalo y conéctalo de nuevo.',
  'The POS rejected these credentials. Nothing was saved.': 'El punto de venta rechazó estos datos. No se guardó nada.',
  'That POS location is already connected to another RELAY location.': 'Ese local del punto de venta ya está conectado con otro local de Relay.',
  'That POS location does not belong to this merchant.': 'Ese local del punto de venta no es de este comercio.',
  'No adapter is installed for “%@”.': 'Relay no tiene conexión para “%@”.',
  'The POS could not be reached. Try again.': 'No se pudo conectar con el punto de venta. Intenta de nuevo.',
  'The POS answered %@.': 'El punto de venta respondió %@.',
  'The POS did not return an order page.': 'El punto de venta no envió las órdenes.',
  'The POS did not return a catalog.': 'El punto de venta no envió el menú.',
  'The POS did not return locations.': 'El punto de venta no envió sus locales.',
  'The POS rejected these credentials.': 'El punto de venta rechazó estos datos.',
  'The connection was interrupted': 'Se cortó la conexión',
  'Synthetic provider for development and verification only.': 'Proveedor de prueba, solo para desarrollo y verificación.',
  'Proves RELAY intake, kitchen and stock behavior; says nothing about a real POS.':
    'Comprueba cómo Relay recibe órdenes y maneja la cocina y el inventario; no dice nada de un punto de venta real.',
  'No payments, taxes, discounts, customer data or write-back.': 'Sin pagos, impuestos, descuentos ni datos de clientes, y no escribe nada en el punto de venta.',
  'Sample orders for the demo restaurant only. No POS is connected.': 'Solo órdenes de muestra para el restaurante de prueba. No hay ningún punto de venta conectado.',
  'The Simulated POS rejected that.': 'El punto de venta simulado rechazó eso.',
  'Connect the Simulated POS to this location first.': 'Primero conecta el punto de venta simulado con este local.',
  'Choose the POS location before sending a ticket.': 'Elige el local del punto de venta antes de mandar una orden.',
  'The Simulated POS is only available in a development environment.': 'El punto de venta simulado solo existe en un entorno de desarrollo.',
  'The demo restaurant is still being prepared. Try again.': 'El restaurante de prueba todavía se está preparando. Intenta de nuevo.',
  'The demo restaurant has one location. Add locations in your own restaurant.': 'El restaurante de prueba tiene un solo local. Agrega locales en tu propio restaurante.',
  'A POS can’t be connected to the demo restaurant. Set up your own restaurant first.':
    'No se puede conectar un punto de venta al restaurante de prueba. Primero configura tu propio restaurante.',
  'The demo restaurant keeps its sample orders. Start it over if you want a fresh one.':
    'El restaurante de prueba conserva sus órdenes de muestra. Empiézalo de nuevo si lo quieres limpio.',
  'Sample orders can only be sent in the demo restaurant.': 'Las órdenes de muestra solo se pueden mandar en el restaurante de prueba.',
  '%@ sample orders are already open. Finish one before sending another.': 'Ya hay %@ órdenes de muestra abiertas. Termina una antes de mandar otra.',

  // What needs attention, and recovery
  'This item was already reconciled.': 'Esto ya se revisó.',
  'This item was already resolved.': 'Esto ya se resolvió.',
  'The kitchen doesn’t have this item yet. Choose its station, or pick another outcome.': 'La cocina todavía no tiene este plato. Elige su estación o elige otro resultado.',
  'Only the worker can confirm this update. Check Failed work for its status.': 'Solo el sistema puede confirmar la actualización. Mira su estado en Trabajo que falló.',
  'The POS sent conflicting versions of this order.': 'El punto de venta envió versiones contradictorias de esta orden.',
  'Reconnect the POS before checking for missed tickets.': 'Vuelve a conectar el punto de venta antes de buscar órdenes que faltan.',
  'Waiting for the POS order update.': 'Esperando la actualización de la orden del punto de venta.',
  'Waiting for the check for missed tickets.': 'Esperando la búsqueda de órdenes que faltan.',
  'Worker confirmed: %@': 'El sistema confirmó el resultado: %@',
  'Use the test account provided for this trial.': 'Usa la cuenta que recibiste para esta prueba.',
  'This work is not waiting for review.': 'Este trabajo no está esperando revisión.',
  'A balance is reconciled by accepting it or entering a counted quantity.': 'Una cantidad se revisa aceptándola o escribiendo lo que se contó.',
  'An order is reconciled by confirming its current state against the POS and the pass.': 'Una orden se revisa comparando cómo está con el punto de venta y con el pase.',
  'This change can be resolved with: %@.': 'Este cambio se puede resolver con: %@.',
  'Decide this on the order: acknowledge the change or send a replacement.': 'Decide esto en la orden: acepta el cambio o manda una reposición.',
  '%@ orders and %@ stock balances still need a recorded decision.': 'Falta decidir sobre %1$@ órdenes y %2$@ cantidades de inventario.',
  'This recovery was already completed.': 'Esta recuperación ya se terminó.',
  'This location is in recovery. A manager must reconcile uncertain work before service resumes.':
    'Este local está en recuperación. Un gerente debe revisar lo dudoso antes de seguir con el servicio.',

  // The request itself
  'This command ID was already used for a different request. Nothing was changed.': 'Esta petición ya se usó para otra cosa. No se cambió nada.',
  'commandId must be 8-80 URL-safe characters.': 'La petición no es válida.',
  'Invalid %@ payload: %@': 'Los datos no son válidos: %2$@',
  'Invalid %@ payload.': 'Los datos no son válidos.',
  'Unknown command type "%@".': 'Esta versión de Relay no conoce esa acción. Actualiza la app.',
  'This list can’t be continued from here. Load it again.': 'Esta lista no puede seguir desde aquí. Cárgala de nuevo.',
  'Unknown order state filter.': 'Ese filtro de órdenes no existe.',
  'Export kind is one of: stock-movements, orders, audit.': 'Ese tipo de archivo no existe.',
  'Webhook rejected.': 'Aviso rechazado.',
  'Something in this request is not valid.': 'Algo de lo que escribiste no es válido. Revísalo e intenta de nuevo.',
  'That record cannot be changed.': 'Ese registro no se puede cambiar.',
  'Something went wrong on the server. Nothing was changed.': 'Algo falló en el servidor. No se cambió nada.',
  'Not found.': 'No existe.',
  'The text has a character that cannot be stored.': 'El texto tiene un carácter que no se puede guardar.',

  // Setup
  'Restaurant and location': 'Restaurante y local',
  '%@ · %@ time · day starts at %@': '%1$@ · hora de %2$@ · el día empieza a las %3$@',
  'Connect the POS': 'Conectar el punto de venta',
  '%@ connected': '%@: conectado',
  'Not connected': 'Sin conectar',
  'Choose the POS location': 'Elegir el local del punto de venta',
  'Mapped and verified by a received order': 'Elegido, y comprobado con una orden recibida',
  'Mapped — not yet verified by an order': 'Elegido, sin comprobar todavía con una orden',
  'Not mapped': 'Sin elegir',
  'Import the menu': 'Traer el menú',
  '1 item': '1 plato',
  '%@ items': '%@ platos',
  'Choose stations': 'Elegir las estaciones',
  '1 station': '1 estación',
  '%@ stations': '%@ estaciones',
  'Send the menu to stations': 'Mandar menú a estaciones',
  '%@ of %@ items has a station': '%1$@ de %2$@ platos tiene estación',
  '%@ of %@ items have a station': '%1$@ de %2$@ platos tienen estación',
  'Pair a kitchen screen': 'Vincular una pantalla de cocina',
  '1 device': '1 dispositivo',
  '%@ devices': '%@ dispositivos',
  'Invite staff': 'Invitar al personal',
  '%@ staff · %@ pending': '%1$@ en el equipo · %2$@ por aceptar',
  'Send a test ticket': 'Mandar orden de prueba',
  'A ticket has reached the kitchen': 'Ya llegó una orden a la cocina',
  'No ticket received yet': 'Todavía no llega ninguna orden',
  'Recipes for your best sellers': 'Recetas de más venta',
  '%@ of %@ items tracks stock': '%1$@ de %2$@ platos descuenta inventario',
  '%@ of %@ items track stock': '%1$@ de %2$@ platos descuentan inventario',
  'Opening count': 'Conteo inicial',
  'No ingredients yet': 'Todavía no hay ingredientes',
  '1 ingredient counted': '1 ingrediente contado',
  '%@ ingredients counted': '%@ ingredientes contados',
  '%@ of %@ ingredients not counted yet': 'Falta contar %1$@ de %2$@ ingredientes',
  'The kitchen is live': 'La cocina funciona',
  'Every ingredient accounted for': 'Cada ingrediente bajo control',

  // What needs attention
  '%@ has no published recipe. Kitchen work continues; its stock estimate is incomplete.':
    '%@ no tiene receta publicada. La cocina sigue igual, pero su inventario queda incompleto.',
  '%@ has a modifier with no recipe rule. Kitchen work continues; its stock estimate is incomplete.':
    '%@ tiene un modificador sin regla en la receta. La cocina sigue igual, pero su inventario queda incompleto.',
  '%@ on-hand is below zero (%@). Count or receive stock.': '%1$@ está por debajo de cero (%2$@). Cuéntalo o registra una entrega.',
  'Open orders need %@ more %@ than you have.': 'Las órdenes abiertas necesitan %1$@ más de %2$@ de lo que hay.',
  '%@ is over-committed: reserved demand exceeds on-hand by %@.': 'No alcanza %1$@: las órdenes abiertas necesitan %2$@ más de lo que hay.',
  'The POS sent two different versions of order %@. Check it in the POS before acting on it.':
    'El punto de venta mandó dos versiones distintas de la orden %@. Revísala ahí antes de seguir.',
  '%@ on order %@ is not mapped to a station, so no ticket was created. Map it, then reprocess the order.':
    '%1$@ de la orden %2$@ no va a ninguna estación, así que no llegó a la cocina. Elige su estación y manda la orden otra vez.',
  '%@ changed after cooking started: now %@. Review before handoff.': '%1$@ cambió después de empezar a cocinar. Ahora: %2$@. Revísalo antes de entregar.',
  '%@ was canceled in the POS after cooking started. Keep it for this order, or stop it and say what happened to the food.':
    '%@ se canceló en el punto de venta después de empezar a cocinar. Déjalo en la orden, o detenlo e indica qué pasó con la comida.',
  'The POS lowered the quantity of %@ after cooking started. Keep the extra portion, or stop it and say what happened to the food.':
    'El punto de venta bajó la cantidad de %@ después de empezar a cocinar. Deja la porción de más, o detenla e indica qué pasó con la comida.',
  '%@ was started before its recipe was set up, so its stock use is incomplete. Count the ingredients to correct it.':
    '%@ se empezó antes de tener receta, así que su inventario queda incompleto. Cuenta los ingredientes para corregirlo.',
  'Order %@ changed in the POS after it was handed off. Acknowledge the change, or send a replacement.':
    'La orden %@ cambió en el punto de venta después de entregarse. Acepta el cambio, o manda una reposición.',
  'Order %@ changed in the POS after it was closed. Acknowledge the change, or send a replacement.':
    'La orden %@ cambió en el punto de venta después de cerrarse. Acepta el cambio, o manda una reposición.',
  'An order update from the POS could not be read: %@': 'No se pudo leer un cambio de orden del punto de venta: %@',
  'The check for missed tickets failed: %@': 'Falló la revisión de órdenes perdidas: %@',
  'The provider order could not be normalized: %@': 'La orden del punto de venta no tiene el formato esperado: %@',
  'The provider order could not be read: %@': 'No se pudo leer la orden del punto de venta: %@',
  'The POS connection was disconnected.': 'La conexión con el punto de venta se desconectó.',
  'The order belongs to a different POS location than this connection is mapped to.': 'La orden es de otro local del punto de venta, no del que está conectado.',
  'The inbox record for this job is missing.': 'Falta el registro recibido de este trabajo.',
  'No adapter for provider %@.': 'Relay no tiene conexión para %@.',
  'Unknown job type %@.': 'Tipo de trabajo desconocido: %@.',

  // The history of an order
  'Order received from the POS': 'Orden recibida del punto de venta',
  'Order updated from the POS': 'Orden cambiada en el punto de venta',
  'Replacement sent to the kitchen: %@': 'Reposición enviada a la cocina: %@',
  'Later items sent to the kitchen': 'Platos agregados enviados a la cocina',
  'Sent to the kitchen': 'Enviada a la cocina',
  '%@ started %@': '%1$@ empezó %2$@',
  '%@ marked %@ ready': '%1$@ marcó %2$@ como listo',
  'Used %@': 'Usado: %@',
  'Start undone: %@ back in stock': 'Inicio deshecho: %@ de vuelta al inventario',
  'Waste recorded: %@': 'Desperdicio registrado: %@',
  'Stock corrected: %@': 'Inventario corregido: %@',
  'Hand off undone': 'Entrega deshecha',
  'Ticket closed: it was cooked': 'Orden cerrada: sí se cocinó',
  'Ticket closed: it was not cooked': 'Orden cerrada: no se cocinó',
  'Replacement handed off': 'Reposición entregada',
  'Later items handed off': 'Platos agregados entregados',
  'Order handed off': 'Orden entregada',
};

// "Kept as made (thrown away): the reason · replaced by a later change in the POS": every combination.
const DECISIONS: Record<string, string> = {
  'Kept as made': 'Se dejó como estaba',
  'Item stopped': 'Plato detenido',
  'Remade with the change': 'Se rehízo con el cambio',
  'Change acknowledged': 'Cambio aceptado',
  'Replacement sent': 'Reposición enviada',
  Decided: 'Decidido',
};
const FOOD: Record<string, string> = {
  '': '',
  ' (thrown away)': ' (se tiró)',
  ' (comped to guest)': ' (cortesía al cliente)',
  ' (staff meal)': ' (comida del personal)',
  ' (served anyway)': ' (se sirvió igual)',
};
for (const [decision, decidido] of Object.entries(DECISIONS))
  for (const [food, comida] of Object.entries(FOOD)) {
    SENTENCES[`${decision}${food}: %@ · replaced by a later change in the POS`] = `${decidido}${comida}: %@ · reemplazado por un cambio posterior del punto de venta`;
    SENTENCES[`${decision}${food}: %@`] = `${decidido}${comida}: %@`;
  }
// What was not found. A name of its own for each, because Spanish needs the gender.
const MISSING: Record<string, string> = {
  Record: 'Ese registro no existe.',
  Code: 'Ese código no existe.',
  Command: 'Esa acción no existe.',
  Count: 'Ese conteo no existe.',
  Device: 'Ese dispositivo no existe.',
  Exception: 'Ese aviso no existe.',
  'Fulfillment run': 'Esa orden de cocina no existe.',
  Ingredient: 'Ese ingrediente no existe.',
  Invitation: 'Esa invitación no existe.',
  Job: 'Ese trabajo no existe.',
  Location: 'Ese local no existe.',
  'Menu item': 'Ese plato no existe.',
  'Order change': 'Ese cambio no existe.',
  'Order line': 'Ese plato no está en la orden.',
  Order: 'Esa orden no existe.',
  'POS connection': 'Esa conexión no existe.',
  'Pairing code': 'Ese código de vinculación no existe.',
  Portion: 'Esa porción no existe.',
  'Quarantined order': 'Esa orden no está detenida.',
  Recipe: 'Esa receta no existe.',
  'Recovery case': 'Esa recuperación no existe.',
  Restaurant: 'Ese restaurante no existe.',
  'Sign-in': 'Esa sesión no existe.',
  Station: 'Esa estación no existe.',
  'Stock movement': 'Ese movimiento de inventario no existe.',
  Task: 'Ese trabajo no existe.',
  'Team member': 'Esa persona no está en el equipo.',
};
for (const [what, spanish] of Object.entries(MISSING)) SENTENCES[`${what} was not found.`] = spanish;

export { OWN_PARTS, SENTENCES };

/**
 * Where a filled-in part is one of the server's own words or sentences, by its position. Every other part is a name,
 * a note or a reason, and stays as somebody typed it, also when it happens to be "kitchen" or "ready".
 */
const OWN_PARTS: Record<string, number[]> = {
  'A %@ cannot hold: %@.': [1],
  'This task is already %@.': [1],
  'This count is already %@.': [1],
  '"%@" measures %@ but this ingredient is tracked by %@. Add an approved ingredient-specific conversion first.': [2, 3],
  '%@ changed after cooking started: now %@. Review before handoff.': [2],
  '%@ connected': [1],
  'An order update from the POS could not be read: %@': [1],
  'The check for missed tickets failed: %@': [1],
};

/** A restaurant's name may hold the same signs as the sentence, so the first part takes as much as it can. */
const NAME_FIRST = new Set(['%@ · %@ time · day starts at %@']);

/** Sentences with something filled in, those with the most fixed words first, so the closest one wins. */
const templates = Object.entries(SENTENCES)
  .filter(([key]) => key.includes('%@'))
  .sort(([a], [b]) => b.replaceAll('%@', '').length - a.replaceAll('%@', '').length)
  .map(([key, spanish]) => ({
    pattern: new RegExp(
      `^${key
        .split('%@')
        .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        .reduce((all, part, i) => `${all}${i === 1 && NAME_FIRST.has(key) ? '(.*)' : '(.*?)'}${part}`)}$`,
      's',
    ),
    spanish,
    own: OWN_PARTS[key] ?? [],
  }));

/** The sentence in Spanish, or as it is when it is not one of the server's own. */
export function inSpanish(sentence: string): string {
  const whole = SENTENCES[sentence];
  if (whole !== undefined) return whole;
  for (const { pattern, spanish, own } of templates) {
    const found = pattern.exec(sentence);
    if (!found) continue;
    const parts = found.slice(1).map((part, i) => (own.includes(i + 1) ? (WORDS[part] ?? SENTENCES[part] ?? part) : part));
    let next = 0;
    return spanish.replace(/%(?:(\d+)\$)?@/g, (_, position?: string) => parts[position ? Number(position) - 1 : next++] ?? '');
  }
  return sentence;
}

/** The fields of an answer that hold the server's own sentences. Names, reasons and notes are never touched. */
const FIELDS = new Set(['title', 'detail', 'summary', 'text', 'lastError', 'limitations']);

const sentences = (value: unknown): unknown =>
  typeof value === 'string' ? inSpanish(value) : Array.isArray(value) && value.every((item) => typeof item === 'string') ? value.map(inSpanish) : answerInSpanish(value);

/** A copy of an answer with the server's own sentences in Spanish. */
export function answerInSpanish<T>(answer: T): T {
  if (Array.isArray(answer)) return answer.map(answerInSpanish) as T;
  if (answer === null || typeof answer !== 'object' || Object.getPrototypeOf(answer) !== Object.prototype) return answer;
  // The summary of an order is the list of its items: names, and not a sentence.
  const isOrder = 'kitchenState' in answer;
  return Object.fromEntries(
    Object.entries(answer).map(([field, value]) => [field, isOrder && field === 'summary' ? value : FIELDS.has(field) ? sentences(value) : answerInSpanish(value)]),
  ) as T;
}
