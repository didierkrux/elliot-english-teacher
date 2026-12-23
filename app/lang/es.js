// Spanish: what a learner sees, and what a tapped exercise says to Elliot in their name.
// It covers the course. The owner's tools (?full=1) stay in English.
export const TITLE='Elliot · Aprende un idioma hablando'
export const VOICE='Español'
const talkAbout=x=>`Tengamos una conversación sencilla en inglés sobre este tema: ${x}. Hazme una sola pregunta a la vez, adaptada a mi nivel.`
const rolePlay=x=>`Hagamos un juego de rol en inglés: ${x}. Presenta la escena en una frase, luego interpreta tu personaje y háblame.`
const words=x=>`Enséñame cinco palabras o expresiones útiles en inglés sobre este tema: ${x}. Muéstralas en la pizarra con un ejemplo y luego hazme practicar en voz alta.`
const grammar=x=>`Trabajemos este punto de gramática inglesa: ${x}. Muéstralo en la pizarra de forma sencilla y luego hazme practicar en voz alta.`
export const LESSONS=[
  {label:'Continue',ask:'Sigamos con mi clase de inglés donde la dejamos.'},
  {label:'Conversation',items:[['My day',talkAbout('mi día')],['Hobbies',talkAbout('mis pasatiempos')],['Travel',talkAbout('los viajes')],['Work',talkAbout('mi trabajo')]]},
  {label:'Role play',items:[['Restaurant',rolePlay('pido en un restaurante')],['Hotel',rolePlay('llego al hotel')],['Airport',rolePlay('estoy en el aeropuerto')],['Job interview',rolePlay('hago una entrevista de trabajo')]]},
  {label:'Vocabulary',items:[['Everyday life',words('la vida cotidiana')],['Food',words('la comida')],['Travel',words('los viajes')],['Work',words('el trabajo')]]},
  {label:'Grammar',items:[['Present',grammar('el presente simple y el presente continuo')],['Past',grammar('el pasado simple y el present perfect')],['Future',grammar('will y going to')],['Questions',grammar('hacer preguntas')]]},
  {label:'Quick test',ask:'Hazme una pequeña prueba oral de inglés de cinco preguntas, una a la vez, y luego dime mi resultado y qué debo trabajar.'}
]
export const HELP='No sé qué responder. Explícame de forma sencilla tu última pregunta en español, dame un ejemplo de respuesta en inglés y luego déjame intentarlo.'
export const START='Empecemos mi clase de inglés.'

export const TEXT={
  // Home and lesson
  'Loading':'Cargando','Getting ready…':'Preparando…','Leaderboard':'Clasificación','I don’t know':'No lo sé','Back':'Volver','Microphone':'Micrófono','Board':'Pizarra','Close board':'Cerrar la pizarra',
  'Elliot · English lessons':'Elliot · Clases de inglés','What would you like to practise?':'¿Qué quieres practicar?','Elliot explains in':'Elliot explica en',
  'Continue':'Continuar','Conversation':'Conversación','Role play':'Juego de rol','Vocabulary':'Vocabulario','Grammar':'Gramática','Quick test':'Prueba rápida','Comprehension':'Comprensión','Speaking':'Expresión',
  'My day':'Mi día','Hobbies':'Pasatiempos','Travel':'Viajes','Work':'Trabajo','Restaurant':'Restaurante','Hotel':'Hotel','Airport':'Aeropuerto','Job interview':'Entrevista de trabajo','Everyday life':'Vida cotidiana','Food':'Comida','Present':'Presente','Past':'Pasado','Future':'Futuro','Questions':'Preguntas',
  'One moment…':'Un momento…','Release to send':'Suelta para enviar','Elliot is thinking…':'Elliot está pensando…','Hold to reply':'Mantén para responder','Hold to talk':'Mantén para hablar','Keep the button held while you speak.':'Mantén el botón pulsado mientras hablas.',
  'Mic: automatic':'Micro: automático','Mic: Spanish':'Micro: español','Mic: English':'Micro: inglés',
  'Interactive 3D Meebit on stage with a status monitor behind and a voxel beacon on the right':'Meebit 3D interactivo en el escenario, con una pantalla detrás y una baliza a la derecha',
  // Joining
  'Your name':'Tu nombre o apodo','Access code':'Código de acceso','Get a key':'Conseguir una clave','Your Claude API key':'Tu clave API de Claude','Start':'Empezar','Demo':'Demo','Close':'Cerrar',
  'Elliot’s replies are then billed to your Anthropic account. The key stays in this browser: Elliot’s server passes it on to Anthropic without saving it. Set a spending limit on it.':'Las respuestas de Elliot se cobran entonces a tu cuenta de Anthropic. La clave se queda en este navegador: el servidor de Elliot la envía a Anthropic sin guardarla. Ponle un límite de gasto.',
  'I have an access code':'Tengo un código de acceso','Use my own API key':'Usar mi propia clave API','Unlock Elliot':'Desbloquea a Elliot','What is your name?':'¿Cómo te llamas?',
  'To keep talking, enter the access code or use your own API key. Your progress is kept.':'Para seguir hablando, introduce el código de acceso o usa tu propia clave API. Tu progreso se conserva.',
  'Your progress was deleted after 90 days away.':'Tu progreso se borró tras 90 días sin visitas.',
  'Your name and progress are shown to everyone. What you say is recorded as text. Your progress is kept until 90 days without a visit.':'Todos pueden ver tu nombre y tu progreso. Lo que dices se guarda como texto. Tu progreso se conserva hasta que pasen 90 días sin visitas.',
  'Demo: look around freely. To talk with Elliot, choose an exercise.':'Demo: mira todo con libertad. Para hablar con Elliot, elige un ejercicio.',
  'Could not join. Try again.':'No se pudo completar el registro. Inténtalo de nuevo.','Could not connect. Try again.':'No se pudo conectar. Inténtalo de nuevo.',
  'Choose a name of 2 to 20 letters or numbers.':'Elige un nombre de 2 a 20 letras o números.',
  'Too many attempts. Try again in 15 minutes.':'Demasiados intentos. Inténtalo de nuevo en 15 minutos.','That code is not right.':'Ese código no es correcto.',
  'That name is already taken. If it is you, enter your personal code.':'Ese nombre ya está en uso. Si es el tuyo, introduce tu código personal.',
  'The access code is right, but this name is already taken. Choose another name, or enter your personal code.':'El código de acceso es correcto, pero este nombre ya está en uso. Elige otro o introduce tu código personal.',
  'Enter the access code, or use your own API key.':'Introduce el código de acceso o usa tu propia clave API.',
  'That API key does not look right. It starts with sk-ant-.':'Esa clave API no parece correcta. Empieza por sk-ant-.',
  'Could not check the key with Anthropic. Try again.':'No se pudo comprobar la clave con Anthropic. Inténtalo de nuevo.',
  'Anthropic refused this API key.':'Anthropic rechazó esta clave API.','Your API account has no credit left.':'Tu cuenta API no tiene saldo.',
  'Enter your API key again on this device.':'Introduce de nuevo tu clave API en este dispositivo.',
  'Your place is no longer active. Reload the page to join again.':'Tu registro ya no está activo. Recarga la página para registrarte de nuevo.',
  // Leaderboard and news
  'Enter an access code':'Introducir un código de acceso','you':'tú','spoken answer':'respuesta','day':'día','Remove':'Quitar','No learners yet. Be the first!':'Todavía no hay nadie. ¡Estrena la lista!',
  '✓ Access code accepted: you are using this site’s Claude.':'✓ Código de acceso aceptado: usas el Claude del sitio.','✓ You are using your own API key.':'✓ Usas tu propia clave API.',
  'Not unlocked yet: enter the access code to talk.':'Aún sin desbloquear: introduce el código de acceso para hablar.',
  'To continue on another device, enter your name there with this personal code:':'Para seguir en otro dispositivo, introduce allí tu nombre con este código personal:',
  'Version':'Versión','Personal code:':'Código personal:','What’s new':'Novedades','New version ready: update':'Nueva versión lista: actualizar',
  // Status and voice
  'Disconnected':'Sin conexión','Connecting…':'Conectando…','Stopped':'Detenido','Thinking…':'Pensando…','Go ahead…':'Te escucho…','Listening…':'Escuchando…','Transcribing…':'Transcribiendo…','Hearing you…':'Te oigo…',
  'I missed that. Try again.':'No te entendí. Inténtalo de nuevo.','Please say that again.':'¿Puedes repetirlo?','Try a shorter message.':'Prueba con un mensaje más corto.','Still transcribing. Try that again.':'Aún se está transcribiendo. Inténtalo de nuevo.',
  'Mic paused for reply':'Micrófono en pausa durante la respuesta','Listening (browser voice)…':'Escuchando (voz del navegador)…','Checking voice service…':'Comprobando el servicio de voz…','Starting local speech detection…':'Iniciando la detección de voz…','Allow microphone access…':'Permite el acceso al micrófono…','Interrupted — listening…':'Interrumpido: te escucho…',
  'Your device will ask to use the microphone. Allow it, then hold the button again.':'Tu dispositivo va a pedir permiso para usar el micrófono. Permítelo y vuelve a mantener el botón.',
  'The microphone is ready. Hold the button and speak.':'El micrófono está listo. Mantén el botón pulsado y habla.',
  'No sound came in. Hold the button and try again.':'No ha llegado ningún sonido. Mantén el botón e inténtalo de nuevo.',
  'No microphone found. Connect one, then hold the button again.':'No se encuentra ningún micrófono. Conecta uno y vuelve a mantener el botón.',
  'The microphone is busy in another app. Close it there, then try again.':'Otra app está usando el micrófono. Ciérrala e inténtalo de nuevo.',
  'The microphone could not start. Try again.':'El micrófono no se ha iniciado. Inténtalo de nuevo.',
  'The microphone was interrupted. Hold the button to try again.':'El micrófono se ha interrumpido. Mantén el botón para volver a intentarlo.',
  'The microphone is off for Elliot. Close the app fully, open it again, then choose Allow.':'El micrófono está desactivado para Elliot. Cierra la app del todo, vuelve a abrirla y elige Permitir.',
  'The microphone is off for this site. In the address bar, open the page menu, then Website Settings, and allow the microphone.':'El micrófono está desactivado para este sitio. En la barra de direcciones, abre el menú de la página, luego los ajustes del sitio web, y permite el micrófono.',
  'The microphone is blocked for this site. Allow it from the icon next to the address, then try again.':'El micrófono está bloqueado para este sitio. Permítelo con el icono junto a la dirección e inténtalo de nuevo.',
  'This browser cannot use the microphone here. Open this page in Safari or Chrome.':'Este navegador no puede usar el micrófono aquí. Abre esta página en Safari o Chrome.',
  'Tap the screen to hear Elliot.':'Toca la pantalla para oír a Elliot.',
  'Allow microphone access for this page and try Talk again.':'Permite el acceso al micrófono en esta página y toca de nuevo el botón.','Allow microphone access for this page and try Talk again. If blocked, open in Chrome.':'Permite el acceso al micrófono en esta página y toca de nuevo el botón. Si está bloqueado, ábrela en Chrome.',
  'Browser speech recognition is unavailable here (Brave blocks it). Open this page in Chrome, or run npm run build:macos.':'El reconocimiento de voz no está disponible en este navegador (Brave lo bloquea). Abre la página en Chrome.',
  'Browser voice input requires Chrome or Edge (or optional macOS speech helper).':'Para hablar necesitas Chrome o Edge.','Open this page in Chrome to use the microphone.':'Abre esta página en Chrome para usar el micrófono.',
  'Browser voice input active. Speak, then pause. Say “stop listening” to finish.':'Entrada de voz activa. Habla y haz una pausa. Di «deja de escuchar» para terminar.','Speak, then pause. Say “stop listening” to finish.':'Habla y haz una pausa. Di «deja de escuchar» para terminar.',
  'Microphone disconnected. Tap Talk to reconnect.':'Micrófono desconectado. Toca el botón para volver a conectarlo.','Connect a microphone and try Talk again.':'Conecta un micrófono y toca de nuevo el botón.','Speech detection could not start. Reload the page and try Talk again.':'No se pudo iniciar la detección de voz. Recarga la página e inténtalo de nuevo.','Speech detection failed':'Falló la detección de voz',
  'Local macOS speech transcription is not available on this machine.':'La transcripción de voz no está disponible ahora mismo.',
  'Could not prepare this voice line.':'No se pudo preparar esta frase.','Voice playback is unavailable in this browser.':'Este navegador no puede reproducir la voz.','Tap Talk or Read aloud to enable audio.':'Toca el botón para activar el sonido.',
  'Could not load the 3D stage. Open in Chrome with WebGL enabled.':'No se pudo cargar la escena 3D. Ábrela en Chrome con WebGL activado.',
  'Connection interrupted. Try again.':'Conexión interrumpida. Inténtalo de nuevo.','This session ended. Reconnecting…':'La sesión terminó. Reconectando…','That request is no longer active.':'Esa petición ya no está activa.','Still stopping the last turn. Retry shortly.':'La respuesta anterior aún está terminando. Inténtalo en un momento.','Incomplete reply from model. Please retry.':'Respuesta incompleta. Inténtalo de nuevo.','Claude Code CLI timed out after 90s.':'Elliot tardó demasiado en responder. Inténtalo de nuevo.','Claude Code CLI returned an error.':'Elliot no pudo responder. Inténtalo de nuevo.','Close unused Meebit tabs.':'Cierra las pestañas de Elliot que no uses.'
}

// Messages with changing parts. Captured parts go through t() only where noted.
export const patterns=t=>[
  [/^(“[\s\S]*”) · (.+)$/,m=>`${m[1]} · ${t(m[2])}`],
  [/^Remove (.+) and delete their progress\?$/,m=>`¿Quitar a ${m[1]} y borrar su progreso?`],
  [/^Loading Meebit #(\d+)…$/,()=>'Cargando a Elliot…'],
  [/^Connecting (?:to )?(.+)…$/,m=>`Conectando con ${m[1]}…`],[/^Reconnecting (.+)…$/,m=>`Reconectando con ${m[1]}…`],
  [/^Could not connect to (.+)\.$/,m=>`No se pudo conectar con ${m[1]}.`],
  [/^(.+) is (?:thinking|synthesizing)…?$/,m=>`${m[1]} está pensando…`],
  [/^(.+) unavailable\.$/,m=>`${m[1]} no está disponible.`],
  [/^Voice service unavailable \((\d+)\)\.$/,m=>`Servicio de voz no disponible (${m[1]}).`]
]
