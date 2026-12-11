# HubSpot Free + WhatsApp Cloud API

Servicio pequeño de Node.js que sincroniza contactos entrantes de WhatsApp con HubSpot y permite enviar mensajes a través de la API oficial de Meta.

## Requisitos

- Node.js 20 o posterior.
- HubSpot Private App con scopes `crm.objects.contacts.read` y `crm.objects.contacts.write`.
- WhatsApp Business Cloud API configurada en Meta: ID del número, token de acceso y secreto de la app.
- Un endpoint HTTPS público para recibir webhooks en producción.

## Configuración

1. Copia `.env.example` a `.env`.
2. Completa `HUBSPOT_ACCESS_TOKEN`, credenciales de WhatsApp, `WHATSAPP_VERIFY_TOKEN` y `INTEGRATION_API_TOKEN`.
3. Usa el token de acceso y la versión Graph API soportada por tu app Meta.
4. Instala/usa Node.js 20+ y ejecuta `npm start`.
5. Configura en Meta el webhook como `https://TU_HOST/webhooks/whatsapp`, el token de verificación y la suscripción al campo `messages`.

El webhook valida `X-Hub-Signature-256` con el secreto de la app. Cada mensaje entrante busca un contacto por teléfono en HubSpot y lo actualiza o crea. No copia el texto del mensaje ni marca consentimiento de marketing.

## Enviar un mensaje

Protege esta ruta con `INTEGRATION_API_TOKEN`. Ejemplo con plantilla aprobada:

```sh
curl -X POST http://localhost:3000/api/whatsapp/send \
  -H "Authorization: Bearer $INTEGRATION_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "to": "+14155552671",
    "type": "template",
    "templateName": "hello_world",
    "languageCode": "en_US"
  }'
```

También acepta mensajes `type: "text"`; envíalos solo dentro de la ventana de atención al cliente de WhatsApp. Fuera de esa ventana utiliza plantillas aprobadas y respeta las reglas de consentimiento y opt-out aplicables.

## Comprobaciones

```sh
npm test
```

`GET /health` comprueba disponibilidad. No expongas `/api/whatsapp/send` sin HTTPS y su bearer token, ni registres tokens o cuerpos con datos personales.
