# Instalar Foreman en Windows

Foreman no funciona en Windows directamente: necesita Linux. Windows trae uno, **WSL2** (Subsistema de Windows para Linux), y con él Foreman funciona igual que en un ordenador con Linux. Tú abres el panel en el navegador de Windows de siempre.

Estos pasos se hacen una sola vez. Calcula una media hora.

**Qué necesitas:**

- Windows 11, o Windows 10 actualizado (versión 22H2 o posterior). Con Windows 11 funciona todo, incluido el navegador de los agentes.
- Una cuenta de Claude con suscripción (Pro o Max). Foreman no necesita API key.
- Permisos de administrador en el ordenador (solo para el paso 1).

---

## Paso 1: instalar WSL2 con Ubuntu

1. Abre el menú Inicio, escribe **PowerShell**, haz clic con el botón derecho y elige **Ejecutar como administrador**.
2. Escribe:
   ```powershell
   wsl --install -d Ubuntu
   ```
3. Cuando termine, **reinicia el ordenador**.
4. Al volver, abre **Ubuntu** desde el menú Inicio. La primera vez tarda un poco y te pide:
   - un **nombre de usuario** (en minúsculas, sin espacios),
   - una **contraseña**. No se ve mientras la escribes: es normal. Apúntala, porque la pide cada vez que uses `sudo`.

Para comprobar que es WSL **2** (no el 1), escribe en PowerShell:
```powershell
wsl -l -v
```
En la columna `VERSION` de Ubuntu tiene que poner `2`. Si pone `1`, ejecuta `wsl --set-version Ubuntu 2`.

> A partir de aquí, **todo se escribe en la terminal de Ubuntu**, no en PowerShell ni en CMD. Te será más cómodo con **Windows Terminal** (viene con Windows 11; en Windows 10, búscala en la Microsoft Store): tiene una pestaña de Ubuntu.

---

## Paso 2: instalar las herramientas básicas

En la terminal de Ubuntu:

```bash
sudo apt update
sudo apt install -y git curl build-essential
```

---

## Paso 3: instalar Node 22

Foreman necesita Node 22.18 o superior. El que trae Ubuntu es más viejo, así que lo instalamos con **nvm**:

```bash
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
```

**Cierra la terminal de Ubuntu y ábrela de nuevo.** Después:

```bash
nvm install 22
node --version
```

Tiene que salir `v22.18` o superior.

---

## Paso 4: instalar Claude Code y entrar con tu cuenta

```bash
curl -fsSL https://claude.ai/install.sh | bash
```

**Cierra y abre otra vez la terminal**, y comprueba que está instalado:

```bash
claude --version
```

Ahora entra con tu cuenta:

```bash
claude
```

Dentro, escribe `/login` y sigue las instrucciones. Se abre el navegador de Windows: entra con tu cuenta de Claude y vuelve a la terminal. Después sal con `/exit` y comprueba la sesión:

```bash
claude auth status
```

Tiene que decir `"loggedIn": true`.

> Tener la sesión abierta en la app de Claude de Windows **no sirve**: Foreman usa el `claude` de Ubuntu, y es ahí donde hay que entrar.

---

## Paso 5: descargar Foreman

Clónalo **dentro de Ubuntu**, en tu carpeta de usuario:

```bash
cd ~
git clone <url-del-repo> foreman
cd foreman
```

> **Importante:** no lo clones desde Windows (Git for Windows, GitHub Desktop) ni en `C:\...`. Si lo haces, los ficheros se descargan con finales de línea de Windows y los scripts de Foreman dejan de funcionar. Además, todo iría mucho más lento.

---

## Paso 6: preparar y arrancar Foreman

```bash
bin/foreman setup
```

Comprueba que tienes Node y Claude, instala lo que falta y prepara el panel. Cada comprobación sale con una ✓. Si algo falla, te dice qué.

Después:

```bash
bin/foreman serve
```

Abre en el navegador de Windows:

**http://localhost:4477**

La primera vez no hay proyectos y el panel te lleva a **Nuevo proyecto**.

**Mientras esa terminal siga abierta, Foreman está en marcha** y los agentes trabajan. Para pararlo, pulsa `Ctrl+C` en la terminal. Para volver a arrancarlo otro día, abre Ubuntu y escribe:

```bash
cd ~/foreman
bin/foreman serve
```

Si se cortó algo a medias (al apagar el ordenador, por ejemplo), Foreman lo retoma solo al arrancar.

---

## Paso 7: dónde poner tus proyectos

Pon tus proyectos **dentro de Ubuntu**, por ejemplo en `~/proyectos/mi-proyecto`, nunca en `/mnt/c/...` (el disco de Windows). En el disco de Windows, los agentes van muy lentos y la base de datos de Foreman puede bloquearse.

Para crear la carpeta:

```bash
mkdir -p ~/proyectos
```

En **Nuevo proyecto**, escribe la ruta de Linux (`/home/<tu-usuario>/proyectos/mi-proyecto`), no la de Windows.

**Para ver y editar los ficheros desde Windows:**

- Con **VS Code**: instala la extensión **WSL** y, desde la terminal de Ubuntu, entra en la carpeta y escribe `code .`. Se abre VS Code de Windows trabajando dentro de Ubuntu.
- Con el Explorador de archivos: en la barra de la izquierda aparece **Linux → Ubuntu**. También puedes escribir `\\wsl$\Ubuntu\home\<tu-usuario>` en la barra de direcciones.

---

## Opcional: el navegador de los agentes

Solo hace falta si vas a usar **QA**, **Fantasmas** o publicar vídeos en **TikTok, YouTube o X**. Chrome se instala dentro de Ubuntu (el de Windows no sirve):

```bash
cd ~
wget https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
sudo apt install -y ./google-chrome-stable_current_amd64.deb
rm google-chrome-stable_current_amd64.deb
```

Cuando tengas que iniciar sesión en TikTok, YouTube o X, la ventana de ese Chrome se abre en tu escritorio de Windows como una más. Esto necesita **Windows 11**: en Windows 10, el navegador de QA y de los Fantasmas funciona, pero no puedes iniciar esas sesiones.

---

## Opcional: máquinas por SSH

Si vas a conectar Foreman a un servidor (Configuración → Máquinas):

```bash
sudo apt install -y openssh-client
```

Tus claves SSH tienen que estar en Ubuntu (`~/.ssh/`), no en las de Windows (`C:\Users\<tú>\.ssh`). Puedes copiarlas así:

```bash
mkdir -p ~/.ssh
cp /mnt/c/Users/<tu-usuario-de-windows>/.ssh/id_* ~/.ssh/
chmod 700 ~/.ssh
chmod 600 ~/.ssh/id_*
```

---

## Opcional: Red local

La **Red local** sirve para que los agentes vean los aparatos de tu casa. Desde WSL2 no los ve, salvo que actives el modo de red `mirrored`. Para hacerlo, crea (o edita) el fichero `C:\Users\<tu-usuario>\.wslconfig` con este contenido:

```ini
[wsl2]
networkingMode=mirrored
```

Después, en PowerShell, escribe `wsl --shutdown` y vuelve a abrir Ubuntu.

---

## Si algo falla

| Qué pasa | Qué hacer |
|---|---|
| `bin/foreman: /usr/bin/env: 'bash\r': No such file or directory` | Has clonado desde Windows. Borra la carpeta y vuelve a clonar desde la terminal de Ubuntu (paso 5). |
| `node: command not found`, o versión vieja | Cierra y abre la terminal. Si sigue igual: `nvm install 22 && nvm alias default 22`. |
| `claude: command not found` | Cierra y abre la terminal. Si sigue igual, repite el paso 4. |
| `setup` dice que no has iniciado sesión | `claude`, luego `/login` (paso 4). |
| `http://localhost:4477` no carga en Windows | Comprueba que `bin/foreman serve` sigue en marcha en la terminal de Ubuntu. Si es así, prueba con `http://127.0.0.1:4477`. |
| Va todo muy lento | Seguramente el proyecto está en `/mnt/c/...`. Muévelo dentro de Ubuntu (paso 7). |
| Foreman se ha parado solo | Cerrar todas las ventanas de Ubuntu o reiniciar Windows para WSL, y con él Foreman. Vuelve a arrancarlo (paso 6). |

Para todo lo demás (cómo funcionan los proyectos, los agentes y el panel), lee la guía completa: [docs/guia.md](docs/guia.md).
