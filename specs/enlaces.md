# Enlaces de la barra de arriba

Pedido el 13 de noviembre de 2026: que el Chat pueda poner y quitar enlaces en la barra de arriba, y que la persona los gestione en la configuración del proyecto (título, color del borde, dirección).

## Qué es

Un botón de la barra con un título corto (24 caracteres como mucho), el borde del color elegido (`#rrggbb`, o el de siempre) y una dirección http o https, que se abre en otra pestaña. Como mucho 8 por proyecto, en los ajustes del proyecto (`settings.links`). A diferencia de los Comandos, no ejecutan nada: no hace falta aprobarlos.

## La imagen

Cada enlace puede llevar una imagen pequeña (un logo, un icono) delante del título, o sola (`imageOnly`: el título queda como texto al pasar por encima y para los lectores de pantalla). PNG, JPEG, GIF o WebP de hasta 512 KB; nada de SVG, que puede llevar código. Se guarda junto a la base de datos del proyecto (`.foreman/links/`), con un nombre que sale de su contenido, así que una imagen nueva es una dirección nueva y el navegador puede guardarla para siempre. Al quitar la imagen se quita también «solo la imagen», y al quitar el enlace se borra su imagen.

## Quién los pone

- **El Chat** (y cualquier planificador), cuando la persona lo pide: `set_link` (`label`, `url`, `color?`, `image?` —una imagen del repo, o vacío para quitarla— e `image_only?`; con `id`, cambia solo lo que se pase), `list_links` y `remove_link`.
- **La persona**, en Configuración → Enlaces: cambia el título, el color del borde (o lo quita), la imagen (la sube, la cambia o la quita, y elige si va sola) y la dirección de cada uno, con la vista previa del botón; añade y quita.

## En el panel

A la izquierda de Acciones, en la barra de arriba; en pantallas estrechas se ocultan como el resto y siguen en la paleta (Ctrl K).

API: `links` en `/api/state`, `POST /p/<id>/api/links` (`id?`, `label`, `url`, `color`, `imageOnly`; el color vacío lo quita), `POST /p/<id>/api/links/<id>/image` (`data` en base64, o `remove`), `GET /p/<id>/api/links/<id>/image` y `POST /p/<id>/api/links/<id>/remove`.
