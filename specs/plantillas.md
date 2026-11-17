# Plantillas de proyecto

Pedido el 16 de noviembre de 2026: al crear un proyecto nuevo, elegir una plantilla en vez de explicar qué se quiere. La primera, gestionar una cuenta de Instagram, con el equipo de «Una cosa nueva cada día».

## Qué es una plantilla

Un proyecto ya pensado, que viene con Foreman, en `templates/<id>/`:

- **`template.json`:** su nombre y descripción, las preguntas, el `foreman.json` que crea (el equipo, con sus prompts, quién planifica, de quién es cada ruta, sus modelos y los plugins ya activados), qué instalar y el primer mensaje del Chat.
- **`files/`:** lo que se copia en el proyecto: la guía de los agentes (`docs/foreman.md`), el formato de sus datos, los ficheros de partida y las herramientas que usa. Los textos (y las rutas) llevan `{{respuesta}}` donde va cada respuesta; lo que no es texto (las tipografías) se copia tal cual.

Las respuestas son las imprescindibles. El resto lo completa el planificador hablando con la persona en la primera conversación del Chat, que se abre sola. Los prompts no llevan nada de una cuenta concreta: lo propio (de qué va, para quién, el tono, el estilo) va en el brief, y todos los agentes lo leen antes de trabajar.

El código está en `src/templates.ts` (listar, `planTemplate` para ver qué se va a escribir, `writeTemplate` y `installTemplate`) y el panel en `panel/src/templates.tsx`.

## En «Nuevo proyecto»

1. La carpeta, como antes.
2. **¿Cómo empiezas?:** las plantillas como tarjetas (nombre, para qué sirve y el equipo) y, al final, «Otra cosa: explícamelo», que es el asistente de siempre.
3. Con una plantilla: sus preguntas en un formulario y, al lado, el equipo (cada agente con lo que hace y su modelo), sus plugins y lo que se va a crear, con lo que ya está en la carpeta y no se toca.
4. **Crear el proyecto:** escribe el `foreman.json` y los ficheros que no estaban, lo registra y lo abre sin reiniciar, instala en segundo plano lo que necesitan sus herramientas (`npm install` con el mismo Node de Foreman, con su registro en `.foreman/`) y lleva a su Chat, con la primera conversación del planificador ya empezada.

Una carpeta que ya tiene ficheros puede usar una plantilla: nunca se sobrescribe nada. Una carpeta que ya tiene `foreman.json` (o `agent-bus.json`) no: ya es un proyecto.

API (en `/new/`): `GET /api/templates`, `POST /api/template/plan` (`template`, `folder`, `answers`: qué se crearía) y `POST /api/template/create` (lo mismo; devuelve el id del proyecto y la conversación del Chat).

## La plantilla «Cuenta de Instagram»

Para una cuenta que publica con rigor y arte propio. Es el equipo de «Una cosa nueva cada día», sin lo que es solo de esa cuenta (el público mayor, sus temas):

| Agente | Hace | Modelo |
|---|---|---|
| editor (planificador) | Habla con la persona, lleva el brief y el calendario, escribe el guion de cada post, lo pasa por verificación, arte y QA, y pide la aprobación con el plugin | Opus |
| investigador | Busca temas para la cuenta y llena el banco de ideas, cada una con su ángulo y sus fuentes | Sonnet |
| verificador | Comprueba cada dato del guion contra fuentes fiables y deja su veredicto | Opus |
| arte | Crea las imágenes de cada post, originales y legibles, a 1080×1350, y mantiene la herramienta de diseño | Sonnet |
| qa | Último control de calidad del post terminado, con la lista de mínimos de la cuenta | Sonnet |

- **Las preguntas:** el usuario de Instagram (sin @; también es el nombre de su carpeta, `accounts/<usuario>/`), el nombre del proyecto, de qué va la cuenta en una frase, para quién, el idioma (castellano por defecto) y cuántos posts a la semana.
- **Los posts** los guarda el proyecto a su manera (una carpeta por post en `accounts/<usuario>/posts/`, con sus etapas: guion, verificación, arte, QA). Cuando QA da el visto bueno, el editor se lo pasa al plugin de Instagram (`instagram_submit`, con la carpeta como `ref`), la persona lo aprueba en el panel y publica Foreman. Lo que vuelve (enlace, métricas) lo apunta el editor en el post.
- **Lo que crea:** `brief.md` (con lo que se sabe y lo demás por completar), `rules.md`, `calendar.md`, `ideas.md`, `learnings.md`, `visual.md` y `media/`, la guía y el formato, `CLAUDE.md`, y la herramienta de diseño.
- **La herramienta de diseño** (`tools/design`): la de Rondalla y «Una cosa nueva cada día». `arte` escribe un `design.json` (fuente, colores y, para cada diapositiva, una plantilla con sus textos o un SVG suyo) y la herramienta compone las imágenes a 1080×1350 con `sharp`. Se copia en el proyecto, que la hace suya: `arte` la puede cambiar y ampliar (plantillas, tipografías) sin afectar a otros proyectos, y una mejora en uno no llega sola a los demás.
- **El plugin de Instagram** viene activado para el editor; la cuenta se conecta después, en Configuración → Plugins.
