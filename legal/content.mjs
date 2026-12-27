// The privacy policy, the terms and the support page of Relay, in English and Spanish. This is the
// only place they are written: `node legal/build.mjs write` makes what the iPhone and iPad app
// carries, and the web build makes the public pages from the same words.
//
// {{…}} is a decision that is still open. It is shown as such, and while there is one, or while
// `approved` is null, no release build shows any of this. docs/apple/legal-decisions.md lists them.

/** The day José approved the texts, as YYYY-MM-DD. */
export const approved = null;

/** The day these words were last changed. */
export const written = '2026-12-26';

const EMAIL = 'support@thevelani.com';
const ADDRESS = '1654 Calle Tulipan, Suite 100, San Juan, PR 00927';

const list = (...items) => ({ list: items });
const steps = (...items) => ({ steps: items });

export const pages = {
  privacy: {
    en: {
      title: 'Privacy policy',
      intro: 'Relay helps restaurant kitchens follow their orders and their stock. This page says what we keep about you, why, and what you can decide.',
      sections: [
        ['short', 'In short', [
          list(
            'We use your information to make Relay work for your restaurant.',
            'We don’t sell it, we don’t show ads, and we don’t follow you on other apps or websites.',
            'You can delete your account in the app whenever you want.',
          ),
        ]],
        ['who', 'Who we are', [
          `Relay is made by **VELANI LLC**, ${ADDRESS}. In this policy, “we” means VELANI LLC. For anything about privacy, write to ${EMAIL}.`,
        ]],
        ['what', 'What we keep, and why', [
          list(
            '**Your account.** Your name, your email address and your role in each restaurant, so that you can sign in and your team knows who you are.',
            '**How you sign in.** Your password, PIN and codes. We store them scrambled, in a form that can’t be turned back into the original.',
            '**Your devices.** The kitchen devices your restaurant paired, where you are signed in, and since when, so that you can end a sign-in you don’t recognize.',
            '**Work in Relay.** Who started, finished, corrected or changed something, and when. Also what your team types: recipes, ingredients, counts, deliveries, notes and reasons.',
            '**Orders.** Dishes, quantities, table and notes, as they arrive from the point of sale. A note can say something about a guest, such as an allergy. We use it only to show it to the restaurant.',
            '**Technical records.** Network address, time and result of each request, to keep Relay safe and to find faults.',
          ),
          'Relay doesn’t ask for your location, camera, microphone, photos or contacts. If you lock Relay with Face ID or Touch ID, your device does the check. We never receive your face or your fingerprint.',
          'In a web browser, Relay keeps your sign-in and a few screen settings on that device. It uses no advertising cookies.',
        ]],
        ['source', 'Where it comes from', [
          'From you, from the owner or manager who invites you, from the devices you use Relay on, and from the point of sale your restaurant connects.',
        ]],
        ['share', 'Who can see it', [
          list(
            '**Your restaurant.** People see what their role allows. Owners and managers can see the team and who did what.',
            '**Companies that work for us.** {{Hosting company and region}} stores the information and {{email company}} delivers codes and notices. They may use it only for that, and have to protect it at least as well as this policy says.',
            '**Our own staff.** {{Who at VELANI may reach stored information, and when}}.',
            '**Authorities,** when the law requires it.',
          ),
          'Nobody else can collect information about you through Relay. When you get the app from Apple, Apple’s own privacy policy covers that part.',
          'If you use Relay at work, your restaurant decides who is on the team and what is entered. You can also ask your restaurant about your information.',
        ]],
        ['time', 'How long we keep it', [
          list(
            '**Your account:** until you delete it.',
            '**A restaurant’s orders, stock history and record of changes:** {{proposed: 3 years, then erased. Not built yet}}.',
            '**A restaurant that was closed in Relay:** {{proposed: erased 90 days after closing. Not built yet}}.',
            '**Technical and security records:** {{proposed: 90 days. Not built yet}}.',
            '**Backups:** {{proposed: at most 30 days. Not built yet}}.',
          ),
        ]],
        ['delete', 'Delete your account', [
          'In Relay, open **Setup**, then **My account**, then **Delete account**. It happens right away, and it can’t be undone. We remove your name, email address, password, PIN, codes and sign-ins from your account. If you own a restaurant, you first hand it over to a manager or close it.',
          'The restaurant’s orders and stock history stay, because they belong to the restaurant. They show “Deleted account” in place of your name, and so does its record of changes. A name that somebody typed into a note stays there.',
          `If you can’t sign in, write to ${EMAIL} from the email address of your account.`,
        ]],
        ['rights', 'Your choices', [
          `You can ask us for a copy of your information, ask us to correct it, or ask us to delete it. Write to ${EMAIL}. We answer within two business days, and finish the request within {{30 days, to confirm}}. We may ask you to show that the account is yours.`,
          'If you think we didn’t treat your information properly, please tell us first. You can also go to the Puerto Rico Department of Consumer Affairs (DACO).',
        ]],
        ['dnt', '“Do Not Track”', [
          'Some browsers can send a “Do Not Track” signal. Relay works the same with and without it, because we don’t follow anybody across websites, and we let nobody else do it.',
        ]],
        ['safety', 'How we protect it', [
          'Information travels encrypted between your device and our server {{true once the server is hosted; Codex confirms}}. On iPhone and iPad, your sign-in is kept in the device’s protected storage. Each restaurant’s information is kept apart from every other restaurant’s.',
          'No system is perfectly safe. If something happens that puts your personal information at risk, we tell you and the authorities, as the law requires.',
        ]],
        ['children', 'Children', ['Relay is a work tool for restaurants. It isn’t meant for children under {{13, to confirm}}, and we don’t knowingly keep information about them.']],
        ['changes', 'When this policy changes', [
          'The date at the top always tells you which version you are reading. If we change something that matters to you, we write to the email address of your account at least {{30 days, to confirm}} before it takes effect.',
        ]],
      ],
    },
    es: {
      title: 'Política de privacidad',
      intro: 'Relay ayuda a las cocinas de los restaurantes a llevar sus órdenes y su inventario. Aquí te decimos qué guardamos sobre ti, para qué, y qué puedes decidir.',
      sections: [
        ['short', 'En breve', [
          list(
            'Usamos tu información para que Relay funcione en tu restaurante.',
            'No la vendemos, no mostramos anuncios y no te seguimos en otras apps ni páginas web.',
            'Puedes eliminar tu cuenta en la app cuando quieras.',
          ),
        ]],
        ['who', 'Quiénes somos', [
          `Relay es un producto de **VELANI LLC**, ${ADDRESS}. En esta política, “nosotros” es VELANI LLC. Para cualquier asunto de privacidad, escribe a ${EMAIL}.`,
        ]],
        ['what', 'Qué guardamos y para qué', [
          list(
            '**Tu cuenta.** Tu nombre, tu correo y tu función en cada restaurante, para que puedas entrar y tu equipo sepa quién eres.',
            '**Cómo entras.** Tu contraseña, tu PIN y tus códigos. Los guardamos transformados, de manera que no se puede recuperar el original.',
            '**Tus dispositivos.** Los dispositivos de cocina que vinculó tu restaurante, dónde tienes la sesión abierta y desde cuándo, para que puedas cerrar una que no reconozcas.',
            '**El trabajo en Relay.** Quién empezó, terminó, corrigió o cambió algo, y cuándo. También lo que escribe tu equipo: recetas, ingredientes, conteos, entregas, notas y motivos.',
            '**Las órdenes.** Platos, cantidades, mesa y notas, como llegan del punto de venta. Una nota puede decir algo de un cliente, por ejemplo una alergia. Solo la usamos para mostrarla al restaurante.',
            '**Registros técnicos.** Dirección de red, hora y resultado de cada solicitud, para mantener Relay seguro y encontrar fallas.',
          ),
          'Relay no te pide la ubicación, la cámara, el micrófono, las fotos ni los contactos. Si bloqueas Relay con Face ID o Touch ID, la comprobación la hace tu dispositivo. Nunca recibimos tu cara ni tu huella.',
          'En un navegador web, Relay guarda tu sesión y algunos ajustes de pantalla en ese dispositivo. No usa cookies de publicidad.',
        ]],
        ['source', 'De dónde viene', [
          'De ti, del dueño o gerente que te invita, de los dispositivos en que usas Relay y del punto de venta que conecta tu restaurante.',
        ]],
        ['share', 'Quién puede verla', [
          list(
            '**Tu restaurante.** Cada persona ve lo que permite su función. Los dueños y gerentes pueden ver al equipo y quién hizo qué.',
            '**Empresas que trabajan para nosotros.** {{Empresa de alojamiento y región}} guarda la información y {{empresa de correo}} entrega los códigos y avisos. Solo pueden usarla para eso, y tienen que protegerla al menos tan bien como dice esta política.',
            '**Nuestro personal.** {{Quién en VELANI puede ver la información guardada, y cuándo}}.',
            '**Las autoridades,** cuando la ley lo exige.',
          ),
          'Nadie más puede recopilar información sobre ti por medio de Relay. Cuando obtienes la app de Apple, esa parte la cubre la política de privacidad de Apple.',
          'Si usas Relay en tu trabajo, tu restaurante decide quién está en el equipo y qué se escribe. También puedes preguntarle a tu restaurante por tu información.',
        ]],
        ['time', 'Cuánto tiempo la guardamos', [
          list(
            '**Tu cuenta:** hasta que la elimines.',
            '**Las órdenes, el historial de inventario y el registro de cambios de un restaurante:** {{propuesta: 3 años y luego se borran. Todavía no está hecho}}.',
            '**Un restaurante que se cerró en Relay:** {{propuesta: se borra 90 días después del cierre. Todavía no está hecho}}.',
            '**Registros técnicos y de seguridad:** {{propuesta: 90 días. Todavía no está hecho}}.',
            '**Copias de seguridad:** {{propuesta: 30 días como máximo. Todavía no está hecho}}.',
          ),
        ]],
        ['delete', 'Eliminar tu cuenta', [
          'En Relay, abre **Ajustes**, luego **Mi cuenta** y luego **Eliminar cuenta**. Se hace al momento y no se puede deshacer. Borramos de tu cuenta tu nombre, correo, contraseña, PIN, códigos y sesiones. Si eres dueño de un restaurante, primero lo entregas a un gerente o lo cierras.',
          'Las órdenes y el historial de inventario se quedan, porque son del restaurante. Muestran “Cuenta eliminada” en lugar de tu nombre, y su registro de cambios también. Un nombre que alguien escribió en una nota se queda ahí.',
          `Si no puedes entrar, escribe a ${EMAIL} desde el correo de tu cuenta.`,
        ]],
        ['rights', 'Lo que puedes pedir', [
          `Puedes pedirnos una copia de tu información, que la corrijamos o que la borremos. Escribe a ${EMAIL}. Respondemos en dos días laborables y completamos la solicitud en {{30 días, por confirmar}}. Es posible que te pidamos demostrar que la cuenta es tuya.`,
          'Si crees que no tratamos bien tu información, dínoslo primero, por favor. También puedes acudir al Departamento de Asuntos del Consumidor de Puerto Rico (DACO).',
        ]],
        ['dnt', '“No rastrear” (Do Not Track)', [
          'Algunos navegadores pueden enviar una señal de “No rastrear”. Relay funciona igual con ella o sin ella, porque no seguimos a nadie por otras páginas ni permitimos que otros lo hagan.',
        ]],
        ['safety', 'Cómo la protegemos', [
          'La información viaja cifrada entre tu dispositivo y nuestro servidor {{cierto cuando el servidor esté alojado; Codex lo confirma}}. En iPhone y iPad, tu sesión queda en el almacenamiento protegido del dispositivo. La información de cada restaurante está separada de la de los demás.',
          'Ningún sistema es completamente seguro. Si pasa algo que ponga en riesgo tu información personal, te avisamos a ti y a las autoridades, como exige la ley.',
        ]],
        ['children', 'Menores', ['Relay es una herramienta de trabajo para restaurantes. No es para menores de {{13 años, por confirmar}}, y no guardamos a sabiendas información sobre ellos.']],
        ['changes', 'Cuando cambie esta política', [
          'La fecha de arriba siempre te dice qué versión estás leyendo. Si cambiamos algo que te importa, escribimos al correo de tu cuenta al menos {{30 días, por confirmar}} antes de que empiece a valer.',
        ]],
      ],
    },
  },

  terms: {
    en: {
      title: 'Terms and conditions',
      intro: 'These are the rules for using Relay. We wrote them to be read. If something isn’t clear, ask us before you accept them.',
      sections: [
        ['agreement', 'The agreement', [
          `This is an agreement between you and **VELANI LLC**, ${ADDRESS} (“we”). You accept it when you create an account or use Relay. If you accept it for a restaurant, you confirm that you are allowed to do that. Our **privacy policy** explains what happens to your information.`,
        ]],
        ['service', 'What Relay does', [
          'Relay shows a restaurant’s orders in its kitchen, and keeps count of ingredients using the recipes the restaurant enters. It is a tool for the people who cook and manage. It doesn’t replace their judgment.',
        ]],
        ['account', 'Your account', [
          list(
            'Give your real name and an email address that you can open.',
            'Keep your password, PIN and codes to yourself. Don’t work under another person’s PIN.',
            `If you think someone else is using your account, sign out of your other devices, change your password and write to ${EMAIL}.`,
          ),
        ]],
        ['owner', 'If you run the restaurant', [
          'You decide who joins the team and what each person may do. Remove people who leave. Make sure that recipes, units and stations are right, that you may enter the information you enter, and that your team knows how Relay is used.',
        ]],
        ['food', 'Allergies and food safety', [
          '**Never rely on Relay alone for an allergy.** Relay shows the notes that arrive with an order. A note can be missing, late or wrong. Always check with the guest and with your kitchen’s own procedure. The restaurant is responsible for the food it serves and for following health rules.',
        ]],
        ['stock', 'Stock numbers', [
          'Stock in Relay is worked out from orders, recipes, deliveries and counts. It is an estimate, and only as good as what was entered. Count regularly, and check before you buy or promise something that depends on it.',
        ]],
        ['others', 'Point of sale and other services', [
          'Relay can receive orders from a point of sale that your restaurant connects. That service has its own terms, and you have to follow them, as well as those of your internet or phone company. We don’t control those services, and can’t promise that they always work.',
        ]],
        ['breaks', 'When something stops working', [
          'Relay needs the internet. It tells you when what you see may be out of date. Have another way to work ready, such as printed tickets, for the time when a device, the internet, a point of sale or Relay stops working.',
        ]],
        ['use', 'What isn’t allowed', [
          list(
            'Using Relay for something illegal, or to harm or watch people beyond what their work needs.',
            'Getting into accounts, restaurants or systems that aren’t yours, or testing their protection without our written permission.',
            'Disturbing the service, copying it to sell it, or taking it apart, except where the law says you may.',
          ),
        ]],
        ['yours', 'What is yours, and what is ours', [
          'Your restaurant’s information belongs to your restaurant. You allow us to store and use it only to run, protect and support Relay for you.',
          'Relay itself, its name and its design belong to us or to those who let us use them. You receive a personal permission to use it while these terms apply. You can’t sell it or pass it on.',
        ]],
        ['price', 'Price', ['{{Not decided: free or paid, how it is billed, and refunds. If Relay is going to cost money, this section is written before anyone is charged}}.']],
        ['end', 'Ending', [
          'You can stop whenever you want by deleting your account under **Setup**, then **My account**. Closing a restaurant ends access for its whole team, and can’t be undone.',
          'We may pause or end an account that breaks these terms or puts others at risk. Where we can, we tell you first and give you the chance to fix it. If we ever stop offering Relay, we tell you at least {{60 days, to confirm}} before.',
        ]],
        ['liability', 'What we promise, and what we can’t', [
          'We work with care to keep Relay correct and available, but we can’t promise that it is always free of errors or interruptions. As far as the law allows, Relay is provided as it is.',
          'As far as the law allows, we aren’t responsible for indirect losses, such as lost sales or spoiled food. {{A lawyer decides on a limit for the total amount and the exact wording}}. Nothing here takes away rights that the law doesn’t let you give up.',
        ]],
        ['apple', 'If you got Relay from Apple', [
          'This agreement is between you and us, not with Apple. Apple isn’t responsible for Relay or what is in it.',
          list(
            'You may use the app on Apple devices that you own or control, as the Apple Media Services Terms and Conditions allow.',
            'We, not Apple, look after support and maintenance. Apple has no duty to do so.',
            'If the app doesn’t meet a warranty that applies, you can tell Apple, and Apple refunds the price you paid for it, if any. As far as the law allows, Apple has no other warranty duty. Everything else is up to us.',
            'We, not Apple, answer claims about the app: that it caused harm, that it doesn’t follow a law, or claims under consumer or privacy laws. The same is true if someone says that the app violates their intellectual property.',
            'You confirm that you aren’t in a country under a United States embargo or named by the United States as supporting terrorism, and that you aren’t on a United States list of prohibited or restricted parties.',
            'Apple and its subsidiaries are third-party beneficiaries of this agreement. Once you accept it, Apple may enforce it against you.',
          ),
        ]],
        ['law', 'Law and disputes', [
          'Write to us first. Most things can be solved that way. {{Proposed: the laws of Puerto Rico apply, and its courts decide. A lawyer confirms}}. Consumer rights that the law gives you stay as they are.',
        ]],
        ['changes', 'When these terms change', [
          'The date at the top tells you which version you are reading. If a change matters to you, we write to the email address of your account at least {{30 days, to confirm}} before it takes effect. If you don’t agree, you can delete your account before that day.',
        ]],
        ['contact', 'Contact', [`VELANI LLC, ${ADDRESS}. Email: ${EMAIL}. Phone: {{number to publish}}.`]],
      ],
    },
    es: {
      title: 'Términos y condiciones',
      intro: 'Estas son las reglas para usar Relay. Las escribimos para que se lean. Si algo no está claro, pregúntanos antes de aceptarlas.',
      sections: [
        ['agreement', 'El acuerdo', [
          `Este es un acuerdo entre tú y **VELANI LLC**, ${ADDRESS} (“nosotros”). Lo aceptas cuando creas una cuenta o usas Relay. Si lo aceptas en nombre de un restaurante, confirmas que puedes hacerlo. Nuestra **política de privacidad** explica qué pasa con tu información.`,
        ]],
        ['service', 'Qué hace Relay', [
          'Relay muestra las órdenes de un restaurante en su cocina y lleva la cuenta de los ingredientes con las recetas que escribe el restaurante. Es una herramienta para quienes cocinan y administran. No sustituye su criterio.',
        ]],
        ['account', 'Tu cuenta', [
          list(
            'Usa tu nombre verdadero y un correo que puedas abrir.',
            'No compartas tu contraseña, tu PIN ni tus códigos. No trabajes con el PIN de otra persona.',
            `Si crees que alguien más usa tu cuenta, cierra la sesión en tus otros dispositivos, cambia la contraseña y escribe a ${EMAIL}.`,
          ),
        ]],
        ['owner', 'Si diriges el restaurante', [
          'Tú decides quién entra al equipo y qué puede hacer cada persona. Quita a quienes se van. Asegúrate de que las recetas, las unidades y las estaciones estén bien, de que puedes escribir la información que escribes y de que tu equipo sabe cómo se usa Relay.',
        ]],
        ['food', 'Alergias y seguridad de los alimentos', [
          '**Nunca dependas solo de Relay para una alergia.** Relay muestra las notas que llegan con una orden. Una nota puede faltar, llegar tarde o estar mal. Confirma siempre con el cliente y con el procedimiento de tu cocina. El restaurante es responsable de la comida que sirve y de cumplir las reglas de salud.',
        ]],
        ['stock', 'Los números del inventario', [
          'El inventario en Relay se calcula con las órdenes, las recetas, las entregas y los conteos. Es un estimado, y solo es tan bueno como lo que se escribió. Cuenta con regularidad, y revisa antes de comprar o prometer algo que dependa de él.',
        ]],
        ['others', 'Punto de venta y otros servicios', [
          'Relay puede recibir órdenes de un punto de venta que conecte tu restaurante. Ese servicio tiene sus propios términos, y tienes que cumplirlos, igual que los de tu compañía de internet o teléfono. No controlamos esos servicios y no podemos prometer que siempre funcionen.',
        ]],
        ['breaks', 'Cuando algo deja de funcionar', [
          'Relay necesita internet. Te avisa cuando lo que ves puede no estar al día. Ten lista otra manera de trabajar, como tickets impresos, para cuando falle un dispositivo, el internet, el punto de venta o Relay.',
        ]],
        ['use', 'Lo que no se permite', [
          list(
            'Usar Relay para algo ilegal, o para hacer daño o vigilar a las personas más allá de lo que pide su trabajo.',
            'Entrar en cuentas, restaurantes o sistemas que no son tuyos, o probar su protección sin nuestro permiso por escrito.',
            'Interrumpir el servicio, copiarlo para venderlo o desarmarlo, salvo donde la ley lo permita.',
          ),
        ]],
        ['yours', 'Qué es tuyo y qué es nuestro', [
          'La información de tu restaurante es de tu restaurante. Nos permites guardarla y usarla solo para operar, proteger y dar soporte a Relay para ti.',
          'Relay, su nombre y su diseño son nuestros o de quienes nos permiten usarlos. Recibes un permiso personal para usarlo mientras valgan estos términos. No puedes venderlo ni pasarlo a otra persona.',
        ]],
        ['price', 'Precio', ['{{Sin decidir: gratis o de pago, cómo se cobra y los reembolsos. Si Relay va a costar dinero, esta parte se escribe antes de cobrarle a nadie}}.']],
        ['end', 'Terminar', [
          'Puedes dejar de usar Relay cuando quieras: elimina tu cuenta en **Ajustes**, luego **Mi cuenta**. Cerrar un restaurante termina el acceso de todo su equipo y no se puede deshacer.',
          'Podemos pausar o terminar una cuenta que incumpla estos términos o ponga en riesgo a otros. Cuando podamos, te avisamos antes y te damos la oportunidad de corregirlo. Si algún día dejamos de ofrecer Relay, te avisamos al menos {{60 días, por confirmar}} antes.',
        ]],
        ['liability', 'Qué prometemos y qué no podemos prometer', [
          'Trabajamos con cuidado para que Relay sea correcto y esté disponible, pero no podemos prometer que nunca tenga errores o interrupciones. Hasta donde la ley lo permite, Relay se ofrece tal como es.',
          'Hasta donde la ley lo permite, no respondemos por pérdidas indirectas, como ventas perdidas o comida dañada. {{Un abogado decide el límite de la cantidad total y el texto exacto}}. Nada de esto te quita derechos a los que la ley no te deja renunciar.',
        ]],
        ['apple', 'Si obtuviste Relay de Apple', [
          'Este acuerdo es entre tú y nosotros, no con Apple. Apple no es responsable de Relay ni de su contenido.',
          list(
            'Puedes usar la app en dispositivos Apple que sean tuyos o que controles, como lo permiten los Términos y Condiciones de los Servicios Multimedia de Apple.',
            'El soporte y el mantenimiento nos tocan a nosotros, no a Apple. Apple no tiene obligación de darlos.',
            'Si la app no cumple una garantía que corresponda, puedes avisar a Apple, y Apple te devuelve el precio que pagaste por ella, si lo hubo. Hasta donde la ley lo permite, Apple no tiene otra obligación de garantía. Lo demás nos toca a nosotros.',
            'Nosotros, no Apple, respondemos a los reclamos sobre la app: que causó un daño, que no cumple una ley, o reclamos por leyes del consumidor o de privacidad. Lo mismo vale si alguien dice que la app viola su propiedad intelectual.',
            'Confirmas que no estás en un país bajo embargo de Estados Unidos o señalado por Estados Unidos como país que apoya el terrorismo, y que no estás en una lista de Estados Unidos de personas prohibidas o restringidas.',
            'Apple y sus subsidiarias son terceros beneficiarios de este acuerdo. Cuando lo aceptas, Apple puede hacerlo cumplir frente a ti.',
          ),
        ]],
        ['law', 'Ley y desacuerdos', [
          'Escríbenos primero. Casi todo se puede resolver así. {{Propuesta: aplican las leyes de Puerto Rico y deciden sus tribunales. Un abogado lo confirma}}. Los derechos que la ley te da como consumidor se quedan como están.',
        ]],
        ['changes', 'Cuando cambien estos términos', [
          'La fecha de arriba te dice qué versión estás leyendo. Si un cambio te importa, escribimos al correo de tu cuenta al menos {{30 días, por confirmar}} antes de que empiece a valer. Si no estás de acuerdo, puedes eliminar tu cuenta antes de ese día.',
        ]],
        ['contact', 'Contacto', [`VELANI LLC, ${ADDRESS}. Correo: ${EMAIL}. Teléfono: {{número por publicar}}.`]],
      ],
    },
  },

  support: {
    en: {
      title: 'Support',
      intro: 'Something isn’t working, or you have a question? A person reads every message.',
      sections: [
        ['write', 'Write to us', [
          `Email ${EMAIL}. We aim to answer within two business days, Monday to Friday, except public holidays observed in Puerto Rico.`,
          'Tell us which screen you were on, which device you use, and what happened. **Never send a password, a PIN, a code or a guest’s details.**',
        ]],
        ['signin', 'I can’t sign in', [
          list(
            '**Owners:** choose **Forgot password?**. Use the recovery code you saved. If you confirmed your email in Relay, you can get a code by email instead.',
            '**Managers:** choose **Forgot password?** and get a code by email, if you confirmed your email in Relay. Or ask the owner for a password code: it is made under **Setup**, then **Team**, and works once, for one hour.',
            '**Kitchen staff:** you unlock the kitchen device with a PIN. If you forgot it, ask your manager for a new one.',
          ),
        ]],
        ['code', 'The code by email doesn’t arrive', [
          'Look in the spam folder first. A code works for 10 minutes, and then you can send a new one. Codes only go to an email address that was confirmed in Relay, under **Setup**, then **My account**.',
        ]],
        ['pair', 'Connect a kitchen screen', [
          steps(
            'On your own device, open **Setup**, then **Devices**, then **Pair a device**. You get a code.',
            'On the kitchen device, open Relay, choose **Pair this device with a kitchen** and enter the code.',
            'From then on, each person unlocks it with their own PIN.',
          ),
        ]],
        ['old', 'Tickets don’t appear, or look old', [
          'Check the Wi-Fi of that device. Relay connects again by itself, and tells you while what you see may be out of date. Until then, work from the printed ticket or the point of sale.',
        ]],
        ['mistake', 'A dish was dropped or made wrong', [
          'Open the ticket and choose **Report a mistake**. The kitchen gets that dish to make one more time, and only one more time. Stock goes down for the new one too, because it uses ingredients again.',
        ]],
        ['delete', 'Delete my account', [
          'Open **Setup**, then **My account**, then **Delete account**. It happens right away and can’t be undone. If you own a restaurant, you first hand it over to a manager or close it.',
        ]],
        ['who', 'Who is behind Relay', [`VELANI LLC, ${ADDRESS}.`]],
      ],
    },
    es: {
      title: 'Soporte',
      intro: '¿Algo no funciona o tienes una pregunta? Una persona lee cada mensaje.',
      sections: [
        ['write', 'Escríbenos', [
          `Correo: ${EMAIL}. Nuestra meta es responder en dos días laborables, de lunes a viernes, excepto los días feriados que se observan en Puerto Rico.`,
          'Dinos en qué pantalla estabas, qué dispositivo usas y qué pasó. **Nunca envíes una contraseña, un PIN, un código ni datos de un cliente.**',
        ]],
        ['signin', 'No puedo entrar', [
          list(
            '**Dueños:** elige **¿Olvidaste tu contraseña?**. Usa el código de recuperación que guardaste. Si confirmaste tu correo en Relay, también puedes recibir un código por correo.',
            '**Gerentes:** elige **¿Olvidaste tu contraseña?** y recibe un código por correo, si confirmaste tu correo en Relay. O pídele al dueño un código para la contraseña: se crea en **Ajustes**, luego **Equipo**, y sirve una vez, durante una hora.',
            '**Personal de cocina:** desbloqueas el dispositivo de cocina con un PIN. Si lo olvidaste, pídele uno nuevo a tu gerente.',
          ),
        ]],
        ['code', 'El código por correo no llega', [
          'Mira primero en el correo no deseado. Un código sirve durante 10 minutos, y después puedes enviar uno nuevo. Los códigos solo llegan a un correo que se confirmó en Relay, en **Ajustes**, luego **Mi cuenta**.',
        ]],
        ['pair', 'Conectar una pantalla de cocina', [
          steps(
            'En tu dispositivo, abre **Ajustes**, luego **Dispositivos** y luego **Vincular un dispositivo**. Recibes un código.',
            'En el dispositivo de cocina, abre Relay, elige **Vincular este dispositivo con una cocina** y escribe el código.',
            'Desde ese momento, cada persona lo desbloquea con su propio PIN.',
          ),
        ]],
        ['old', 'Las órdenes no aparecen o se ven viejas', [
          'Revisa el Wi-Fi de ese dispositivo. Relay se conecta de nuevo solo, y te avisa mientras lo que ves puede no estar al día. Hasta entonces, trabaja con el ticket impreso o el punto de venta.',
        ]],
        ['mistake', 'Un plato se cayó o salió mal', [
          'Abre la orden y elige **Avisar de un error**. La cocina recibe ese plato para hacerlo una vez más, y solo una vez más. El inventario también baja por el nuevo, porque vuelve a usar ingredientes.',
        ]],
        ['delete', 'Eliminar mi cuenta', [
          'Abre **Ajustes**, luego **Mi cuenta** y luego **Eliminar cuenta**. Se hace al momento y no se puede deshacer. Si eres dueño de un restaurante, primero lo entregas a un gerente o lo cierras.',
        ]],
        ['who', 'Quién está detrás de Relay', [`VELANI LLC, ${ADDRESS}.`]],
      ],
    },
  },
};

// Approved only for the invitation-only 27–30 December 2026 iOS trial.
// Production above remains a draft. Release never bundles this version.
export const iosTrial = {
  approved: '2026-12-27',
  written: '2026-12-27',
  pages: {
    "privacy": {
      "en": {
        "title": "Privacy policy",
        "intro": "This private test uses fictional restaurant data. Use only the test account and sample orders. Do not enter customer details, real staff records or payment information.",
        "sections": [
          [
            "use",
            "What Relay uses",
            [
              "Relay stores account and device identifiers, sign-ins, roles, sample orders, inventory changes and a history of actions to run the kitchen, recover from errors and limit access. Network requests can include your IP address, device information and timestamps. If you enable Face ID, your device checks your identity. Relay does not receive your face scan."
            ]
          ],
          [
            "access",
            "Who has access",
            [
              "Authorized VELANI staff handle the trial and support. Render hosts the test service and Neon hosts the databases in the United States. Vercel serves these information pages. Apple handles TestFlight distribution and may share test feedback and crash information with the developer. These providers may process technical information needed to operate their services. Relay does not sell information, display ads or track you across other apps or sites. We do not change this behavior for Do Not Track signals."
            ]
          ],
          [
            "end",
            "When the test ends",
            [
              "The test databases are scheduled to expire on December 30, 2026 at 11:25 a.m. Puerto Rico time. Access may end sooner. Recovery history, service logs, support correspondence and Apple test records can remain after the test under the applicable retention policies. Do not rely on Relay to preserve your work."
            ]
          ],
          [
            "choices",
            "Your choices",
            [
              `You may stop testing, remove the app or use My account to request account deletion. Some actions may remain in the history without your name. For questions or to request access, correction or deletion, contact VELANI LLC, ${ADDRESS}, at ${EMAIL}. We will post changes here before they take effect.`
            ]
          ]
        ]
      },
      "es": {
        "title": "Política de privacidad",
        "intro": "Esta prueba privada usa datos ficticios de un restaurante. Usa solo la cuenta de prueba y las órdenes de ejemplo. No ingreses datos de clientes, expedientes de empleados reales ni información de pago.",
        "sections": [
          [
            "use",
            "Qué usa Relay",
            [
              "Relay guarda identificadores de cuentas y dispositivos, inicios de sesión, roles, órdenes de ejemplo, cambios al inventario y un historial de acciones para operar la cocina, recuperarse de errores y limitar el acceso. Las solicitudes de red pueden incluir tu dirección IP, información del dispositivo y la fecha y hora. Si activas Face ID, tu dispositivo verifica tu identidad. Relay no recibe tu imagen facial."
            ]
          ],
          [
            "access",
            "Quién tiene acceso",
            [
              "El personal autorizado de VELANI atiende la prueba y las solicitudes de ayuda. Render aloja el servicio de prueba y Neon aloja las bases de datos en Estados Unidos. Vercel publica estas páginas informativas. Apple gestiona la distribución por TestFlight y puede compartir comentarios e información sobre fallas con el desarrollador. Estos proveedores pueden procesar la información técnica necesaria para ofrecer sus servicios. Relay no vende información, no muestra anuncios ni te rastrea en otras aplicaciones o sitios. Las señales de no rastrear no cambian estas prácticas."
            ]
          ],
          [
            "end",
            "Cuándo termina la prueba",
            [
              "Las bases de datos de prueba están programadas para vencer el 30 de diciembre de 2026 a las 11:25 a. m., hora de Puerto Rico. El acceso puede terminar antes. El historial de recuperación, los registros técnicos, los mensajes de soporte y los registros de prueba de Apple pueden conservarse por más tiempo según las políticas de retención aplicables. No dependas de Relay para guardar tu trabajo."
            ]
          ],
          [
            "choices",
            "Tus opciones",
            [
              `Puedes dejar de participar, borrar la aplicación o solicitar la eliminación de tu cuenta en Mi cuenta. Algunas acciones pueden quedar en el historial sin tu nombre. Para preguntas o para solicitar acceso, corrección o eliminación, comunícate con VELANI LLC, ${ADDRESS}, en ${EMAIL}. Publicaremos los cambios aquí antes de que entren en vigor.`
            ]
          ]
        ]
      }
    },
    "terms": {
      "en": {
        "title": "Terms and conditions",
        "intro": "This free internal test is for invited adult testers only.",
        "sections": [
          [
            "details",
            "Using the test account",
            [
              `Use the provided fictional restaurant. Do not run a live kitchen, take payments, share credentials or use real orders. Features and availability can change during testing. Testing ends no later than December 30, 2026 at 11:25 a.m. Puerto Rico time. There is no subscription or purchase. For help or to leave the test, contact ${EMAIL}.`
            ]
          ]
        ]
      },
      "es": {
        "title": "Términos y condiciones",
        "intro": "Esta prueba interna gratuita es solo para adultos invitados.",
        "sections": [
          [
            "details",
            "Uso de la cuenta de prueba",
            [
              `Usa el restaurante ficticio que te facilitamos. No manejes una cocina real, no cobres, no compartas tus credenciales ni uses órdenes reales. Las funciones y la disponibilidad pueden cambiar durante la prueba. La prueba termina a más tardar el 30 de diciembre de 2026 a las 11:25 a. m., hora de Puerto Rico. No hay suscripciones ni compras. Para recibir ayuda o salir de la prueba, escribe a ${EMAIL}.`
            ]
          ]
        ]
      }
    },
    "support": {
      "en": {
        "title": "Support",
        intro: "Internal test only",
        "sections": [
          [
            "details",
            "What to include",
            [
              `For help with this iPhone or iPad test, email ${EMAIL}.`,
              "Include your device model, app version, what you tried and what happened. Do not include passwords, PINs, pairing codes or personal information. We aim to reply within two business days, Monday to Friday excluding Puerto Rico public holidays. If the test has ended, the app will no longer connect."
            ]
          ]
        ]
      },
      "es": {
        "title": "Soporte",
        intro: "Solo para la prueba interna",
        "sections": [
          [
            "details",
            "Qué incluir",
            [
              `Para recibir ayuda con la prueba en tu iPhone o iPad, escribe a ${EMAIL}.`,
              "Incluye el modelo de tu dispositivo, la versión de la aplicación, lo que intentaste hacer y lo que pasó. No incluyas contraseñas, PIN, códigos de vinculación ni información personal. Procuramos contestar en dos días laborables, de lunes a viernes, sin contar los días feriados en Puerto Rico. Cuando termine la prueba, la aplicación dejará de conectarse."
            ]
          ]
        ]
      }
    }
  }
};
