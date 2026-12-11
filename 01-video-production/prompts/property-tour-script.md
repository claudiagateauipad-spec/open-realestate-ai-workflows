# Guion de recorrido inmobiliario

## Variables

```text
{{tipo_propiedad}}
{{zona}}
{{superficie}}
{{habitaciones}}
{{precio}}
{{ventajas_verificadas}}
{{espacios}}
{{publico_objetivo}}
{{tono}}
{{duracion_segundos}}
{{cta}}
```

## Prompt

Actúa como director creativo inmobiliario y guionista. Crea un guion de recorrido para `{{tipo_propiedad}}` en `{{zona}}`.

Datos verificados:
- Superficie: `{{superficie}}`
- Habitaciones: `{{habitaciones}}`
- Precio: `{{precio}}`
- Ventajas: `{{ventajas_verificadas}}`
- Espacios: `{{espacios}}`

Público: `{{publico_objetivo}}`
Tono: `{{tono}}`
Duración objetivo: `{{duracion_segundos}}` segundos
Llamada a la acción: `{{cta}}`

Devuelve:
1. Hook inicial de máximo 8 segundos.
2. Recorrido visual espacio por espacio.
3. Texto en pantalla breve.
4. Locución natural sin clichés vacíos.
5. B-roll recomendado.
6. Cierre con CTA.

No inventes metros, vistas, reformas, cercanías, precios ni servicios. Si falta un dato, escribe `[CONFIRMAR: campo]`. Usa una sola afirmación por toma.
