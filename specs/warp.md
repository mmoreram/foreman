# Cloudflare WARP para las máquinas

Algunas máquinas solo se alcanzan por Cloudflare WARP (una red de empresa con Cloudflare Zero Trust). El servicio de WARP (`warp-svc`) ocupa mucha memoria aunque esté desconectado (unos 1,2 GB en el ordenador de la persona, el 18 de noviembre de 2026), así que Foreman lo tiene en marcha solo mientras lo necesita alguna máquina.

## Qué máquinas

Cada máquina de Foreman tiene la casilla «Necesita Cloudflare WARP» (`warp` en `machines.db`, junto a su conexión: vale para todos los proyectos que la tienen). Se cambia al crearla o en «Cambiar la conexión» (Máquinas de la raíz). Las demás no tocan WARP.

## Cuándo sube y cuándo baja (`src/warp.ts`)

- Al conectar una máquina marcada, antes de `ssh`: si el servicio está parado lo arranca, y si WARP no está conectado lo conecta (`warp-cli connect`) y espera a que lo esté. Mientras, la máquina dice «Conectando Cloudflare WARP…». Si no puede, la máquina queda en error con el motivo.
- La sesión lo tiene mientras quiere estar conectada, también reconectando. Lo suelta al desconectarse, al bloquearse o al quedarse esperando a la persona (una contraseña, la huella).
- Cuando ninguna máquina lo tiene, espera dos minutos (una reconexión rápida lo reutiliza). Luego lo desconecta, si lo conectó Foreman, y para el servicio, si no está conectado.
- **Nunca corta un WARP que haya conectado la persona.** Si ya estaba conectado cuando una máquina lo pidió, o lo está cuando va a bajarlo, lo deja como está.
- Al arrancar `serve` con el dispatcher: si en dos minutos ninguna máquina lo ha pedido y no está conectado, para el servicio.

## El permiso

Arrancar y parar el servicio pide root. Foreman solo usa `sudo -n` (nunca pide ni guarda una contraseña), así que la persona añade una vez una regla de sudoers para exactamente esos dos comandos:

```bash
echo '<usuario> ALL=(root) NOPASSWD: /usr/bin/systemctl start warp-svc, /usr/bin/systemctl stop warp-svc' | sudo tee /etc/sudoers.d/foreman-warp && sudo chmod 440 /etc/sudoers.d/foreman-warp
```

Sin ella, conectar y desconectar sí funcionan (no piden root), pero el servicio no se para y la memoria no se libera. Máquinas, en la raíz, lo avisa con ese comando ya escrito (`/api/warp`, que solo lee: `systemctl is-active`, `warp-cli status` y `sudo -n -l`).

## Pruebas

`test/warp.test.ts` con `test/fake-warp.mjs` (un `warp-cli`, `systemctl` y `sudo` falsos). Las variables `FOREMAN_WARP_CLI`, `FOREMAN_WARP_SYSTEMCTL`, `FOREMAN_WARP_SUDO`, `FOREMAN_WARP_SERVICE` y `FOREMAN_WARP_GRACE_MS` los cambian.
