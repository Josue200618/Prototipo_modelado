# Backend Prototipo - Lacombalpalo

Servidor backend desarrollado en **Node.js + Express + PostgreSQL** para la plataforma artesanal **Lacombalpalo**. Gestiona autenticación con JWT en cookies HttpOnly, control de roles y permisos, y operaciones de base de datos para todos los módulos.

## 🚀 Inicio rápido

### 1. Requisitos
- Node.js v18+ instalado.
- Servidor PostgreSQL accesible mediante las variables de entorno `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD` y `DB_NAME`.
- Base de datos importada mediante el script `Lacombalpalo.sql`.

### 2. Base de datos
La instancia usada por este backend es PostgreSQL. El archivo `Lacombalpalo.sql` contiene DDL de MySQL y no debe ejecutarse directamente en PostgreSQL. La base desplegada debe tener el esquema PostgreSQL que usa este servidor.

### 3. Configuración (.env)
Configura estas variables en el entorno del servicio (por ejemplo, Render) o en un `.env` local:
```env
NODE_ENV=development
PORT=3000

DB_HOST=
DB_PORT=5432
DB_USER=
DB_PASSWORD=
DB_NAME=Lacombalpalo

JWT_SECRET=<secreto-privado-de-al-menos-32-caracteres>

MERCADOPAGO_ENV=test
MERCADOPAGO_ACCESS_TOKEN=<token-de-prueba-privado>
MERCADOPAGO_WEBHOOK_SECRET=<secreto-de-firma-de-webhooks>
# Opcional: dominio público del backend, si no está disponible RENDER_EXTERNAL_URL
PAYMENT_RETURN_BASE_URL=https://<dominio-del-backend>
# URL del frontend web; en desarrollo local puede ser http://localhost:5173
APP_BASE_URL=https://<dominio-del-frontend>

CLOUDINARY_CLOUD_NAME=
CLOUDINARY_API_KEY=
CLOUDINARY_API_SECRET=
CLOUDINARY_MIGRATION_ALLOWED_HOSTS=images.unsplash.com

AI_CHAT_API_URL=https://<proveedor-compatible-openai>/v1/chat/completions
AI_CHAT_API_KEY=
AI_CHAT_MODEL=
```
> Mantén los secretos solo en las variables privadas del backend. Nunca uses el prefijo `VITE_` para `MERCADOPAGO_ACCESS_TOKEN`, `MERCADOPAGO_WEBHOOK_SECRET` ni `CLOUDINARY_API_SECRET`.

Al iniciar, el backend agrega de forma idempotente las columnas requeridas para pagos, medios y fotos de perfil. También puedes aplicar manualmente `database/migrations/001_mercadopago_cloudinary.sql` y `database/migrations/002_profile_photos.sql` a la base PostgreSQL.

### Mercado Pago Checkout Pro Orders y comprobantes
1. En Render, configura `MERCADOPAGO_ENV=test`, el Access Token de prueba, el secreto de firma generado para Webhooks y las URL públicas del frontend y del endpoint. Para operar con pagos reales, usa el Access Token de producción y `MERCADOPAGO_ENV=production`.
2. En Tus integraciones de Mercado Pago, registra la URL HTTPS `https://<dominio-del-backend>/api/payments/mercadopago/webhook` y activa el evento **Order (Mercado Pago)**. Guarda el secreto generado en `MERCADOPAGO_WEBHOOK_SECRET`. El Webhook se configura en el panel; no se envía en el payload de cada order.
3. El backend crea las transacciones mediante `POST /v1/orders`, envía los montos COP como pesos enteros, usa `X-Idempotency-Key` y redirige al comprador al `checkout_url`. El retorno HTTPS llega a `/api/payments/mercadopago/return`, que vuelve a `/cliente?payment_reference=...&view=orders` en `APP_BASE_URL`. Render proporciona el dominio público del backend automáticamente; `PAYMENT_RETURN_BASE_URL` permite sobreescribirlo.
4. La URL de retorno nunca confirma el pago: la tienda consulta el estado autenticado del pedido y el backend lo verifica con Mercado Pago antes de ofrecer adjuntar el comprobante.
5. El checkout alojado de Mercado Pago procesa el pago; Lacombalpalo no almacena datos de tarjeta. Los comprobantes opcionales en Cloudinary solo se aceptan después de la aprobación confirmada.

### Cloudinary y migración de imágenes
1. Configura `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY` y `CLOUDINARY_API_SECRET` en las variables privadas del backend.
2. Las imágenes nuevas se validan en el servidor (JPG, PNG o WebP; máximo 5 MB) y se guardan en Cloudinary. PostgreSQL conserva la URL segura y el identificador público. Las fotos de perfil se guardan por separado para clientes y usuarios internos (administradores y empleados).
3. Las categorías y los comprobantes administrativos de pedidos usan los mismos formularios de carga; la sustitución o eliminación de sus registros también limpia la imagen anterior de Cloudinary.
4. Para revisar las imágenes de productos existentes, ejecuta `npm run migrate:product-images`. Solo se consideran URLs HTTPS en los dominios exactos de `CLOUDINARY_MIGRATION_ALLOWED_HOSTS`.
5. Después de revisar la vista previa, ejecuta `npm run migrate:product-images -- --apply` para migrarlas. El comando necesita conexión a la misma base PostgreSQL y credenciales Cloudinary.

### Flujo de pedidos y entregas
1. Los pedidos avanzan por aprobación y producción hasta pasar a reparto. En ese momento se crea la entrega; Entregas solo muestra pedidos en reparto o completados.
2. Desde Entregas, el permiso `workflow` permite marcar **Entregado** o **No completado**. Al completar se actualiza el pedido, se registra la venta y se descuenta inventario dentro de una transacción.
3. El privilegio `workflow` (“Gestión de estado”) se asigna por separado en Pedidos y Entregas desde el editor de Roles.

### Asistente de compra
1. Configura `AI_CHAT_API_URL`, `AI_CHAT_API_KEY` y `AI_CHAT_MODEL` en el backend. El servicio debe aceptar el formato OpenAI Chat Completions y responder con `choices[0].message.content`.
2. El endpoint `POST /api/chat` (web y móvil) limita el uso a 20 solicitudes por IP cada 15 minutos, valida el historial y añade el catálogo público vigente como contexto.
3. La clave del proveedor se mantiene solo en variables privadas del backend. Ninguna aplicación cliente recibe ni almacena esa clave.

### 4. Ejecutar el servidor
Para iniciar el servidor:
```bash
npm start
```
O en modo desarrollo con reinicio automático al guardar cambios:
```bash
npm run dev
```
El servidor escuchará en `http://127.0.0.1:3000`.

---

## 🔑 Cuentas demo preconfiguradas

| Tipo de usuario | Correo | Contraseña | Rol / Permisos |
|---|---|---|---|
| **Administrador** | `admin@lacombalpalo.com` | `Admin1234*` | Acceso total al Dashboard y módulos |
| **Administrador (Secundario)** | `ana@lacombalpalo.com` | `Admin1234*` | Administradora |
| **Vendedor** | `carlos@lacombalpalo.com` | `Vendedor1234*` | Ventas, Pedidos y Clientes |
| **Taller** | `laura@lacombalpalo.com` | `Taller1234*` | Productos y Entregas |
| **Cliente** | `cliente@lacombalpalo.com` | `Cliente1234*` | Portal del cliente, catálogo, compras |
| **Cliente 2** | `maria@lacombalpalo.com` | `Cliente1234*` | Portal del cliente |

---

## 🛠️ Scripts adicionales

- **Verificar conexión a la base de datos:**
  ```bash
  npm run check-db
  ```
- **Crear un nuevo usuario Administrador:**
  ```bash
  npm run create-admin
  ```
