# Red local: leer la red de casa u oficina

Estado: construido (2026-11-12).

## Para qué

Un consejero que ayuda a instalar una Raspberry Pi no podía hacer ni un ping: su `web_fetch` bloquea a propósito la red local, porque una página con instrucciones escondidas podría pedirle que mire dentro de la red. Pero un ping o saber si el puerto 22 está abierto no devuelve nada delicado: si algo responde, cuánto tarda, qué puertos tiene y cómo se llama.

## Qué es

Herramientas de Foreman (no una skill: los permisos los hace cumplir el código, en `src/lan.ts`), solo de lectura:

- `lan_networks`: las redes que ve este ordenador (sus interfaces privadas) y las que añade la persona.
- `lan_scan`: qué aparatos responden en una red, con su nombre (DNS inverso o mDNS con avahi), si es una Raspberry Pi (por el fabricante de su tarjeta de red, en la tabla ARP) y qué puertos de los habituales tiene abiertos (SSH, web, carpetas compartidas, VNC, MQTT, Home Assistant).
- `lan_ping`: si responde, y la latencia; si no contesta al ping, mira si está ahí por otros medios.
- `lan_ports`: si unos puertos están abiertos, cerrados o sin respuesta (hasta 20).
- `lan_resolve`: a qué IP de la red corresponde un nombre (`raspberrypi.local`).
- `lan_http`: la portada de un aparato: código, servidor y título. No su contenido, y siempre `/`: una ruta o unos parámetros podrían hacer algo en un aparato barato (un GET que lo reinicia), y una página con instrucciones escondidas podría pedírselo a un consejero. De una redirección solo dice adónde (el dominio).

## Límites

- Se activa por consejero (su configuración, «Red local», guardada en `advisors.lan`) y por agente (`"lan": true` en su entrada del `foreman.json`, la misma casilla en su panel). El Chat la tiene si su planificador la tiene. Apagada por defecto.
- Solo redes privadas: las de este ordenador (una red grande se recorta a la /22 que le rodea) y las que la persona añade (`lanExtra` en los ajustes del proyecto). Nunca internet, nunca este mismo ordenador (donde corre Foreman), nunca 169.254.169.254. Un nombre se resuelve y se comprueba la IP a la que lleva.
- Nada de comandos libres, ni enviar datos, ni conectarse a un aparato: para entrar en él está lo de las máquinas con su operador.
- No le quita la web a un consejero (mirar una máquina sí): lo que devuelve son estados, tiempos, puertos y nombres.
- Cada consulta sale como un paso de la conversación («Red local · ping 192.168.1.50»).
