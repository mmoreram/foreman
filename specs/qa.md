# El navegador de Foreman y el agente QA

Estado: implementado el 2026-11-12.

## Qué es

Un Chrome sin ventana que un agente maneja con una herramienta, `browse`, para probar el producto como lo usaría una persona: abre una página, hace clics, rellena formularios, pulsa teclas, espera a que aparezca algo, y deja una **captura en el ticket**. El rol `qa` del [catálogo](catalogo.md) lo trae de serie, y se puede dar a cualquier agente.

## Decisiones

- **Sin dependencias.** Foreman habla con Chrome por su protocolo de depuración (DevTools) con el `WebSocket` de Node: nada de Playwright ni descargas. Usa el Chrome o Chromium de la máquina (`FOREMAN_CHROME` para indicar otro). Sin Chrome, la herramienta lo dice.
- **Se da por agente:** `"browser": true` en su entrada del `foreman.json` (la casilla «Navegador de Foreman» de su configuración). Sin eso, el agente no la ve. Los operadores, los consejeros y las acciones no la tienen.
- **Cada llamada empieza de cero:** un Chrome nuevo, con un perfil vacío en una carpeta temporal, que se cierra (con todo lo que arrancó) y se borra al acabar. Si hay que iniciar sesión, se hace en los pasos de la misma llamada.
- **Una llamada, varios pasos:** `click`, `fill`, `select`, `press` (Enter, Tab, Escape, Backspace, flechas), `wait`, `wait_for`, `goto` y `scroll`. El destino es un selector CSS o `text=…` (el elemento visible más pequeño cuyo texto lo contiene, prefiriendo botones, enlaces y campos). Si un paso falla, para ahí y lo dice.
- **Lo que devuelve:** la URL y el título al final, los pasos hechos, los errores de la consola y las excepciones, las peticiones que fallan o vuelven 4xx/5xx, los controles visibles (para apuntar los pasos siguientes) y el texto visible (6.000 caracteres como mucho).
- **La captura va al ticket** como una nota del agente con la imagen, así que la persona ve lo que vio el agente. El agente puede abrirla con Read.
- **Límites:** 30 pasos y 120 segundos por llamada; ventana de 1280×800 por defecto (`width: 390` para móvil); `full_page` para la página entera.
- **Vale para localhost:** es del equipo, que prueba su propio producto. El agente arranca el servidor de desarrollo si hace falta y lo para al acabar.

## Lo que lee el agente

Con `browser: true`, su prompt lleva una sección «Tu navegador»: para qué es, cómo arrancar una web local aparte, que cada llamada empieza sin sesión, probar también en móvil, y que en `verified` cuente qué ha probado.

## Código

`src/browser.ts` (`browse`, `findChrome`, `browseText`), la herramienta `browse` en `src/mcp.ts`, `Bus.attachScreenshot` y `browserNote` en `src/dispatcher.ts`. Tests en `test/browser.test.ts` (se salta si no hay Chrome).
