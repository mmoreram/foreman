# Consejeros, máquinas y web: contra la prompt injection

Estado: implementado el 2026-11-11.

## El problema

Un consejero con acceso a una máquina juntaba tres cosas:
1. datos privados (la máquina);
2. contenido que nadie controla (la web);
3. una forma de sacar información (pedir una URL).

Una página con instrucciones escondidas podía hacerle leer un secreto y mandarlo fuera. Con un modelo no hay un equivalente a las consultas parametrizadas de SQL: no se puede garantizar que ignore órdenes metidas en lo que lee. Así que no se intenta «escapar» nada: se limita lo que puede hacer aunque le engañen.

Los operadores tenían el mismo problema, y peor: la máquina entera más WebSearch y WebFetch.

## Las capas

1. **Control del flujo: quien ha visto una máquina no tiene salida.**
   - Columna `advisor_conversations.tainted`, con las máquinas que ha mirado (`machine_look`, `machine_log`, `machine_query`).
   - Desde ese momento, sus ejecuciones salen sin WebSearch (y WebFetch nunca lo tienen), y sin el subagente investigador.
   - Dentro del mismo turno, y en los subagentes, lo hace cumplir un hook PreToolUse (`bin/foreman-guard`, pasado con `--settings`). Mira el fichero `FOREMAN_TAINT_FILE` que escribe el MCP al marcar la conversación. Comprobado con Claude Code 2026-11 en la sesión principal y en un subagente.
   - `web_fetch` también se niega en una conversación marcada.
   - `propose_to_chat` pasa a pedir permiso aunque el consejero esté en «Libre».
2. **Minimizar los datos: un catálogo en vez de comandos libres.**
   - `machine_query` elige una consulta (`PROBES` en `machines.ts`).
   - Los servicios, logs y contenedores salen de la ficha de la máquina (`advisor_catalog`).
   - `serve` construye el comando con una plantilla fija.
3. **Tachar secretos** (`redactSecrets` en `webguard.ts`) en todo lo que un consejero ve de una máquina.
4. **Webs limpias y revisadas.**
   - Lo hace `web_fetch` en lugar de WebFetch, también para el investigador de los consejeros.
   - Nunca lee la red local (también tras las redirecciones).
   - Quita lo invisible (scripts, estilos, comentarios, elementos ocultos, caracteres invisibles).
   - Le pasa el texto a un revisor (Haiku con `--tools ""`), entre marcas aleatorias. Si el revisor no contesta bien, la página cuenta como sospechosa.
   - Lo sospechoso se retiene (`web_blocks`) hasta que la persona lo deja pasar.
   - El veredicto se guarda una semana por hash (`web_checks`).
5. **Operadores sin web.**

## Lo que no cubre

- WebSearch devuelve títulos y direcciones sin filtrar: los hooks no pueden reescribir la salida de una herramienta integrada de forma documentada.
- El revisor se puede engañar, y el tachado no ve un secreto con forma inocente. Por eso la capa 1 es la que cuenta.
- El Chat y la crew tienen el repo (y sus `.env`) y la web. Es el límite de siempre de Foreman: los agentes corren con el usuario de la persona.

## Arreglado de paso

Un comando del operador cortado con Ctrl+C se quedaba «en marcha» para siempre: bash abandona el resto de la línea, y con ella el `__fm` que avisa del final. Ahora, tras un Ctrl+C, la vuelta a la línea de comandos cuenta como el final (código 130).
