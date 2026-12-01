# Foreman Board: el diseño del panel

Decidido el 12 de noviembre de 2026, después de tres rondas de propuestas. La idea: **serio por fuera, vivo por dentro**. Una estructura sobria que no cambia nunca y, dentro de ella, el trabajo de los agentes moviéndose: el ritmo arriba, el directo abajo y las tarjetas en marcha con el paso que están dando. Todo lo que se mueve sale de datos que Foreman ya guarda, así que no gasta cuota.

Quien toque el panel (una persona o un agente) sigue este documento. Lo que no está aquí se decide mirando cómo está hecho lo parecido y haciéndolo igual.

## La forma

Siempre la misma, en la raíz (`/`) y en cada proyecto (`/p/<id>/`):

- **Barra lateral** (`Sidebar`, `panel/src/shell.tsx`): la marca, **Buscar o ir a…** (la paleta), Inicio y Cerebros, el proyecto abierto con sus vistas (las principales y el resto bajo **Más**), los consejeros, las máquinas, todos los proyectos (siempre en el mismo orden, con el abierto en verde) y, al pie, el uso del plan, el tema y Ajustes. En la raíz, en vez del proyecto, Inicio, Proyectos y Cerebros.
- **Barra de arriba** (`TopBar`): el título de la vista y una línea de cómo va; en el tablero, el selector de vista; a la derecha, **pasos/min**, Acciones, Comandos, pausa y **Nuevo ticket**. Nada más. Lo que no quepa va a la paleta o dentro de la vista que lo usa.
- **Franja en directo** (`Dock`), abajo, en todas las vistas: la actividad de la última media hora apilada por agente, el registro en directo (cada paso, al pulsarlo se abre su ticket) y **depende de ti** (preguntas, fallos de las últimas 24 h, tareas). Se pliega a una línea, y se recuerda en el navegador.
- **Acciones y Comandos** se abren en una ventana en el centro de la pantalla (`.fb-modal`), pintada en `document.body`: nada con `position: fixed` va dentro de la barra de arriba, porque su `backdrop-filter` lo recolocaría respecto a ella.
- **Paleta** (`Palette`, Ctrl+K o ⌘K): ir a cualquier vista, consejero, máquina o proyecto, y las acciones principales (Nuevo ticket, Pausar, Acciones, Configuración, tema, plegar la franja, actualizar el uso del plan).

Las vistas que llenan la pantalla (Chat, Specs…) restan `--chrome`, que mide la barra de arriba, los avisos y la franja.

En el móvil (hasta 900 px) la barra lateral se abre con ☰, la barra de arriba se queda con el título, el ritmo, la pausa y ＋, y la franja va siempre plegada.

## Los tickets, de cuatro formas

El tablero tiene un selector, que se recuerda por proyecto (`foreman-view-<id>` en `localStorage`). Las cuatro leen el mismo estado (`panel/src/views.tsx`):

- **Tarjetas**: Por hacer, En marcha, Bloqueado, Te espera y Hecho. Una columna vacía se estrecha a su cabecera; Hecho es una lista corta (doce y un enlace al Histórico).
- **Lista**: filas agrupadas (Te espera, En marcha, En cola, Hecho), con el paso actual o el porqué debajo del título.
- **Carriles**: las ejecuciones de cada agente en las últimas 6 horas, hasta ahora; las que siguen en marcha crecen y laten.
- **Mapa**: quién pide cada ticket abierto, sus subtickets debajo y, con línea discontinua, qué espera a qué.

Una vista nueva se añade como otro componente que recibe `{ state, tickets, selected, open }` y otra entrada en `TICKET_VIEWS`. No cambia las demás.

### La tarjeta

`#id`, de quién viene («tuyo» si lo abriste tú), el estado solo cuando importa (Te espera, Falló), el título, el agente (su punto y su nombre) y el tiempo. **En marcha**: un borde de luz que gira, un cronómetro y, debajo, el último paso del agente en monoespaciada. **Te espera**: borde ámbar que respira. **Bloqueado**: borde discontinuo y sin fondo. La prioridad alta es una etiqueta pequeña, no un borde de color.

## El ticket abierto

Lo que te toca, arriba del todo; luego, de lo general a lo concreto. Si te espera, primero «Te toca»: un recuadro rosa (`--you`) con las instrucciones del planificador (o la pregunta, si no las hay) y la caja de respuesta debajo, con sus opciones o su formulario; la pregunta del agente, plegada en «Lo que pregunta» (ver `specs/desbloqueo.md`). Después el estado, «En pocas palabras», el encargo (de quién, por qué, hecho cuando…), la cadena de tickets y la **historia**: mensajes y ejecuciones juntos, lo más reciente arriba (pedido el 18 de noviembre de 2026: lo nuevo siempre se ve sin bajar), cada ejecución plegable en su sitio; dentro de una ejecución, sus pasos siguen en orden. Si no te espera, la caja para comentar o reabrir va encima de la historia, junto a lo último.

## Los datos en directo

`Bus.live()` (`src/bus.ts`) va en `/api/state` como `live`, y sin los carriles en `/api/overview` para la raíz:

- `steps`: los últimos 14 pasos (lo que escribe el agente, cada herramienta y cada error; las líneas de sistema no cuentan).
- `perMinute[agente]`: pasos por minuto en los últimos 30, el más viejo primero. **pasos/min** es la media de los tres últimos minutos enteros.
- `today`: los pasos desde medianoche.
- `current[ticket]`: el último paso de cada ejecución abierta.
- `runs`: las ejecuciones de las últimas 6 horas, con el título de su ticket.

Se busca por rango de `id` desde el último paso, así que no recorre la tabla. El panel lo recibe cada vez que cambia algo: un paso nuevo ya avisa por `/api/events`.

## Tokens

Todo color, tamaño y radio sale de las variables de `panel/src/styles/theme.css`. Sin colores sueltos ni `style=` salvo lo que es dato (el color de un agente, una anchura calculada).

**Color.** Oscuro por defecto; claro diseñado aparte, no invertido; «Auto» sigue al sistema. Se recuerda en `foreman-look`.

| Token | Para qué |
| --- | --- |
| `--bg`, `--bg2` | Fondo y barra lateral |
| `--panel`, `--panel2` | Superficies y lo elevado sobre ellas |
| `--glass` | La franja en directo, translúcida |
| `--line`, `--line2` | Bordes suaves y marcados |
| `--ink`, `--soft`, `--faint` | Texto, secundario y terciario |
| `--acc` (= `--run`) | El único acento: en marcha, lo seleccionado, el botón principal |
| `--wait` | Depende de ti |
| `--bad` | Falló |
| `--ok` | Hecho |

Los nombres de antes (`--surface`, `--text`, `--muted`, `--accent`, `--warn`, `--ref`) son alias de estos, para `panel/src/styles/base.css`, que guarda los estilos de los componentes anteriores al rediseño. Lo nuevo usa los nombres nuevos.

**Color de los agentes.** Solo en un punto o en su inicial, nunca de fondo de una píldora. Si todo tiene color, nada lo tiene.

**Letra.** Tres familias, servidas desde `panel/fonts/` (SIL OFL):

- **Bricolage Grotesque** (`--disp`): títulos de vista, de ticket y de sección.
- **Instrument Sans** (`--ui`): texto e interfaz.
- **Martian Mono** (`--data`): identificadores, horas, cifras, rutas, los pasos de los agentes y las etiquetas en mayúsculas.

Escala: 10 (etiquetas, en mayúsculas con espaciado), 11 (datos), 13 (interfaz), 14 (cuerpo), 16 (sección), 20–22 (título). Nada de texto por debajo de 10, ni de cuerpo por debajo de 13. Cifras alineadas (`tabular-nums`) donde se comparan.

**Radios:** 6 (botones pequeños, insignias), 8–10 (controles, tarjetas pequeñas), 12–14 (tarjetas, paneles).

**Movimiento:** una animación por estado y ninguna de adorno: el borde que gira (en marcha), el brillo que respira (te espera), el punto que late (alguien trabaja), la fila que entra (un paso nuevo). Todo se para con «reducir movimiento».

## Estándares

1. **Una sola aplicación.** La raíz y los proyectos comparten barra lateral, barra de arriba, franja y piezas.
2. **Lo que te necesita, primero y siempre a la vista**: en la franja, en la barra lateral (ámbar) y arriba en el ticket. Nunca dentro de algo plegado.
3. **Siete controles como mucho en la barra de arriba.** El resto, en la paleta o en su vista.
4. **El color significa algo**: un acento, cuatro estados y el rosa (`--you`) de lo que te toca hacer en un ticket.
5. **Una escala de letra**, la de arriba.
6. **Todo sale de tokens.** Una pieza por cosa: insignia de estado (`.st`), agente (`Chip`), botón, tarjeta, etiqueta (`.lab`).
7. **Enseñar con el estado vacío**, no con párrafos encima del contenido: cada vista dice qué saldrá ahí y cómo empezar.
8. **Leer arriba, actuar abajo**, y las conversaciones en orden.
9. **Español en todo lo que se ve**: Por hacer, En marcha, Bloqueado, Te espera, Hecho.
10. **El vacío no ocupa sitio**: lo vacío se estrecha y lo cerrado es una lista corta.
11. **Se lee en los dos temas**: contraste 4,5:1 en texto y 3:1 en controles, foco visible y todo con teclado.
12. **Lo vivo se nota**, sin adornos.

## Pendiente

- Las vistas de antes del rediseño (Mis tareas, Informes, Autopilot, Loop, Recetas, TODO, Actividad, Agentes, Conversaciones, Histórico, Deploy, Configuración) toman los tokens nuevos, pero aún no los estándares 6, 7 y 10: quitar sus párrafos de ayuda y dejarles un estado vacío.
- Inicio sigue con sus tarjetas de antes dentro de la forma nueva.
- `panel/style.css` ya no se usa: el servidor responde vacío a `/style.css`. Se borra, con su `<link>` de `index.html`, después del primer reinicio con el panel nuevo (mientras tanto, un Foreman sin reiniciar aún lo lee).
