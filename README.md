# ZAP Runners

App del equipo ZAP Runners de Palpalá, Jujuy. Es una web instalable: se abre desde el link y se agrega a la pantalla de inicio.

- `index.html`, `app.js`: la app. `app.js` sale de `fuente/main.js`, armado con esbuild.
- `firebase-config.js`: datos públicos del proyecto de Firebase.
- `datos.json`: valores por defecto. El plan y el aviso los cambia la coach desde su panel.

Las reglas de seguridad de Firestore se cargan en la consola de Firebase y no están en este repositorio.
