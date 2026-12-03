# StatusPure — Optimizador HD para Estados de WhatsApp

Aplicación web progresiva (PWA) para pre-comprimir videos e imágenes antes de subirlos a Estados de WhatsApp, evitando la recompresión agresiva y sin marcas de agua.

## Arquitectura y privacidad

- **100 % en el navegador (Zero-Upload):** tus fotos y videos nunca se envían a ningún servidor.
- **Video:** aceleración por hardware vía **WebCodecs API** + [Mediabunny](https://mediabunny.dev/) (`H.264` + `AAC` en MP4 con `fastStart`, división automática en partes de 30s / 60s / 90s).
- **Imágenes:** compresión con **MozJPEG WebAssembly** (`@jsquash/jpeg` autoalojado en `public/wasm/mozjpeg_enc.wasm`) con eliminación automática de metadatos EXIF/GPS y opción de encuadre vertical `9:16`.
- **Seguridad HTTP:** cabeceras configuradas en `next.config.ts` (`CSP`, `HSTS`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`).

## Desarrollo y pruebas locales

```bash
npm install
npm run dev
```

Abre `http://localhost:3000` en tu navegador.

Para probar el build de producción localmente:

```bash
npm run build
npm run start
```

## Despliegue gratuito en Vercel

1. Crea un repositorio en GitHub y sube este proyecto:
   ```bash
   git add .
   git commit -m "feat: StatusPure WhatsApp status optimizer"
   git branch -M main
   git remote add origin https://github.com/TU_USUARIO/TU_REPO.git
   git push -u origin main
   ```
2. Entra a [vercel.com](https://vercel.com), selecciona **Add New Project** e importa tu repositorio.
3. Deja la configuración por defecto de Next.js y haz clic en **Deploy**.
4. Listo: tendrás HTTPS automático (requerido para `WebCodecs` y el botón de compartir nativo en móviles).
