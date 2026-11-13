# Especificación: el loop

Estado: **implementado el 2026-11-02**. Pedido por la persona para que Foreman avance solo en un proyecto, gastando cuota del plan con cabeza. El contrato vigente para los agentes está en [docs/contract.md](../docs/contract.md) (sección *Loop*); este documento queda como registro del diseño.

**Decisiones tomadas:** un encargo por proyecto; tope del 60 % en la ventana de 5 horas; ritmo semanal repartido por días; como mucho 3 tickets por turno. Las franjas horarias (trabajar solo de noche, por ejemplo) quedan para más adelante.

## 1. Qué es

El autopilot abre una tarea a una hora. El loop persigue un **objetivo** con un **presupuesto**: cada cierto tiempo comprueba si conviene trabajar y, si conviene, despierta a un planificador para que decida qué hacer ahora, cómo y por qué.

Las dos piezas están separadas a propósito:

- **El código decide cuándo se puede** (presupuesto, ritmo, trabajo en marcha). No gasta cuota y la IA no se lo puede saltar.
- **El planificador decide qué hacer** en un *turno del loop*: un ticket normal con todo el contexto, que cierra con la herramienta `loop_decide`.

## 2. El encargo

Uno por proyecto. Lo escribe la persona en la pestaña Loop del panel.

| Campo | Obligatorio | Qué es |
|---|---|---|
| `goal` | Sí | El objetivo: «Termina la fase 2 de PLAN.md», «Ve tachando TODO.md por orden». |
| `doneWhen` | No | Cuándo se da por cumplido. |
| `limits` | No | Lo que no puede hacer o tocar sin preguntar. Desplegar nunca puede, lo diga o no. |
| `endsOn` | No | `YYYY-MM-DD`: ese día, al acabar, el loop se da por terminado. |
| `fiveHourPercent` | No | Tope de la ventana de 5 h, del 10 al 90. Por defecto, **60**. |
| `ticketsPerTurn` | No | Tickets de trabajo por turno, del 1 al 10. Por defecto, **3**. |

**Estados:** `active` (activo), `paused` (en pausa, por la persona o por un freno), `done` (cumplido o fecha de fin) y `stopped` (parado por la persona). Guardar el encargo lo activa.

El agente del loop es `loopAgent` en `foreman.json`: por defecto, el primer planificador; `null` quita el loop del proyecto.

## 3. El latido (código, sin cuota)

El dispatcher lo comprueba cada 30 s. Abre un turno solo si se cumple todo, en este orden; la primera condición que falla es lo que el panel enseña como «por qué no trabaja ahora»:

1. El loop está activo y el proyecto no está en pausa.
2. No hay un turno abierto. Si el turno está esperando a la persona (`ask_human`), el panel lo dice.
3. No queda abierto ningún ticket de trabajo del loop. Primero termina lo empezado.
4. Ha pasado la espera que pidió el último turno (`wait`).
5. Han pasado **15 minutos** desde el último turno.
6. **La cuota es reciente** (menos de 20 minutos). Si no, el servidor la pide con una llamada mínima y el loop espera.
7. **Ventana de 5 h** por debajo del tope del encargo. Si no, espera a que se reinicie.
8. **Ritmo semanal:** la semana se reparte en 7 días desde su inicio (reinicio menos 7 días). En el día *n* de la ventana se puede llegar a *n* × 100/7 %. Si el martes ya se ha gastado lo que tocaba hasta el jueves, espera al día siguiente de la ventana. El uso es el del plan entero, así que también cuenta lo que gasta la persona fuera de Foreman.

El tope general del dispatcher (`pauseAtQuotaPercent`, 90 %) sigue valiendo para todo.

## 4. El turno

Un ticket de prioridad alta, de `loopAgent` para sí mismo, titulado «Turno del loop · lun 3 nov 14:05». Lleva:

- **Por qué:** el encargo.
- **Contexto:**
  - cuándo se da por cumplido y sus límites;
  - la cuota, el tope y el ritmo;
  - los últimos turnos, con su decisión y su motivo;
  - los tickets que ha abierto el loop, con su resultado;
  - lo que hay abierto en el tablero, para no duplicarlo.
- **Límites:** no desplegar, no pasar de N tickets y no hacer el trabajo en el propio turno: solo decidir y repartir.

El planificador investiga lo que necesite (el repo, TODO.md, las especificaciones) y cierra con **`loop_decide`**:

| `decision` | Qué hace Foreman |
|---|---|
| `work` | Abre los `tickets` (de 1 a `ticketsPerTurn`, con los campos de `create_ticket`), de su parte y marcados como del loop. El siguiente turno llega cuando se cierren todos. |
| `wait` | Espera `wait_minutes` (de 15 a 1440; por defecto, 60) antes de volver a mirar. Para cuando ahora no toca nada. |
| `done` | El encargo está cumplido: el loop pasa a `done` con `reason` como resumen. |

Si necesita una decisión de la persona, usa `ask_human` en el turno: el loop se queda esperando y el panel lo dice. Con la respuesta, el turno vuelve al planificador, que decide.

`reason` es obligatorio siempre y queda en el diario.

## 5. Frenos

El loop se pone en pausa solo, con el motivo a la vista, cuando:

- **3 tickets del loop seguidos** se cierran como fallidos;
- **3 turnos de trabajo seguidos** no consiguen cerrar como hecho ninguno de sus tickets;
- se abre un **ticket para arreglar un deploy** que ha fallado (el código está roto, y hay que mirarlo antes de seguir);
- llega la fecha `endsOn` (en este caso pasa a `done`).

## 6. Panel

Una pestaña **Loop**, si el proyecto tiene `loopAgent`:

- **Sin encargo:** el formulario.
- **Con encargo:**
  - **Estado:** si está activo, en pausa o terminado, con el motivo.
  - **Qué espera:** la primera condición del latido que no se cumple, en palabras: «Esperando a que terminen #212 y #213», «Ventana de 5 h al 64 % (tope 60 %): sigue a las 15:00».
  - **La cuota:** las dos ventanas con el tope y el ritmo de la semana.
  - **Botones:** pausar, reanudar, «Turno ahora» (se salta la espera pero no el presupuesto), editar y parar.
  - **El diario:** cada turno con su decisión, su motivo, la cuota cuando se abrió y los tickets que abrió, con su estado.
- **En el tablero:** el turno sale con la etiqueta «turno del loop», y los tickets de trabajo con «del loop».

## 7. Datos

- `settings.loop`: el encargo y su estado, en JSON.
- La tabla `loop_turns`: `id`, `ticket_id`, `opened_at`, `decided_at`, `decision`, `reason`, `wake_at`, `tickets` (JSON), `five_hour` y `seven_day` (el % al abrir).
- Columnas nuevas en `tickets`, con su migración: `loop_turn` (el turno del que es ticket) y `from_loop` (el turno que lo abrió).

## 8. Objetivo medible

Añadido el 2026-11-12. El encargo puede llevar un **número** que perseguir: el tiempo de carga, la cobertura de tests, los errores del lint.

- **`metric`** en el encargo: `name` («Tiempo de carga»), `command` (imprime un número; cuenta el último que salga, con punto o coma), `target`, `better` (`lower`: hay que bajarlo hasta la meta; `higher`: subirlo) y `unit`.
- **Lo mide `serve`**, como una comprobación (`runCheck`, 5 minutos como mucho), en la raíz del proyecto. El latido no abre un turno sin una medida de los últimos **10 minutos**: si no la hay, la pide («Midiendo «Tiempo de carga»») y espera. Se mide después de que terminen los tickets del turno anterior, así que cada turno ve el efecto del trabajo.
- **Al llegar a la meta**, el loop pasa a `done` solo, con el valor en el motivo («Objetivo alcanzado: «Tiempo de carga» está en 0,8 s (meta: ≤ 1 s)»).
- **El turno** lleva la medida en su contexto: el comando, la meta, el valor actual y la evolución de las últimas 8. Si la última medida falló, su salida, y la instrucción de arreglar la medida antes que nada.
- **Una medida que falla** (el comando sale con error o no imprime ningún número) se guarda y no para el loop.
- **Cambiar la métrica** borra las medidas anteriores.
- Tabla `loop_measures`: `id`, `at`, `value`, `ok`, `output` (las últimas 200).
- **Panel:** en el formulario, «Con un objetivo medible»; en el encargo, el valor, la meta y una línea con la evolución.
